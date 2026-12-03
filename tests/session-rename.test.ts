import { describe, expect, it } from 'vitest';
import type { Session } from '../src/shared/types';
import { sessionNameInput, withRenames } from '../src/main/session-rename';

const session = (employeeId: string, sessionId: string, name: string) => ({ employeeId, sessionId, name }) as Session;

describe('重新命名 session', () => {
  it('只改到員工與 session ID 都相符的那一筆', () => {
    const list = [session('claude', 'a', '原名'), session('codex', 'a', '同 ID 另一員工'), session('claude', 'b', '另一筆')];
    const result = withRenames(list, [{ employeeId: 'claude', sessionId: 'a', name: '新名' }]);
    expect(result.map((item) => item.name)).toEqual(['新名', '同 ID 另一員工', '另一筆']);
    expect(list[0].name).toBe('原名');
  });

  it('沒有覆蓋名稱時原樣回傳', () => {
    const list = [session('claude', 'a', '原名')];
    expect(withRenames(list, [])).toBe(list);
  });

  it('輸入去頭尾空白；留空代表還原；拒絕多行、控制字元與超過 80 字', () => {
    expect(sessionNameInput('  新名稱 ')).toBe('新名稱');
    expect(sessionNameInput('   ')).toBe('');
    expect(() => sessionNameInput('a\nb')).toThrow('80 字');
    expect(() => sessionNameInput('a\u0007b')).toThrow('80 字');
    expect(() => sessionNameInput('a\u2028b')).toThrow('80 字');
    expect(() => sessionNameInput('字'.repeat(81))).toThrow('80 字');
    expect(() => sessionNameInput(42)).toThrow('80 字');
    expect(sessionNameInput('字'.repeat(80))).toHaveLength(80);
  });
});
