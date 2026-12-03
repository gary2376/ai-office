import type { PinnedSession, Session } from '../shared/types';

/** Applies the names the user chose in the office; the Claude/Codex conversation files are never touched. */
export function withRenames(sessions: Session[], renamed: readonly Pick<PinnedSession, 'employeeId' | 'sessionId' | 'name'>[]): Session[] {
  if (!renamed.length) return sessions;
  const names = new Map(renamed.map((item) => [`${item.employeeId}\0${item.sessionId}`, item.name]));
  return sessions.map((session) => {
    const name = names.get(`${session.employeeId}\0${session.sessionId}`);
    return name ? { ...session, name } : session;
  });
}

/** Trimmed single-line name of at most 80 characters; empty means "back to the original name". */
export function sessionNameInput(value: unknown): string {
  if (typeof value !== 'string' || /[\p{Cc}\p{Cf}\u2028\u2029]/u.test(value) || Array.from(value.trim()).length > 80) {
    throw new Error('名稱必須是 80 字以內的單行文字');
  }
  return value.trim();
}
