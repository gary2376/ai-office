import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { parseTodos, removeDoneTodos } from '../src/main/todo';
import { createTodoExpiry, DONE_TTL_MS } from '../src/main/todo-expiry';

const key = (text: string, occurrence: number) => JSON.stringify([text, occurrence]);

it('只刪掉指定的已完成項目，保留其他行、換行與最後一行', () => {
  const text = '# 白板\n- [x] 舊的\n- [ ] 舊的\n- [x] 留著\n說明\n- [x] 舊的';
  expect(removeDoneTodos(text, new Set([key('舊的', 0)]))).toBe('# 白板\n- [ ] 舊的\n- [x] 留著\n說明\n- [x] 舊的');
  expect(removeDoneTodos(text, new Set([key('舊的', 0), key('舊的', 1)]))).toBe('# 白板\n- [ ] 舊的\n- [x] 留著\n說明');
  expect(removeDoneTodos('\uFEFF- [x] a\r\n- [ ] b\r\n', new Set([key('a', 0)]))).toBe('\uFEFF- [ ] b\r\n');
  expect(removeDoneTodos('- [x] a', new Set([key('a', 0)]))).toBe('');
  expect(removeDoneTodos('- [ ] a\n', new Set([key('a', 0)]))).toBe('- [ ] a\n');
});

it('程式碼圍欄內的 - [x] 不是待辦，不會被刪也不會被列出', () => {
  const text = '- [x] a\n```md\n- [x] a\n```\n~~~\n- [x] a\n~~~~\n- [x] b';
  expect(parseTodos(text).map((todo) => todo.text)).toEqual(['a', 'b']);
  expect(removeDoneTodos(text, new Set([key('a', 0)]))).toBe('```md\n- [x] a\n```\n~~~\n- [x] a\n~~~~\n- [x] b');
});

it('新勾選的同名待辦與其他白板的同名待辦不會沿用舊計時', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'expiry-'));
  const one = join(dir, 'one.md');
  const two = join(dir, 'two.md');
  writeFileSync(one, '- [x] 同名\n');
  writeFileSync(two, '- [x] 同名\n');
  let now = 0;
  const expiry = createTodoExpiry(dir, () => now);
  await expiry.sweep(one);
  now = DONE_TTL_MS - 1;
  await expiry.sweep(two);
  now = DONE_TTL_MS;
  writeFileSync(one, '- [x] 同名\n- [x] 同名\n');
  expect(await expiry.sweep(one)).toBe(1);
  expect(readFileSync(one, 'utf8')).toBe('- [x] 同名\n');
  expect(await expiry.sweep(two)).toBe(0);
  expect(readFileSync(two, 'utf8')).toBe('- [x] 同名\n');
});

it('完成滿一天才刪；未滿不動；取消勾選會重新計時；重開 App 仍記得', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'expiry-'));
  const board = join(dir, '待辦任務.md');
  writeFileSync(board, '- [x] 做完了\n- [ ] 還沒\n');
  let now = 1_000_000;
  const expiry = createTodoExpiry(dir, () => now);
  expect(await expiry.sweep(board)).toBe(0);

  now += DONE_TTL_MS - 1;
  expect(await createTodoExpiry(dir, () => now).sweep(board)).toBe(0);
  expect(readFileSync(board, 'utf8')).toContain('做完了');

  writeFileSync(board, '- [ ] 做完了\n- [ ] 還沒\n');
  await expiry.sweep(board);
  writeFileSync(board, '- [x] 做完了\n- [ ] 還沒\n');
  now += 5;
  await expiry.sweep(board);
  now += DONE_TTL_MS - 1;
  expect(await expiry.sweep(board)).toBe(0);

  now += 1;
  expect(await createTodoExpiry(dir, () => now).sweep(board)).toBe(1);
  expect(readFileSync(board, 'utf8')).toBe('- [ ] 還沒\n');
});
