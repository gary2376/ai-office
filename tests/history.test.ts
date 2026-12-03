import { mkdir, mkdtemp, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createHistoryReader } from '../src/main/history';

const NOW = Date.UTC(2026, 10, 30, 8, 0, 0);
const DAY = 86_400_000;
let dir: string;
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'history-')); await mkdir(join(dir, 'proj')); });
afterEach(() => rm(dir, { recursive: true, force: true }));

const user = (at: number, content: unknown, extra: object = {}) =>
  JSON.stringify({ type: 'user', timestamp: new Date(at).toISOString(), cwd: '/x/my-project', message: { content }, ...extra });
async function transcript(name: string, rows: string[], mtime = NOW, sub = 'proj') {
  const file = join(dir, sub, `${name}.jsonl`);
  await mkdir(join(dir, sub), { recursive: true });
  await writeFile(file, rows.join('\n') + '\n');
  await utimes(file, mtime / 1000, mtime / 1000);
  return file;
}
const pattern = () => [join(dir, '**', '*.jsonl')];
const labels = new Map([['s1', { name: '登入頁', project: 'webapp' }]]);

it('找出最近 14 天你交代過的指令，多個關鍵字須全部符合，最新的在前', async () => {
  await transcript('s1', [
    user(NOW - 3 * DAY, '先整理登入頁版面', { sessionId: 's1' }),
    user(NOW - 1 * DAY, '把登入頁的 bug 修掉', { sessionId: 's1' }),
    user(NOW - 2 * DAY, [{ type: 'tool_result', content: '登入頁 工具輸出' }], { sessionId: 's1' }),
    user(NOW - 20 * DAY, '太舊的登入頁指令', { sessionId: 's1' }),
  ]);
  const search = createHistoryReader(() => NOW);
  const hits = await search(pattern(), '登入頁 bug', labels, 'claude');
  expect(hits).toEqual([{ employeeId: 'claude', sessionId: 's1', name: '登入頁', project: 'webapp', at: NOW - DAY, text: '把登入頁的 bug 修掉' }]);
  const all = await search(pattern(), '登入頁', labels, 'claude');
  expect(all.map(({ text }) => text)).toEqual(['把登入頁的 bug 修掉', '先整理登入頁版面']);
});

it('續接產生的重複指令只出現一次，子代理與符號連結的對話不搜尋', async () => {
  const rows = [user(NOW - DAY, '共同的一句話', { sessionId: 'a' })];
  await transcript('a', rows);
  await transcript('b', rows.map((row) => row.replace('"a"', '"b"')));
  await transcript('agent-sub1', [user(NOW - DAY, '子代理指令', { sessionId: 'sub1' })]);
  await transcript('inner', [user(NOW - DAY, '子目錄的子代理', { sessionId: 'inner' })], NOW, 'proj/subagents');
  const outsideDir = await mkdtemp(join(tmpdir(), 'history-out-'));
  const outside = join(outsideDir, 'outside.jsonl');
  await writeFile(outside, user(NOW - DAY, '外部檔案內容', { sessionId: 'out' }) + '\n');
  await symlink(outside, join(dir, 'proj', 'link.jsonl'));
  const hits = await createHistoryReader(() => NOW)(pattern(), '', new Map(), 'claude');
  await rm(outsideDir, { recursive: true, force: true });
  expect(hits.map(({ text }) => text)).toEqual(['共同的一句話']);
});

it('秘密字樣被遮蔽、文字截短，空查詢最多回 30 筆，查詢最多回 50 筆', async () => {
  const rows = Array.from({ length: 70 }, (_, index) => user(NOW - index * 1000, `指令 ${index}`, { sessionId: 'many' }));
  rows.push(user(NOW - 100_000, '請用 token=abc123 登入', { sessionId: 'many' }));
  rows.push(user(NOW - 200_000, '長'.repeat(500), { sessionId: 'many' }));
  await transcript('many', rows);
  const search = createHistoryReader(() => NOW);
  expect(await search(pattern(), '', new Map(), 'claude')).toHaveLength(30);
  const matched = await search(pattern(), '指令', new Map(), 'claude');
  expect(matched).toHaveLength(50);
  const secret = await search(pattern(), '登入', new Map(), 'claude');
  expect(JSON.stringify(secret)).not.toContain('abc123');
  const long = await search(pattern(), '長長長', new Map(), 'claude');
  expect(Array.from(long[0].text).length).toBeLessThanOrEqual(300);
});

it('檔案變動後重新讀取，沒有 label 時用對話裡的資料夾名稱', async () => {
  const file = await transcript('s9', [user(NOW - DAY, '第一句', { sessionId: 's9' })]);
  const search = createHistoryReader(() => NOW);
  expect((await search(pattern(), '', new Map(), 'claude')).map(({ project }) => project)).toEqual(['my-project']);
  await writeFile(file, [user(NOW - DAY, '第一句', { sessionId: 's9' }), user(NOW - 1000, '第二句', { sessionId: 's9' })].join('\n') + '\n');
  await utimes(file, (NOW + 1000) / 1000, (NOW + 1000) / 1000);
  expect((await search(pattern(), '', new Map(), 'claude')).map(({ text }) => text)).toEqual(['第二句', '第一句']);
});

it.each([
  ['GitHub', 'ghp_' + 'A'.repeat(36), 'A'.repeat(24)],
  ['GitHub 細粒度', 'github_pat_' + 'B'.repeat(22) + '_' + 'C'.repeat(59), 'C'.repeat(23)],
  ['AWS', 'ASIA' + 'D'.repeat(16), 'D'.repeat(16)],
  ['Slack', 'xoxb-' + ['12345', '67890', 'fixturevalue'].join('-'), 'fixturevalue'],
  ['Google API', 'AIza' + 'E'.repeat(35), 'E'.repeat(25)],
  ['Google OAuth', 'ya29.' + 'F'.repeat(26), 'F'.repeat(26)],
  ['JWT', ['eyJfixtureheader', 'fixturepayload', 'fixturesignature'].join('.'), 'fixturepayload'],
  ['Bearer', 'Bearer fixture-auth-value', 'fixture-auth-value'],
  ['PEM 私鑰', '-----BEGIN OPENSSH PRIVATE KEY-----\nfixture-key-body\n-----END OPENSSH PRIVATE KEY-----', 'fixture-key-body'],
  ['未結束的 PEM 私鑰', '-----BEGIN RSA PRIVATE KEY-----\nfixture-rsa-body', 'fixture-rsa-body'],
  ['URL 帳密', 'postgres://fixture-user:fixture%40password@example.invalid/db', 'fixture-user'],
  ['URL 帳密含 @', 'https://user:first@fixture-password-tail@example.invalid', 'fixture-password-tail'],
  ['URL 單一使用者憑證', 'https://fixture-auth@example.invalid', 'fixture-auth'],
  ['sk- 類', 'sk-fixture-project-value', 'fixture-project-value'],
])('歷史搜尋隱藏 %s 內容，原值無法命中', async (_kind, input, secret) => {
  await transcript('credentials', [user(NOW - DAY, '請檢查 ' + input)]);
  const search = createHistoryReader(() => NOW);
  const hits = await search(pattern(), '請檢查', new Map(), 'claude');
  expect(hits).toHaveLength(1);
  expect(hits[0].text).toContain('***');
  expect(hits[0].text).not.toContain(secret);
  expect(await search(pattern(), secret, new Map(), 'claude')).toEqual([]);
});

it('歷史搜尋也遮蔽 cwd 推導出的專案名稱', async () => {
  const key = 'AKIA' + 'Q'.repeat(16);
  await transcript('credentials', [user(NOW - DAY, '檢查專案', { cwd: '/x/' + key })]);
  const search = createHistoryReader(() => NOW);
  expect(await search(pattern(), '', new Map(), 'claude')).toEqual([
    expect.objectContaining({ project: '***', text: '檢查專案' }),
  ]);
  expect(await search(pattern(), key, new Map(), 'claude')).toEqual([]);
});
