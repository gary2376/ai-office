import { isMeetingEmployee, type MeetingEmployee, type Session } from './types';

const priority: Record<Session['state'], number> = { waiting: 3, overloaded: 2, working: 1, done: 0, idle: 0 };
export const meetingCapacity = 8;

export interface MeetingAssignment {
  shown: Session[];
  overflow: number;
}

export function assignSeats(sessions: readonly Session[], deskCount: number) {
  const recent = [...sessions].sort((a, b) => b.lastActivityMs - a.lastActivityMs);
  const desks = recent.filter(({ state }) => priority[state] > 0)
    .sort((a, b) => priority[b.state] - priority[a.state])
    .slice(0, Math.max(0, Math.floor(deskCount)));
  const meeting: Partial<Record<MeetingEmployee, MeetingAssignment>> = {};
  for (const session of recent) {
    if (session.state !== 'idle' || !isMeetingEmployee(session.employeeId)) continue;
    const group = meeting[session.employeeId] ??= { shown: [], overflow: 0 };
    if (group.shown.length < meetingCapacity) group.shown.push(session);
    else group.overflow++;
  }
  const completed = recent.filter(({ state }) => state === 'done');
  const lobby = completed.slice(0, 8);
  const lobbyOverflow = completed.length - lobby.length;
  return { desks, lobby, meeting, lobbyOverflow };
}
