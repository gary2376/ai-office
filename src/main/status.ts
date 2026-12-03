import { execFile } from 'node:child_process';
import { glob, stat } from 'node:fs/promises';
import { basename, dirname, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import type { EmployeeStatus, SeatConfig } from '../shared/types';
import { hasResumedWaiting } from '../shared/waiting';
import { readRecentAction, readStatusFile } from './doing';
import { checkLocalFile } from './local-file';
import { expandPath, isMissingPath } from './roster';

interface ProcessEntry {
  pid: number;
  command: string;
  args: string;
}

export interface StatusDeps {
  listProcesses(): Promise<ProcessEntry[]>;
  newestMtime(patterns: string[]): Promise<number | null>;
}

const execFileAsync = promisify(execFile);

export async function realListProcesses(): Promise<ProcessEntry[]> {
  const { stdout } = await execFileAsync('ps', ['-axo', 'pid=,comm=,args='], {
    maxBuffer: 8 * 1024 * 1024,
  });
  const processes: ProcessEntry[] = [];
  for (const line of stdout.split('\n')) {
    const match = /^\s*(\d+)\s+(\S+)(?:\s+(.*))?$/.exec(line);
    if (match) processes.push({ pid: Number(match[1]), command: match[2], args: match[3] ?? '' });
  }
  return processes;
}

async function newestFile(patterns: string[], suffix?: string) {
  // Filesystem enumeration does not expose mtime. Read metadata only and retain the single newest time.
  let newest: { path: string; root: string; mtimeMs: number } | null = null;
  for (const pattern of patterns) {
    const path = resolve(expandPath(pattern));
    const globStart = path.search(/[*?\[\]{}]/);
    const prefix = globStart === -1 ? path : path.slice(0, globStart);
    const root = prefix.endsWith(sep) ? resolve(prefix) : dirname(prefix);
    const matches = pattern.includes('*') ? glob(path) : [path];
    for await (const match of matches) {
      if (suffix && !match.endsWith(suffix)) continue;
      try {
        const stats = suffix ? await checkLocalFile(root, match) : await stat(match);
        if (stats?.isFile() && (!newest || stats.mtimeMs > newest.mtimeMs)) {
          newest = { path: match, root, mtimeMs: stats.mtimeMs };
        }
      } catch (error) {
        if (!isMissingPath(error)) throw error;
      }
    }
  }
  return newest;
}

export async function realNewestMtime(patterns: string[]): Promise<number | null> {
  return (await newestFile(patterns))?.mtimeMs ?? null;
}

export const realStatusDeps: StatusDeps = {
  listProcesses: realListProcesses,
  newestMtime: realNewestMtime,
};

export async function detectStatus(
  seat: SeatConfig,
  clock: () => number,
  thresholdSec: number,
  deps: StatusDeps = realStatusDeps,
  statusDir?: string,
): Promise<EmployeeStatus> {
  const status = await detectActivity(seat, clock, thresholdSec, deps);
  if (seat.id === null) return status;

  const reported = statusDir ? await readStatusFile(statusDir, seat.id, clock()) : null;
  if (reported && (reported.狀態 !== 'waiting' ||
      !hasResumedWaiting(Date.parse(reported.更新時間), status.lastActivityMs ?? 0))) {
    const reportedState = reported.狀態 === 'waiting' ? '等你回覆' : reported.狀態 === 'working' ? '工作中' : '閒置';
    return {
      ...status,
      state: reported.狀態 === 'waiting' ? 'waiting' : status.state,
      doing: reported.正在做什麼,
      doingSource: 'status-file',
      detail: `${status.detail}（狀態檔回報${reportedState}）`,
    };
  }

  const kind = [seat.id, ...(seat.偵測?.行程 ?? [])]
    .find((name): name is 'claude' | 'codex' => name === 'claude' || name === 'codex');
  if (!kind) return status;
  try {
    const transcript = await newestFile(seat.偵測?.活動紀錄 ?? [], '.jsonl');
    const doing = transcript && await readRecentAction(kind, transcript.path, transcript.root);
    return doing ? { ...status, doing, doingSource: 'transcript' } : status;
  } catch {
    return status;
  }
}

async function detectActivity(
  seat: SeatConfig,
  clock: () => number,
  thresholdSec: number,
  deps: StatusDeps,
): Promise<EmployeeStatus> {
  const { 座位, id, 名稱, 偵測 } = seat;
  const base = { 座位, id, 名稱: 名稱 ?? id ?? '空位', lastActivityMs: null, doingSource: null };
  if (id === null) return { ...base, state: 'empty', detail: '此座位目前空著' };

  try {
    const names = new Set(偵測?.行程);
    const processes = names.size ? await deps.listProcesses() : [];
    const running = processes.some(({ pid, command, args }) => {
      const firstArg = args.trimStart().split(/\s+/, 1)[0];
      return pid !== process.pid && (names.has(basename(command)) || names.has(basename(firstArg)));
    });
    if (!running) {
      const detail = names.size ? `找不到 ${[...names].join('、')} 行程` : '尚未設定要偵測的行程';
      return { ...base, state: 'offline', detail };
    }

    const lastActivityMs = await deps.newestMtime(偵測?.活動紀錄 ?? []);
    if (lastActivityMs === null) {
      return { ...base, state: 'idle', detail: '行程存在，目前沒有活動紀錄' };
    }
    const now = clock();
    if (lastActivityMs > now + 5000) {
      return { ...base, state: 'idle', lastActivityMs, detail: '活動時間異常（時鐘偏差？）' };
    }
    const elapsedMs = Math.max(0, now - lastActivityMs);
    return {
      ...base,
      state: elapsedMs <= thresholdSec * 1000 ? 'working' : 'idle',
      lastActivityMs,
      detail: `行程存在，${Math.floor(elapsedMs / 1000)} 秒前有活動`,
    };
  } catch (error) {
    const summary = error instanceof Error ? error.message : String(error);
    return { ...base, state: 'idle', detail: `偵測失敗：${summary.split(/[\r\n]/, 1)[0]}` };
  }
}
