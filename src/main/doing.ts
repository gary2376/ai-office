import { open, opendir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { limit, parseObject, record, redact, singleLine, summarizeToolUse } from '../shared/tool-summary';
import { quotaAction } from '../shared/quota';
import type { Session, WaitingReason } from '../shared/types';
import { isPersistentStatus, parseWaitingReason, STATUS_HARD_LIMIT_MS, statusLifetimeMs, waitingAction } from '../shared/waiting';
import { checkLocalDirectory, checkLocalFile, noFollowRead } from './local-file';

export { summarizeToolUse };

type TranscriptKind = 'claude' | 'codex';

interface StatusFile {
  狀態: Session['state'];
  等待原因?: WaitingReason;
  正在做什麼: string;
  專案?: string;
  更新時間: string;
}

interface SessionStatus extends StatusFile {
  名稱?: string;
  session?: string;
  cwd?: string;
  turnId?: string;
}

const TAIL_BYTES = 64 * 1024;
const STATUS_BYTES = 64 * 1024;
const utf8 = new TextDecoder('utf-8', { fatal: true });

function validStatusId(id: string): boolean {
  return Boolean(id && id !== '.' && id !== '..' && !/[/\\\0]/.test(id));
}

export async function readStatusFile(dir: string, id: string, now: number): Promise<StatusFile | null> {
  if (!validStatusId(id)) return null;
  return readStatus(dir, id, now, false);
}

async function readStatus(dir: string, id: string, now: number, includeSession: boolean, requireSessionMatch = false, recoverCodexQuota = false): Promise<SessionStatus | null> {
  try {
    const file = join(dir, id + '.json');
    const checked = await checkLocalFile(dir, file);
    if (!checked) return null;
    const handle = await open(file, noFollowRead);
    try {
      const stats = await handle.stat();
      if (!stats.isFile() || stats.ino !== checked.ino || stats.dev !== checked.dev ||
          stats.size > STATUS_BYTES) return null;
      const buffer = Buffer.alloc(STATUS_BYTES);
      let read = 0;
      while (read < buffer.length) {
        const { bytesRead } = await handle.read(buffer, read, buffer.length - read, read);
        if (!bytesRead) break;
        read += bytesRead;
      }
      if ((await handle.stat()).size > STATUS_BYTES) return null;
      const data = parseObject(utf8.decode(buffer.subarray(0, read)));
      if (!data || (requireSessionMatch && data.session !== id)) return null;
      const { 狀態, 正在做什麼, 專案, 更新時間 } = data;
      if (狀態 !== 'working' && 狀態 !== 'idle' && !isPersistentStatus(狀態)) return null;
      const reason = 狀態 === 'waiting' ? parseWaitingReason(data.等待原因) ?? 'idle' : undefined;
      if (狀態 === 'waiting' && data.等待原因 !== undefined && !parseWaitingReason(data.等待原因)) return null;
      const action = reason ? waitingAction[reason] : 狀態 === 'done' ? '完成了，等你下一步'
        : 狀態 === 'overloaded' ? quotaAction : typeof 正在做什麼 === 'string' && singleLine(正在做什麼);
      if (!action) return null;
      if (專案 !== undefined && typeof 專案 !== 'string') return null;
      if (typeof 更新時間 !== 'string' ||
          !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(更新時間)) return null;
      const day = 更新時間.slice(0, 10);
      const calendarDate = new Date(day);
      if (!Number.isFinite(calendarDate.getTime()) || calendarDate.toISOString().slice(0, 10) !== day) return null;
      const updated = Date.parse(更新時間);
      const lifetime = (recoverCodexQuota && 狀態 === 'working') ||
        (狀態 === 'idle' && typeof data.acknowledgedDoneAt === 'string')
        ? STATUS_HARD_LIMIT_MS : statusLifetimeMs(狀態);
      if (!Number.isFinite(updated) || updated > now || now - updated > lifetime) return null;
      return { 狀態, 正在做什麼: reason ? action : limit(redact(action), 60), 更新時間,
        ...(reason ? { 等待原因: reason } : {}), ...(專案 === undefined ? {} : { 專案 }),
        ...(includeSession && typeof data.名稱 === 'string' ? { 名稱: data.名稱 } : {}),
        ...(includeSession ? { session: id } : {}),
        ...(includeSession && typeof data.turnId === 'string' ? { turnId: data.turnId } : {}),
        ...(includeSession && typeof data.cwd === 'string' ? { cwd: data.cwd } : {}),
      };
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}

export async function readSessionStatuses(dir: string, id: string, now: number, maxEntries = 20, recoverCodexQuota = false): Promise<SessionStatus[]> {
  if (!validStatusId(id)) return [];
  const sessionDir = join(dir, id);
  const statuses: SessionStatus[] = [];
  const persistent: SessionStatus[] = [];
  try {
    if (!await checkLocalDirectory(sessionDir)) return [];
    for await (const entry of await opendir(sessionDir)) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
      const session = entry.name.slice(0, -5);
      if (!validStatusId(session)) continue;
      const status = await readStatus(sessionDir, session, now, true, id === 'codex', id === 'codex' && recoverCodexQuota);
      if (!status) continue;
      if (isPersistentStatus(status.狀態)) {
        persistent.push(status);
        continue;
      }
      statuses.push(status);
      if (statuses.length > maxEntries) {
        statuses.sort((a, b) => Date.parse(b.更新時間) - Date.parse(a.更新時間));
        statuses.pop();
      }
    }
  } catch {
    // Return any valid entries already read if the directory becomes unavailable.
  }
  return statuses.concat(persistent).sort((a, b) => Date.parse(b.更新時間) - Date.parse(a.更新時間));
}

function actionInLine(kind: TranscriptKind, line: string): string | null {
  const entry = parseObject(line);
  if (kind === 'claude') {
    if (entry?.type !== 'assistant') return null;
    const blocks = record(entry.message)?.content;
    if (!Array.isArray(blocks)) return null;
    for (let index = blocks.length - 1; index >= 0; index--) {
      const block = record(blocks[index]);
      if (block?.type !== 'tool_use') continue;
      const action = summarizeToolUse(block.name, block.input);
      if (action) return action;
    }
    return null;
  }
  if (entry?.type !== 'response_item') return null;
  const payload = record(entry.payload);
  if (payload?.type !== 'function_call' && payload?.type !== 'custom_tool_call') return null;
  return summarizeToolUse(payload.name, payload.arguments ?? payload.input);
}

export async function readRecentAction(kind: TranscriptKind, file: string, root = dirname(file)): Promise<string | null> {
  try {
    const checked = await checkLocalFile(root, file);
    if (!checked) return null;
    const handle = await open(file, noFollowRead);
    try {
      const stats = await handle.stat();
      if (!stats.isFile() || stats.ino !== checked.ino || stats.dev !== checked.dev || !stats.size) return null;
      const length = Math.min(stats.size, TAIL_BYTES);
      const start = stats.size - length;
      const buffer = Buffer.alloc(length);
      let read = 0;
      while (read < length) {
        const { bytesRead } = await handle.read(buffer, read, length - read, start + read);
        if (!bytesRead) break;
        read += bytesRead;
      }
      const tail = buffer.subarray(0, read);
      const firstNewline = start > 0 ? tail.indexOf(10) : -1;
      if (start > 0 && firstNewline === -1) return null;
      let end = tail.length;
      while (end > firstNewline + 1) {
        const startOfLine = tail.lastIndexOf(10, end - 1);
        if (startOfLine < firstNewline) break;
        const bytes = tail.subarray(startOfLine + 1, end);
        end = startOfLine;
        if (!bytes.length) continue;
        try {
          const action = actionInLine(kind, utf8.decode(bytes));
          if (action) return action;
        } catch {
          // An invalid UTF-8 line must not hide earlier actions.
        }
      }
      return null;
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}
