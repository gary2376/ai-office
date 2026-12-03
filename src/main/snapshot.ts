import { resolve } from 'node:path';
import type { EmployeeStatus, OfficeSnapshot, RosterFile } from '../shared/types';
import { expandPath } from './roster';
import { discoverSessions } from './sessions';
import { detectStatus, realStatusDeps, type StatusDeps } from './status';

export async function buildSnapshot(
  roster: RosterFile,
  clock: () => number = Date.now,
  deps: StatusDeps = realStatusDeps,
  timeoutMs = 4000,
  statusDir = resolve(expandPath(roster.共用.書架), '辦公室', '狀態'),
  sessions = discoverSessions(roster, clock(), statusDir),
): Promise<OfficeSnapshot> {
  let processes: ReturnType<StatusDeps['listProcesses']> | undefined;
  const snapshotDeps = {
    listProcesses: () => processes ??= deps.listProcesses(),
    newestMtime: (patterns: string[]) => deps.newestMtime(patterns),
  };
  const seats = [...roster.員工].sort((a, b) => a.座位 - b.座位);
  const pendingStatuses = Promise.all(seats.map(async (seat) => {
    const detection = detectStatus(seat, clock, roster.活動門檻秒數, snapshotDeps, statusDir);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<EmployeeStatus>((resolve) => {
      timer = setTimeout(() => resolve({
        座位: seat.座位,
        id: seat.id,
        名稱: seat.名稱 ?? seat.id ?? '空位',
        state: 'idle',
        lastActivityMs: null,
        doingSource: null,
        detail: '偵測逾時',
      }), timeoutMs);
    });
    try {
      return await Promise.race([detection, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }));
  const [statuses, sessionList] = await Promise.all([pendingStatuses, sessions]);
  const workingSessionCount = sessionList.filter(({ state }) => state === 'working').length;
  return {
    workingCount: workingSessionCount,
    workingSessionCount,
    waitingSessionCount: sessionList.filter(({ state }) => state === 'waiting').length,
    doneSessionCount: sessionList.filter(({ state }) => state === 'done').length,
    overloadedSessionCount: sessionList.filter(({ state }) => state === 'overloaded').length,
    sessionCount: sessionList.length,
    seatCount: 6,
    statuses,
  };
}
