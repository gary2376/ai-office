import { isMeetingEmployee, type LockerResult, type MeetingEmployee, type ResumeResult, type Session } from '../shared/types';
import { waitingAction } from '../shared/waiting';
import type { MeetingAssignment } from '../shared/seats';
import { truncateText } from './layout';
import type { Rect } from './layout';

export { assignSeats } from '../shared/seats';

export const stateLabel = { working: '工作中', waiting: '等你回覆', idle: '閒置', done: '已完成', overloaded: '我要過勞了' };
const lockerGroups = [
  ['project-rules', '專案規則'],
  ['project-map', '專案地圖'],
  ['project-memory', '專案記憶'],
  ['personal-rules', '員工私人規則'],
] as const;

export const CONTEXT_SHOW = 100_000;
export const CONTEXT_WARN = 300_000;

/** Conversation size hint: shown from 100k tokens, with a new-conversation suggestion from 300k. */
export function contextHint(tokens: number | undefined): { text: string; warn: boolean } | undefined {
  if (!tokens || tokens < CONTEXT_SHOW) return;
  const warn = tokens >= CONTEXT_WARN;
  return { text: `上下文約 ${Math.round(tokens / 1000)}k${warn ? '・建議開新對話' : ''}`, warn };
}

export function sessionDoing(session: Session): string | undefined {
  if (session.state === 'waiting') return waitingAction[session.waitingReason ?? 'question'];
  if (session.state === 'overloaded') return '我要過勞了';
  if (session.state === 'done') return '完成了，等你下一步';
  return session.doing;
}

export const sessionFilters = {
  all: '全部',
  waiting: '等我回覆',
  working: '工作中',
  done: '已完成',
  idle: '閒置',
} as const;

export type SessionFilter = keyof typeof sessionFilters;

export function filterSessions(sessions: readonly Session[], query: string, filter: SessionFilter) {
  const needle = query.toLowerCase();
  const counts: Record<SessionFilter, number> = { all: 0, waiting: 0, working: 0, done: 0, idle: 0 };
  const matches = sessions.filter((session) =>
    [session.name, session.project, session.doing, sessionDoing(session), session.lastPrompt]
      .some((value) => value?.toLowerCase().includes(needle)));
  for (const { state } of matches) {
    counts.all++;
    if (state !== 'overloaded') counts[state]++;
  }
  return { counts, sessions: filter === 'all' ? matches : matches.filter(({ state }) => state === filter) };
}

export function sessionBadges(sessions: readonly Session[], deskCount: number) {
  const working = sessions.filter(({ state }) => state === 'working').length;
  const waiting = sessions.filter(({ state }) => state === 'waiting').length;
  return { working: `${working} / ${deskCount}`, waiting: waiting ? `等你回覆 ${waiting}` : '' };
}

export function lockerLabel(seat: number, sessionName?: string, employeeName?: string): string {
  const title = `鐵櫃 ${String(seat).padStart(2, '0')}`;
  if (sessionName !== undefined) return `${title}：${sessionName}`;
  return employeeName ? `${title}：${employeeName}的全域規則` : `${title}（空）`;
}

export function lockerView(seat: number, { entries, sessionName, employeeName, note }: LockerResult) {
  const groups = lockerGroups.flatMap(([group, title]) => {
    const paths = entries.filter((entry) => entry.group === group);
    return paths.length ? [{ title, paths }] : [];
  });
  const title = lockerLabel(seat, sessionName, employeeName);
  return { title: employeeName && sessionName !== undefined ? `${title}（${employeeName}）` : title, groups, note };
}

export function deskName(name: string): string {
  return truncateText(name, 10);
}

export function sessionColor(employeeId: string): 'orange' | 'teal' | 'gray' {
  return employeeId === 'claude' ? 'orange' : employeeId === 'codex' ? 'teal' : 'gray';
}

export const meetingLabel: Record<MeetingEmployee, string> = {
  claude: 'Claude 室', codex: 'Codex 室',
};

export function meetingView(meeting: Partial<Record<MeetingEmployee, MeetingAssignment>>, area: MeetingEmployee): MeetingAssignment {
  return meeting[area] ?? { shown: [], overflow: 0 };
}

export function meetingSpriteRect(seat: { x: number; y: number }, w: number, h: number): Rect {
  return { x: seat.x - w / 2, y: seat.y - h, w, h };
}

export function sessionGroups(sessions: readonly Session[], preferred?: MeetingEmployee) {
  type Group = { id: 'desks' | 'lobby' | 'meeting'; name: string; members: Session[]; area?: MeetingEmployee | 'other' };
  const desks: Group = { id: 'desks', name: '辦公桌', members: [] };
  const lobby: Group = { id: 'lobby', name: '大廳（已完成）', members: [] };
  const rooms: Record<MeetingEmployee | 'other', Group> = {
    claude: { id: 'meeting', area: 'claude', name: meetingLabel.claude, members: [] },
    codex: { id: 'meeting', area: 'codex', name: meetingLabel.codex, members: [] },
    other: { id: 'meeting', area: 'other', name: '其他', members: [] },
  };
  for (const session of sessions) {
    const { employeeId } = session;
    const group = session.state === 'done' ? lobby
      : session.state === 'idle' ? rooms[isMeetingEmployee(employeeId) ? employeeId : 'other'] : desks;
    group.members.push(session);
  }
  for (const room of Object.values(rooms)) room.members.sort((a, b) => b.lastActivityMs - a.lastActivityMs);
  const selected = preferred && rooms[preferred];
  const remaining = [desks, lobby, ...Object.values(rooms)].filter((group) => group !== selected && group.members.length);
  return selected ? [selected, ...remaining] : remaining;
}

export function minutesAgo(activityMs: number, nowMs: number): string {
  return `${Math.max(0, Math.floor((nowMs - activityMs) / 60_000))} 分鐘前`;
}

export function sessionKey(session: Session): string {
  return JSON.stringify([session.employeeId, session.sessionId]);
}

type ResumeState = { pending: boolean; message: string };
type ResumeEvent = { type: 'start' } | { type: 'finish'; result: ResumeResult } | { type: 'error'; message: string };

export function resumeState(state: ResumeState, event: ResumeEvent): ResumeState {
  if (event.type === 'start') {
    return state.pending ? state : { pending: true, message: '正在開啟終端機…' };
  }
  if (!state.pending) return state;
  return { pending: false, message: event.type === 'error' ? event.message : event.result };
}
