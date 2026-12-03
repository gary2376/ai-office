import { resolveOfficePath } from '../shared/office-paths';
import { randomUUID } from 'node:crypto';
import {
  closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, opendirSync,
  readSync, realpathSync, renameSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { limit, parseObject, redact, singleLine } from '../shared/tool-summary';

import type { WaitingReason } from '../shared/types';
import { isPersistentStatus, STATUS_HARD_LIMIT_MS, statusLifetimeMs, waitingAction } from '../shared/waiting';

const INPUT_BYTES = 1024 * 1024;
export const TITLE_TAIL_BYTES = 256 * 1024;
const STATUS_BYTES = 64 * 1024;
export const SESSION_ID = /^[A-Za-z0-9_-]{1,80}$/;
const SESSION_FILE = /^([A-Za-z0-9_-]{1,80})\.json$/;

export async function readInput() {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > INPUT_BYTES) return;
    chunks.push(chunk);
  }
  return parseObject(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size)));
}

function readBytes(fd: number, start: number, length: number): Buffer {
  const buffer = Buffer.alloc(length);
  let read = 0;
  while (read < buffer.length) {
    const count = readSync(fd, buffer, read, buffer.length - read, start + read);
    if (!count) break;
    read += count;
  }
  return buffer.subarray(0, read);
}

export function readFilePart(
  file: string, maxBytes: number, tail = false, validateFirstRow?: (row: ReturnType<typeof parseObject>) => boolean,
): string {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    const stats = fstatSync(fd);
    if (!stats.isFile() || (!tail && stats.size > maxBytes)) return '';
    if (validateFirstRow) {
      const head = readBytes(fd, 0, Math.min(stats.size, maxBytes));
      const newline = head.indexOf(10);
      if (newline < 0 || !validateFirstRow(parseObject(head.subarray(0, newline).toString('utf8')))) return '';
    }
    const start = tail ? Math.max(0, stats.size - maxBytes) : 0;
    const bytes = readBytes(fd, start, Math.min(stats.size, maxBytes));
    if (!start) return bytes.toString('utf8');
    // The first line may start before the read window.
    const newline = bytes.indexOf(10);
    return newline < 0 ? '' : bytes.subarray(newline + 1).toString('utf8');
  } finally {
    closeSync(fd);
  }
}

export function transcriptFile(path: unknown, roots: string[], filename: string): string | undefined {
  if (typeof path !== 'string' || !isAbsolute(path) || basename(path) !== filename) return;
  const directory = statusRoot(dirname(path));
  if (!directory) return;
  for (const root of roots) {
    try {
      const canonical = statusRoot(root);
      if (!canonical) continue;
      const child = relative(canonical, directory);
      if (child === '..' || child.startsWith('..' + sep) || isAbsolute(child)) continue;
      // readFilePart opens the last component with O_NOFOLLOW.
      return join(directory, filename);
    } catch {
      // The active or archived root may not exist.
    }
  }
}

export function savedTitle(path: string): string | undefined {
  try {
    const title = parseObject(readFilePart(path, STATUS_BYTES))?.名稱;
    if (typeof title === 'string') return title;
  } catch {
    // A session may report an action before its first status is available.
  }
}

export function writeStatus(path: string, json: string, canReplace = () => true): boolean {
  const temporary = join(dirname(path), '.' + randomUUID() + '.tmp');
  try {
    writeFileSync(temporary, json, { flag: 'wx', mode: 0o600 });
    if (!canReplace()) return false;
    renameSync(temporary, path);
    return true;
  } finally {
    try { unlinkSync(temporary); } catch { /* Already renamed or unavailable. */ }
  }
}

export function statusRoot(path: string): string | undefined {
  // Reject parent traversal and every symlink ancestor. macOS's fixed
  // /tmp and /var aliases are checked against their system targets.
  if (!path || path.split(process.platform === 'win32' ? /[\\/]/ : '/').includes('..')) return;
  const literal = resolve(path);
  const alias = process.platform === 'darwin' ? /^\/(?:tmp|var)(?=\/|$)/.exec(literal)?.[0] : undefined;
  const anchor = alias ?? parse(literal).root;
  let directory = alias ? '/private' + alias : anchor;
  const remainder = literal.slice(anchor.length);
  if (alias && realpathSync.native(alias) !== directory) return;
  for (const part of remainder.split(sep).filter(Boolean)) {
    directory = join(directory, part);
    if (!lstatSync(directory).isDirectory()) return;
  }
  const expected = resolve(directory);
  const actual = realpathSync.native(path);
  if (actual === expected) return actual;
}

function cleanSessions(path: string, now: number, employee: 'claude' | 'codex') {
  const deadline = performance.now() + 50;
  const dir = opendirSync(path);
  try {
    let deleted = 0;
    while (deleted < 20 && performance.now() < deadline) {
      const entry = dir.readSync();
      if (!entry) break;
      const match = SESSION_FILE.exec(entry.name);
      if (!entry.isFile() || !match) continue;
      const file = join(path, entry.name);
      try {
        const stats = lstatSync(file);
        if (!stats.isFile()) continue;
        const status = parseObject(readFilePart(file, STATUS_BYTES));
        if (status?.session !== match[1]) continue;
        const retained = (employee === 'codex' && status.狀態 === 'working') ||
          (status.狀態 === 'idle' && typeof status.acknowledgedDoneAt === 'string');
        const retentionMs = retained ? STATUS_HARD_LIMIT_MS : 600_000;
        if (isPersistentStatus(status.狀態) ? isCurrentStatus(status, now) : now - stats.mtimeMs <= retentionMs) continue;
        const current = lstatSync(file);
        if (current.dev !== stats.dev || current.ino !== stats.ino ||
            current.mtimeMs !== stats.mtimeMs || current.ctimeMs !== stats.ctimeMs) continue;
        unlinkSync(file);
        deleted++;
      } catch {
        // Another hook may have removed the entry.
      }
    }
  } finally {
    dir.closeSync();
  }
}

function isCurrentStatus(status: Record<string, unknown> | undefined | null, now: number): boolean {
  if (!isPersistentStatus(status?.狀態) || typeof status?.更新時間 !== 'string') return false;
  const updated = Date.parse(status.更新時間);
  return updated <= now && now - updated <= statusLifetimeMs(status.狀態);
}

function readStatusText(file: string): string | undefined {
  try {
    return readFilePart(file, STATUS_BYTES);
  } catch {
    // The session may not have a report yet.
  }
}

function recentAcknowledgment(status: Record<string, unknown> | undefined, now: number) {
  const at = status?.acknowledgedDoneAt;
  if (typeof at !== 'string') return;
  const timestamp = Date.parse(at);
  if (!(timestamp <= now && now - timestamp <= STATUS_HARD_LIMIT_MS)) return;
  const id = status?.acknowledgedTurnId ?? (status?.狀態 === 'idle' ? status.turnId : undefined);
  if (typeof id === 'string' && SESSION_ID.test(id)) {
    return { acknowledgedDoneAt: at, acknowledgedTurnId: id };
  }
}

type ReportDetails = { cwd: unknown; title: (file: string) => string | undefined; at?: number; turnId?: string };
type Report =
  | (ReportDetails & ({ state: 'working' | 'idle' | 'done' | 'overloaded'; action: string } | { state: 'waiting'; reason: WaitingReason }))
  | { state: 'ended' };

export function reportStatus(employee: 'claude' | 'codex', session: string, report: Report, preserve: 'stop' | 'pre-tool' | 'wait' | undefined = undefined) {
  const configuredRoot = resolveOfficePath('status');
  const root = statusRoot(configuredRoot);
  if (!root) return;
  const expectedSessions = join(root, employee);
  // Claude already provisions its child directory on first use.
  if (employee === 'claude') {
    try { mkdirSync(expectedSessions, { mode: 0o700 }); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
  if (!lstatSync(expectedSessions).isDirectory()) return;
  const sessions = realpathSync.native(join(configuredRoot, employee));
  if (sessions !== expectedSessions || realpathSync.native(dirname(sessions)) !== root) return;
  const file = join(sessions, session + '.json');
  const latest = join(root, employee + '.json');
  const now = Date.now();
  if (report.state === 'ended') {
    try { unlinkSync(file); } catch { /* The session may already be gone. */ }
    try {
      const previous = lstatSync(latest);
      if (previous.isFile() && parseObject(readFilePart(latest, STATUS_BYTES))?.session === session) {
        const current = lstatSync(latest);
        if (current.dev === previous.dev && current.ino === previous.ino &&
            current.mtimeMs === previous.mtimeMs && current.ctimeMs === previous.ctimeMs) unlinkSync(latest);
      }
    } catch { /* Another hook may have updated the latest status. */ }
  } else {
    for (let attempt = 0; attempt < 3; attempt++) {
      const previous = readStatusText(file);
      const parsed = previous ? parseObject(previous) : undefined;
      const existing = parsed?.session === session || (employee === 'claude' && parsed?.session === undefined)
        ? parsed : undefined;
      const acknowledgment = recentAcknowledgment(existing, now);
      if (report.at !== undefined && typeof existing?.更新時間 === 'string' &&
          Date.parse(existing.更新時間) > report.at) break;
      if (report.turnId !== undefined && (report.turnId === acknowledgment?.acknowledgedTurnId ||
          (report.state === 'done' && existing?.狀態 === 'done' && report.turnId === existing.turnId))) break;
      const preserveState = existing?.狀態 === 'overloaded' ||
        (preserve !== 'wait' && existing?.狀態 === 'waiting') ||
        (preserve === 'pre-tool' && existing?.狀態 === 'done');
      if (preserve && preserveState && isCurrentStatus(existing, now)) break;

      const status = {
        狀態: report.state,
        正在做什麼: report.state === 'waiting' ? waitingAction[report.reason] : limit(redact(singleLine(report.action)), 60),
        ...(report.state === 'waiting' ? { 等待原因: report.reason } : {}),
        專案: typeof report.cwd === 'string' ? basename(report.cwd) : '',
        名稱: report.title(file),
        session,
        ...(report.turnId ? { turnId: report.turnId } : {}),
        ...acknowledgment,
        更新時間: new Date(report.at ?? now).toISOString(),
      };
      let json = JSON.stringify(status);
      if (Buffer.byteLength(json) > STATUS_BYTES) {
        json = JSON.stringify({ ...status, 名稱: undefined });
        if (Buffer.byteLength(json) > STATUS_BYTES) break;
      }
      if (!writeStatus(file, json, () => readStatusText(file) === previous)) continue;
      writeStatus(latest, json);
      break;
    }
  }
  cleanSessions(sessions, now, employee);
}
