import { expect, it } from 'vitest';
import { canHide, withoutHidden } from '../src/main/hidden-sessions';
import type { Session } from '../src/shared/types';

const session = (sessionId: string, state: Session['state'], employeeId = 'claude'): Session =>
  ({ employeeId, sessionId, name: sessionId, project: 'p', state, lastActivityMs: 0 });

it('只有待命與已完成的 session 能移除', () => {
  expect(['idle', 'done'].every((state) => canHide({ state } as Session))).toBe(true);
  expect(['working', 'waiting', 'overloaded'].some((state) => canHide({ state } as Session))).toBe(false);
});

it('隱藏清單只過濾同員工同 ID 且待命或完成的項目；醒來的 session 會自動回來', () => {
  const sessions = [session('a', 'idle'), session('a', 'idle', 'codex'), session('b', 'working'), session('c', 'done')];
  const hidden = [{ employeeId: 'claude', sessionId: 'a' }, { employeeId: 'claude', sessionId: 'b' }, { employeeId: 'claude', sessionId: 'c' }];
  expect(withoutHidden(sessions, hidden).map((item) => `${item.employeeId}:${item.sessionId}`)).toEqual(['codex:a', 'claude:b']);
  expect(withoutHidden(sessions, [])).toBe(sessions);
});
