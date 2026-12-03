import { lstatSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { readFilePart, SESSION_ID, statusRoot, writeStatus } from '../hooks/status-writer';
import { parseObject } from '../shared/tool-summary';
import type { RosterFile, Session } from '../shared/types';
import { statusLifetimeMs } from '../shared/waiting';
import { expandPath, isMissingPath } from './roster';
import { sessionKind } from './sessions';
import { resolveSmokePath } from './smoke-board';

function readVersion(file: string) {
  try {
    const original = lstatSync(file);
    if (!original.isFile()) return;
    const data = parseObject(readFilePart(file, 64 * 1024));
    if (!data) return;
    return {
      data,
      unchanged() {
        try {
          const parent = dirname(file);
          if (statusRoot(parent) !== parent) return false;
          const current = lstatSync(file);
          return current.isFile() && original.dev === current.dev && original.ino === current.ino &&
            original.mtimeMs === current.mtimeMs && original.ctimeMs === current.ctimeMs;
        } catch (error) {
          if (isMissingPath(error)) return false;
          throw error;
        }
      },
    };
  } catch (error) {
    if (isMissingPath(error) || (error as NodeJS.ErrnoException).code === 'ELOOP') return;
    throw error;
  }
}

type HandleOptions = { smoke?: boolean; smokeRoot?: string; now?: number; statusDir?: string };

function markHandled(
  state: 'waiting' | 'done',
  roster: RosterFile,
  sessions: readonly Session[],
  employeeId: unknown,
  sessionId: unknown,
  options: HandleOptions,
): boolean {
  const employee = typeof employeeId === 'string' && roster.員工.find((seat) => seat.id === employeeId);
  if (!employee) throw new Error('找不到名冊中的員工');
  if (typeof sessionId !== 'string' || !SESSION_ID.test(sessionId)) throw new Error('Session ID 格式不符');
  const session = sessions.find((item) => item.employeeId === employeeId && item.sessionId === sessionId);
  const kind = sessionKind(employee);
  if (!session || !kind) throw new Error('找不到最近列出的 Session');

  const root = options.statusDir ?? resolve(expandPath(roster.共用.書架), '辦公室', '狀態');
  const path = join(root, kind);
  const checked = options.smoke ? resolveSmokePath(options.smokeRoot, path, 'directory') : path;
  try {
    const directory = statusRoot(checked);
    if (!directory) return false;
    const file = join(directory, sessionId + '.json');
    const current = readVersion(file);
    if (!current || (current.data.session !== sessionId &&
        (kind === 'codex' || current.data.session !== undefined))) return false;
    const { data } = current;
    const marker = state === 'done' ? 'acknowledgedDoneAt' : 'dismissedWaitingAt';
    const handledAt = data[marker];
    if (data.狀態 === 'idle' && typeof handledAt === 'string') {
      return session.state === 'idle' || Date.parse(handledAt) === session.lastActivityMs;
    }
    if (session.state !== state || data.狀態 !== state || typeof data.更新時間 !== 'string') return false;
    const updated = Date.parse(data.更新時間);
    const now = options.now ?? Date.now();
    if (updated !== session.lastActivityMs || updated > now ||
        now - updated > statusLifetimeMs(state)) return false;

    const idle: Record<string, unknown> = {
      ...data, 狀態: 'idle', 正在做什麼: '閒置', 更新時間: new Date(now).toISOString(),
      [marker]: data.更新時間,
    };
    if (state === 'done') {
      if (typeof data.turnId === 'string' && SESSION_ID.test(data.turnId)) idle.acknowledgedTurnId = data.turnId;
      else delete idle.acknowledgedTurnId;
    }
    delete idle.等待原因;
    const json = JSON.stringify(idle);
    if (!writeStatus(file, json, current.unchanged)) return false;

    // The provider summary also serves the legacy employee status. It may already belong to another session.
    const summary = join(dirname(directory), kind + '.json');
    try {
      const previous = readVersion(summary);
      if (previous?.data.session === sessionId && previous.data.狀態 === state &&
          previous.data.更新時間 === data.更新時間) {
        writeStatus(summary, json, previous.unchanged);
      }
    } catch {
      // The session file is authoritative and the replacement has already succeeded.
    }
    return true;
  } catch (error) {
    if (isMissingPath(error)) return false;
    throw error;
  }
}

export function dismissWaiting(
  roster: RosterFile,
  sessions: readonly Session[],
  employeeId: unknown,
  sessionId: unknown,
  options: HandleOptions = {},
): boolean {
  return markHandled('waiting', roster, sessions, employeeId, sessionId, options);
}

export function acknowledgeDone(
  roster: RosterFile,
  sessions: readonly Session[],
  employeeId: unknown,
  sessionId: unknown,
  options: HandleOptions = {},
): boolean {
  return markHandled('done', roster, sessions, employeeId, sessionId, options);
}
