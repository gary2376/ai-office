import { mkdir, mkdtemp, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createUsageReader } from '../src/main/usage';

const NOW = new Date(2026, 10, 30, 15, 0, 0).getTime();
const HOUR = 3600_000;
let dir: string;
let claudeRoot: string;
let codexRoot: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'usage-'));
  claudeRoot = join(dir, 'claude');
  codexRoot = join(dir, 'codex');
  await mkdir(join(claudeRoot, 'proj'), { recursive: true });
  await mkdir(join(codexRoot, '2026', '11', '30'), { recursive: true });
});
afterEach(() => rm(dir, { recursive: true, force: true }));

const iso = (ms: number) => new Date(ms).toISOString();
const lines = (rows: unknown[]) => rows.map((row) => JSON.stringify(row)).join('\n') + '\n';
const assistant = (id: string, at: number, usage: object, extra: object = {}) => ({
  type: 'assistant', timestamp: iso(at), requestId: 'r-' + id, sessionId: 'sess-1', cwd: '/x/my-project',
  message: { id, usage }, ...extra,
});
async function touch(file: string, mtime = NOW) {
  await utimes(file, mtime / 1000, mtime / 1000);
}
const reader = () => createUsageReader({ claude: claudeRoot, codex: codexRoot }, { clock: () => NOW });

it('Claude 以 message id＋requestId 去重，並依今日／5 小時／7 天分桶', async () => {
  const file = join(claudeRoot, 'proj', 'sess-1.jsonl');
  const usage = { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 100, cache_creation_input_tokens: 5 };
  await writeFile(file, lines([
    assistant('m1', NOW - HOUR, usage),
    assistant('m1', NOW - HOUR, usage), // streamed duplicate
    assistant('m2', NOW - 6 * HOUR, usage), // today, outside 5h
    assistant('m3', NOW - 3 * 24 * HOUR, usage), // inside 7 days only
    assistant('m4', NOW - 9 * 24 * HOUR, usage), // too old
    { type: 'user', timestamp: iso(NOW), message: { usage } },
  ]) + 'not json\n');
  await touch(file);
  const { providers, partial } = await reader()();
  expect(providers.claude.fiveHours.total).toBe(135);
  expect(providers.claude.today.total).toBe(270);
  expect(providers.claude.sevenDays.total).toBe(405);
  expect(providers.claude.today).toEqual({ input: 20, output: 40, cacheRead: 200, cacheWrite: 10, total: 270 });
  expect(partial).toBe(false);
});

it('同一則訊息出現在兩個檔案（續接）只算一次', async () => {
  const usage = { input_tokens: 1, output_tokens: 2 };
  for (const name of ['a', 'b']) {
    const file = join(claudeRoot, 'proj', `${name}.jsonl`);
    await writeFile(file, lines([assistant('dup', NOW - HOUR, usage)]));
    await touch(file);
  }
  expect((await reader()()).providers.claude.today.total).toBe(3);
});

it('Codex 以累計值相鄰差值計算，輸入欄位不重複計入快取', async () => {
  const file = join(codexRoot, '2026', '11', '30', 'rollout-2026-11-30T10-00-00-abc-123.jsonl');
  const total = (input: number, cached: number, output: number) => ({
    total_token_usage: { input_tokens: input, cached_input_tokens: cached, output_tokens: output, total_tokens: input + output },
  });
  const event = (at: number, info: object) => ({ type: 'event_msg', timestamp: iso(at), payload: { type: 'token_count', info } });
  await writeFile(file, lines([
    { type: 'session_meta', timestamp: iso(NOW - 4 * HOUR), payload: { id: 'abc-123', cwd: '/x/codex-project' } },
    event(NOW - 4 * HOUR, total(100, 40, 10)),
    event(NOW - 3 * HOUR, total(300, 100, 30)),
    event(NOW - 3 * HOUR + 1, total(300, 100, 30)), // repeated report adds nothing
  ]));
  await touch(file);
  const { providers, topSessions } = await reader()();
  expect(providers.codex.today).toEqual({ input: 200, output: 30, cacheRead: 100, cacheWrite: 0, total: 330 });
  expect(topSessions).toEqual([{ name: '未命名 abc-12', project: 'codex-project', total: 330 }]);
});

it('符號連結與超過單檔上限的檔案不被讀取，上限只標示部分資料', async () => {
  const real = join(dir, 'outside.jsonl');
  await writeFile(real, lines([assistant('s', NOW - HOUR, { input_tokens: 999, output_tokens: 1 })]));
  await symlink(real, join(claudeRoot, 'proj', 'link.jsonl'));
  const big = join(claudeRoot, 'proj', 'big.jsonl');
  await writeFile(big, lines([assistant('b', NOW - HOUR, { input_tokens: 5, output_tokens: 5 })]));
  await touch(big);
  const small = createUsageReader({ claude: claudeRoot }, { clock: () => NOW, maxFileBytes: 10 });
  const result = await small();
  expect(result.providers.claude.sevenDays.total).toBe(0);
  expect(result.partial).toBe(true);
  expect((await reader()()).providers.claude.sevenDays.total).toBe(10);
});

it('結果不含路徑或對話內容，名稱優先採用既有 session 標籤', async () => {
  const file = join(claudeRoot, 'proj', 'sess-1.jsonl');
  await writeFile(file, lines([assistant('m1', NOW - HOUR, { input_tokens: 1, output_tokens: 1 }, { cwd: '/secret/place/folder' })]));
  await touch(file);
  const labels = { claude: [{ sessionId: 'sess-1', name: '示範對話', project: 'demo-web', cwd: '/secret/place/folder' }] };
  const result = await reader()(labels);
  expect(result.topSessions).toEqual([{ name: '示範對話', project: 'folder', total: 2 }]);
  expect(JSON.stringify(result)).not.toContain('secret');
});

it('只重算變動檔：未變更的檔案使用快取', async () => {
  const file = join(claudeRoot, 'proj', 'sess-1.jsonl');
  await writeFile(file, lines([assistant('m1', NOW - HOUR, { input_tokens: 1, output_tokens: 1 })]));
  await touch(file);
  const getUsage = reader();
  expect((await getUsage()).providers.claude.today.total).toBe(2);
  await writeFile(file, lines([assistant('m1', NOW - HOUR, { input_tokens: 1, output_tokens: 1 }),
    assistant('m2', NOW - HOUR, { input_tokens: 3, output_tokens: 3 })]));
  await touch(file, NOW + 1000);
  expect((await getUsage()).providers.claude.today.total).toBe(8);
});
