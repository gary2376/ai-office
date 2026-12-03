import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createAssignmentLog } from '../src/main/assignment-log';
import { assignmentButtonView } from '../src/renderer/assignment-note';

const DAY = 86_400_000;
let dir: string;
let now = 1_800_000_000_000;
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'assign-log-')); now = 1_800_000_000_000; });
afterEach(() => rm(dir, { recursive: true, force: true }));

it('記錄交辦去向，同一待辦只留最新一筆，重新載入後仍在', async () => {
  const log = createAssignmentLog(dir, () => now);
  log.record({ text: '整理登入頁', ai: 'Claude', target: 'demo-notes' });
  now += 1000;
  log.record({ text: '整理登入頁', ai: 'Codex', target: 'ai-office' });
  log.record({ text: '另一件事', ai: 'Claude', target: '家目錄' });
  expect(log.list()).toEqual([
    { text: '整理登入頁', ai: 'Codex', target: 'ai-office', at: now },
    { text: '另一件事', ai: 'Claude', target: '家目錄', at: now },
  ]);
  expect(createAssignmentLog(dir, () => now).list()).toHaveLength(2);
  expect((await stat(join(dir, 'assignments.json'))).mode & 0o777).toBe(0o600);
});

it('超過 30 天的紀錄不顯示，最多保留 100 筆，欄位會被清理與截短', () => {
  const log = createAssignmentLog(dir, () => now);
  log.record({ text: 'old', ai: 'Claude', target: 't' });
  now += 31 * DAY;
  expect(log.list()).toEqual([]);
  for (let i = 0; i < 120; i++) log.record({ text: `待辦 ${i}`, ai: 'Claude', target: 't' });
  expect(log.list()).toHaveLength(100);
  expect(log.list()[0].text).toBe('待辦 20');
  log.record({ text: 'a\nb\u0000c  d', ai: 'Claude', target: 'x'.repeat(200) });
  const last = log.list().at(-1)!;
  expect(last.text).toBe('a b c d');
  expect(Array.from(last.target)).toHaveLength(80);
});

it('空白或非字串欄位不記錄；壞檔、符號連結與過大檔案視為空', async () => {
  const log = createAssignmentLog(dir, () => now);
  log.record({ text: '  ', ai: 'Claude', target: 't' });
  log.record({ text: 1, ai: 'Claude', target: 't' });
  log.record({ text: 'x', ai: '', target: 't' });
  expect(log.list()).toEqual([]);
  await writeFile(join(dir, 'assignments.json'), '{broken');
  expect(createAssignmentLog(dir, () => now).list()).toEqual([]);
  await rm(join(dir, 'assignments.json'));
  const real = join(dir, 'real.json');
  await writeFile(real, JSON.stringify([{ text: 'x', ai: 'Claude', target: 't', at: now }]));
  await symlink(real, join(dir, 'assignments.json'));
  expect(createAssignmentLog(dir, () => now).list()).toEqual([]);
  await rm(join(dir, 'assignments.json'));
  await writeFile(join(dir, 'assignments.json'), ' '.repeat(300 * 1024));
  expect(createAssignmentLog(dir, () => now).list()).toEqual([]);
  expect(await readFile(real, 'utf8')).toContain('"x"');
});

it('白板按鈕：未交辦顯示「交辦」，已交辦顯示去向與時間且保留待辦預覽', () => {
  const format = (at: number) => `t${at}`;
  expect(assignmentButtonView('整理登入頁', undefined, format)).toEqual({ text: '交辦', title: '', tag: '', label: '交辦：整理登入頁' });
  expect(assignmentButtonView('整理登入頁', { text: 'x', ai: 'Claude', target: 'demo-notes', at: 5 }, format)).toEqual({
    text: '已交辦', title: '已交給 Claude・demo-notes（t5）', tag: '→ Claude・demo-notes（t5）', label: '交辦：整理登入頁（已交給 Claude・demo-notes（t5））',
  });
});
