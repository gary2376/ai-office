import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { readRecentAction, readSessionStatuses, readStatusFile } from '../src/main/doing';
import { createActivityLog } from '../src/main/activity';
import { buildSnapshot } from '../src/main/snapshot';

const now = Date.parse('2026-11-29T08:00:00Z');
const report = { 狀態: 'working', 正在做什麼: '整理測試', 更新時間: new Date(now).toISOString() };
const fixture = (kind: string) => new URL(`./fixtures/doing-${kind}.jsonl`, import.meta.url);
let dir: string;

beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'office-doing-')); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

it('狀態檔在 60 秒整仍有效，超過即失效', async () => {
  await writeFile(join(dir, 'claude.json'), JSON.stringify(report));
  expect(await readStatusFile(dir, 'claude', now + 60_000)).toMatchObject(report);
  expect(await readStatusFile(dir, 'claude', now + 60_001)).toBeNull();
  expect(await readStatusFile(dir, 'claude', now - 1)).toBeNull();
  expect(await readStatusFile(dir, 'missing', now)).toBeNull();
});

it.each([
  '{broken', 'null', '[]',
  JSON.stringify({ ...report, 狀態: 'offline' }),
  JSON.stringify({ ...report, 正在做什麼: 1 }),
  JSON.stringify({ ...report, 正在做什麼: '  ' }),
  JSON.stringify({ ...report, 專案: null }),
  JSON.stringify({ ...report, 更新時間: now }),
  JSON.stringify({ ...report, 更新時間: '2026-02-30T08:00:00Z' }),
])('拒絕損毀或不符契約的狀態檔 %s', async (json) => {
  await writeFile(join(dir, 'claude.json'), json);
  expect(await readStatusFile(dir, 'claude', now)).toBeNull();
});

it.each([
  ['claude', '編輯 範例.ts'],
  ['codex', '執行指令：curl'],
] as const)('解析 %s，略過壞行、缺欄位及工具輸出', async (kind, expected) => {
  const file = join(dir, 'session.jsonl');
  await writeFile(file, await readFile(fixture(kind)));
  expect(await readRecentAction(kind, file)).toBe(expected);
});

function claudeAction(name: string, input: object) {
  return JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name, input }] } });
}

it.each([
  ['/private/bin/npm test --flag /private/file "secret" a=b', '執行指令：npm test'],
  ['git commit -m "private message"', '執行指令：git commit'],
  ['curl -H fake', '執行指令：curl'],
  ['cat /private/file', '執行指令：cat'],
  ['npm "test"', '執行指令：npm'],
  ['npm test=private', '執行指令：npm'],
  ['npm private"', '執行指令：npm'],
  ['npm pri' + '\\' + '\n' + 'vate', '執行指令：npm'],
  ['npm test\\ data', '執行指令：npm'],
  ['npm a1234567890123456789', '執行指令：npm a1234567890123456789'],
  ['npm a12345678901234567890', '執行指令：npm'],
  ['npm build:ci_1-2', '執行指令：npm build:ci_1-2'],
  ['cd x && npm test', '執行指令：npm test'],
  ['cd x', '執行指令'],
  ['export API=private; env MODE=test sudo git commit', '執行指令：git commit'],
  ['cd "x && secret fake"', '執行指令'],
  ['run sk-fake ignored', '執行指令：run sk-***'],
  ['pwd\nprivate path', '執行指令：pwd'],
  ['x'.repeat(80) + ' test', '執行指令：' + 'x'.repeat(34) + '…'],
])('只顯示允許的 shell 欄位 %#', async (command, expected) => {
  const file = join(dir, 'session.jsonl');
  await writeFile(file, claudeAction('Bash', { command }));
  expect(await readRecentAction('claude', file)).toBe(expected);
});

it('編輯摘要最多 60 字', async () => {
  const file = join(dir, 'session.jsonl');
  await writeFile(file, claudeAction('Edit', { file_path: '/fake/' + '字'.repeat(100) }));
  expect(Array.from((await readRecentAction('claude', file)) ?? '')).toHaveLength(60);
});

it('略過從長行中間截入、看起來像完整 JSON 的片段', async () => {
  const file = join(dir, 'session.jsonl');
  const misleading = claudeAction('Grep', {}) + '\n';
  const valid = claudeAction('Read', {}) + '\n';
  const padding = 'x'.repeat(64 * 1024 - Buffer.byteLength(misleading + valid));
  await writeFile(file, 'x'.repeat(70_000) + misleading + valid + padding);
  // A misleading fragment alone would pass JSON.parse.
  expect(await readRecentAction('claude', file)).toBe('讀取');
  await writeFile(file, valid + 'x'.repeat(70_000) + misleading + '\n' +
    'x'.repeat(64 * 1024 - Buffer.byteLength(misleading + '\n')));
  expect(await readRecentAction('claude', file)).toBeNull();
});

it('支援 Codex 自訂工具呼叫，摘要不引用原始輸入', async () => {
  const file = join(dir, 'session.jsonl');
  await writeFile(file, JSON.stringify({
    type: 'response_item',
    payload: { type: 'custom_tool_call', name: 'apply_patch', input: 'FAKE_CONTENT' },
  }));
  expect(await readRecentAction('codex', file)).toBe('使用 apply_patch');
});

it('Codex 的 exec 自訂工具只顯示「執行工具」，不引用輸入程式碼', async () => {
  const file = join(dir, 'session.jsonl');
  await writeFile(file, JSON.stringify({
    type: 'response_item',
    payload: { type: 'custom_tool_call', name: 'exec', input: 'SECRET_CODE_sk-123' },
  }));
  expect(await readRecentAction('codex', file)).toBe('執行工具');
});

it('快照依書架推得狀態路徑，並依優先順序回退，工作人數維持由行程決定', async () => {
  const logs = join(dir, 'logs');
  const statusDir = join(dir, '辦公室', '狀態');
  await mkdir(logs);
  await mkdir(statusDir, { recursive: true });
  await writeFile(join(logs, 'fake.jsonl'), await readFile(fixture('claude')));
  const statusFile = join(statusDir, 'claude.json');
  const roster = {
    共用: { 書架: dir, 白板: '' },
    活動門檻秒數: 60,
    員工: [{ 座位: 1, id: 'claude', 偵測: { 行程: ['claude'], 活動紀錄: [join(logs, '*.jsonl')] } }],
  };
  const deps = { listProcesses: async () => [], newestMtime: async () => null };
  await writeFile(statusFile, JSON.stringify(report));
  expect(await buildSnapshot(roster, () => now, deps, undefined, statusDir, Promise.resolve([]))).toMatchObject({
    workingCount: 0,
    workingSessionCount: 0,
    waitingSessionCount: 0,
    doneSessionCount: 0,
    overloadedSessionCount: 0,
    sessionCount: 0,
    statuses: [{
      state: 'offline', doing: '整理測試', doingSource: 'status-file',
      detail: '找不到 claude 行程（狀態檔回報工作中）',
    }],
  });
  expect((await buildSnapshot(roster, () => now + 60_001, deps)).statuses[0]).toMatchObject({
    state: 'offline', doing: '編輯 範例.ts', doingSource: 'transcript',
  });
  await writeFile(statusFile, JSON.stringify({ ...report, 狀態: 'idle' }));
  const activeDeps = {
    listProcesses: async () => [{ pid: process.pid + 1, command: 'claude', args: 'claude' }],
    newestMtime: async () => now,
  };
  expect(await buildSnapshot(roster, () => now, activeDeps, undefined, statusDir, Promise.resolve([]))).toMatchObject({
    workingCount: 0,
    workingSessionCount: 0,
    waitingSessionCount: 0,
    doneSessionCount: 0,
    overloadedSessionCount: 0,
    sessionCount: 0,
    statuses: [{ state: 'working', doingSource: 'status-file', detail: expect.stringContaining('狀態檔回報閒置') }],
  });
  await rm(join(logs, 'fake.jsonl'));
  const { statuses } = await buildSnapshot(roster, () => now, deps, 4000, join(dir, 'missing'));
  expect(statuses[0].doingSource).toBeNull();
  expect(statuses[0]).not.toHaveProperty('doing');
});

it('狀態檔只接受最多 64 KiB 的一般檔案，拒絕連結檔與連結目錄', async () => {
  const file = join(dir, 'claude.json');
  const json = JSON.stringify(report);
  await writeFile(file, json + ' '.repeat(64 * 1024 - Buffer.byteLength(json)));
  expect(await readStatusFile(dir, 'claude', now)).toMatchObject(report);
  await writeFile(file, json + ' '.repeat(64 * 1024));
  expect(await readStatusFile(dir, 'claude', now)).toBeNull();
  await rm(file);
  await writeFile(join(dir, 'target.json'), json);
  await symlink('target.json', file);
  expect(await readStatusFile(dir, 'claude', now)).toBeNull();
  const actual = join(dir, 'real', 'child');
  await mkdir(actual, { recursive: true });
  await writeFile(join(actual, 'claude.json'), json);
  await symlink('real', join(dir, 'linked'));
  expect(await readStatusFile(join(dir, 'linked', 'child'), 'claude', now)).toBeNull();
});

it('從名冊 glob 選摘要時跳過較新的連結檔和連結目錄', async () => {
  const logs = join(dir, 'logs');
  const real = join(logs, 'real');
  await mkdir(real, { recursive: true });
  await writeFile(join(real, 'session.jsonl'), claudeAction('Bash', { command: 'npm test private-arg' }));
  await mkdir(join(dir, 'other'));
  const target = join(dir, 'other', 'private.jsonl');
  await writeFile(target, claudeAction('Bash', { command: 'git commit' }));
  await symlink(target, join(real, 'linked.jsonl'));
  await symlink(join(dir, 'other'), join(logs, 'linked'));
  expect(await readRecentAction('claude', join(real, 'linked.jsonl'))).toBeNull();
  expect(await readRecentAction('claude', join(logs, 'linked', 'private.jsonl'))).toBeNull();

  const snapshot = await buildSnapshot({
    共用: { 書架: dir, 白板: '' },
    活動門檻秒數: 60,
    員工: [{ 座位: 1, id: 'claude', 偵測: { 行程: [], 活動紀錄: [
      join(real, 'linked.jsonl'), join(logs, 'linked', 'private.jsonl'), join(logs, '*', '*.jsonl'),
    ] } }],
  }, () => now, { listProcesses: async () => [], newestMtime: async () => null });
  expect(snapshot.statuses[0].doing).toBe('執行指令：npm test');
});

it('快照與活動紀錄只收到已遮蔽、單行且限長的摘要', async () => {
  const roster = {
    共用: { 書架: dir, 白板: '' },
    活動門檻秒數: 60,
    員工: [{ 座位: 1, id: 'claude', 偵測: { 行程: [], 活動紀錄: [] } }],
  };
  const deps = { listProcesses: async () => [], newestMtime: async () => null };
  const snapshot = () => buildSnapshot(roster, () => now, deps, 4000, dir);
  const previous = await snapshot();
  const activity = createActivityLog(() => now);
  const file = join(dir, 'claude.json');
  await writeFile(file, JSON.stringify({ ...report, 正在做什麼: '整理\n\u0090\u202E資料 token=private\nsecond line' }));
  const masked = await snapshot();
  activity.record(previous, masked);
  expect(masked.statuses[0].doing).toBe('整理 資料 token***');
  expect(activity.getActivity()[0].摘要).toBe('整理 資料 token***');
  await writeFile(file, JSON.stringify({ ...report, 正在做什麼: '字'.repeat(61) }));
  const shortened = await snapshot();
  activity.record(masked, shortened);
  expect(activity.getActivity()[0].摘要).toBe('字'.repeat(59) + '…');
});

it('依更新時間取最新 20 筆 session，忽略過期、超大與符號連結', async () => {
  const sessions = join(dir, 'claude');
  await mkdir(sessions);
  const write = (id: string, age: number, extra = {}) => writeFile(
    join(sessions, id + '.json'),
    JSON.stringify({ ...report, 更新時間: new Date(now - age).toISOString(), ...extra }),
  );
  await Promise.all([
    ...Array.from({ length: 22 }, (_, i) => write(`session-${i}`, 59_981 + i, { 名稱: `任務 ${i}` })),
    write('stale', 60_001),
    write('future', -1000),
    write('large', 0, { padding: ' '.repeat(64 * 1024) }),
    writeFile(join(sessions, 'ignored.txt'), JSON.stringify(report)),
    writeFile(join(dir, 'valid.json'), JSON.stringify(report)),
  ]);
  await symlink(join(dir, 'valid.json'), join(sessions, 'link.json'));
  await symlink(sessions, join(dir, 'alias'));
  const statuses = await readSessionStatuses(dir, 'claude', now);
  expect(statuses.map((status) => status.session)).toEqual(
    Array.from({ length: 20 }, (_, i) => `session-${i}`),
  );
  expect(statuses[0]).toMatchObject({ 名稱: '任務 0', 正在做什麼: report.正在做什麼 });
  expect((await readSessionStatuses(dir, 'claude', now + 19)).map((status) => status.session)).toEqual(['session-0']);
  expect(await readSessionStatuses(dir, 'alias', now)).toEqual([]);
  expect(await readSessionStatuses(dir, '../claude', now)).toEqual([]);
  expect(await readSessionStatuses(dir, 'missing', now)).toEqual([]);
});

it.each([
  ['permission', '等你允許'],
  ['question', '等你回覆'],
  ['idle', '等你下一步'],
  [undefined, '等你下一步'],
] as const)('等待狀態 %s 超過 24 小時才過期，且顯示固定文字', async (reason, doing) => {
  const lifetime = 24 * 60 * 60_000;
  const waiting = { ...report, 狀態: 'waiting', 等待原因: reason, 正在做什麼: '通知中的私人內容' };
  await mkdir(join(dir, 'claude'));
  await Promise.all([
    writeFile(join(dir, 'claude.json'), JSON.stringify(waiting)),
    writeFile(join(dir, 'claude', 'pending.json'), JSON.stringify(waiting)),
  ]);
  const expected = { 狀態: 'waiting', 正在做什麼: doing };
  expect(await readStatusFile(dir, 'claude', now + lifetime - 60_000)).toMatchObject(expected);
  expect(await readSessionStatuses(dir, 'claude', now + lifetime - 60_000)).toEqual([expect.objectContaining(expected)]);
  expect(await readStatusFile(dir, 'claude', now + lifetime)).toMatchObject(expected);
  expect(await readSessionStatuses(dir, 'claude', now + lifetime)).toEqual([expect.objectContaining(expected)]);
  expect(await readStatusFile(dir, 'claude', now + lifetime + 1)).toBeNull();
  expect(await readSessionStatuses(dir, 'claude', now + lifetime + 1)).toEqual([]);
  expect(await readStatusFile(dir, 'claude', now + lifetime + 60_000)).toBeNull();
  expect(await readSessionStatuses(dir, 'claude', now + lifetime + 60_000)).toEqual([]);
});

it('拒絕等待原因中的自由文字', async () => {
  await writeFile(join(dir, 'claude.json'), JSON.stringify({ ...report, 狀態: 'waiting', 等待原因: '私人問題' }));
  expect(await readStatusFile(dir, 'claude', now)).toBeNull();
});

it('讀取最新一般狀態的筆數上限不排除 24 小時內的等待', async () => {
  const sessions = join(dir, 'claude');
  await mkdir(sessions);
  await Promise.all([
    ...Array.from({ length: 22 }, (_, index) =>
      writeFile(join(sessions, `worker-${index}.json`), JSON.stringify(report))),
    writeFile(join(sessions, 'waiting.json'), JSON.stringify({
      ...report, 狀態: 'waiting', 更新時間: new Date(now - 23 * 60 * 60_000).toISOString(),
    })),
  ]);
  const statuses = await readSessionStatuses(dir, 'claude', now);
  expect(statuses).toHaveLength(21);
  expect(statuses.at(-1)).toMatchObject({ session: 'waiting', 狀態: 'waiting' });
});
