import type { PinnedSession, Session } from '../shared/types';

/** Only sessions nobody is waiting on can be hidden, and a hidden one that wakes up shows again on its own. */
export const canHide = (session: Pick<Session, 'state'>): boolean => session.state === 'idle' || session.state === 'done';

/** Hides what the user removed from the office; nothing on disk is touched. */
export function withoutHidden(sessions: Session[], hidden: readonly Pick<PinnedSession, 'employeeId' | 'sessionId'>[]): Session[] {
  if (!hidden.length) return sessions;
  const ids = new Set(hidden.map((item) => `${item.employeeId}\0${item.sessionId}`));
  return sessions.filter((session) => !ids.has(`${session.employeeId}\0${session.sessionId}`) || !canHide(session));
}
