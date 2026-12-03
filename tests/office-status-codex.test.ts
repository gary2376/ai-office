import { spawnSync } from 'node:child_process';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, it } from 'vitest';

const hook = fileURLToPath(new URL('../hooks/office-status-codex.cjs', import.meta.url));
const session = '019b8765-4321-7abc-8def-0123456789ab';
const input = { session_id: session, cwd: '/work/辦公室/' };
let fixture: string;
let root: string;
let sessions: string;

beforeEach(() => {
  fixture = mkdtempSync(join(tmpdir(), 'office-codex-hook-'));
  root = join(fixture, 'status');
  sessions = join(root, 'codex');
  mkdirSync(sessions, { recursive: true });
});
afterEach(() => rmSync(fixture, { recursive: true, force: true }));

function run(data: object | string, dir = root, args: string[] = [], nodeArgs: string[] = []) {
  const start = performance.now();
  const result = spawnSync(process.execPath, [...nodeArgs, hook, ...args], {
    input: typeof data === 'string' ? data : JSON.stringify(data),
    env: { PATH: process.env.PATH, HOME: fixture, AI_OFFICE_STATUS_DIR: dir, CODEX_HOME: fixture },
    encoding: 'utf8',
    timeout: 3000,
  });
  const elapsed = performance.now() - start;
  expect(result.error).toBeUndefined();
  expect(result.status).toBe(0);
  expect(result.stdout).toBe('');
  expect(result.stderr).toBe('');
  return elapsed;
}

function event(hook_event_name: string, extra = {}) {
  return run({ ...input, hook_event_name, ...extra });
}

function rolloutPath() {
  const directory = join(fixture, 'sessions', '2026', '12', '03');
  mkdirSync(directory, { recursive: true });
  return join(directory, 'rollout-2026-12-03T10-00-00-' + session + '.jsonl');
}

function writeRollout(file: string, rows: object[], id = session) {
  const metadata = { type: 'session_meta', payload: { id } };
  writeFileSync(file, [metadata, ...rows].map((row) => JSON.stringify(row)).join('\n'));
}

function status(state: string, action: string, title?: string, id = session, turnId?: string) {
  const raw = readFileSync(join(sessions, id + '.json'), 'utf8');
  expect(readFileSync(join(root, 'codex.json'), 'utf8')).toBe(raw);
  const data = JSON.parse(raw);
  expect(new Date(data.更新時間).toISOString()).toBe(data.更新時間);
  expect(data).toEqual({
    狀態: state, 正在做什麼: action, 專案: '辦公室', session: id, 更新時間: data.更新時間,
    ...(title === undefined ? {} : { 名稱: title }),
    ...(turnId === undefined ? {} : { turnId }),
  });
  return raw;
}

it('回報六種官方事件，依 thread ID 更新名稱與各自的狀態', () => {
  const index = join(fixture, 'session_index.jsonl');
  writeFileSync(index, 'x'.repeat(300_000) + '\n' + [
    { id: session, thread_name: '舊名稱' }, { id: session, thread_name: '第一個任務' },
    { id: 'other_thread', thread_name: '另一個任務' },
  ].map((row) => JSON.stringify(row)).join('\n') + '\n{broken');
  expect(event('SessionStart')).toBeLessThan(300);
  status('working', '開始處理任務', '第一個任務');

  writeFileSync(index, JSON.stringify({ id: session, thread_name: '改名後的任務' }));
  event('UserPromptSubmit', { prompt: 'private prompt' });
  status('working', '開始處理任務', '改名後的任務');
  event('PreToolUse', { tool_name: 'Bash', tool_input: { command: 'npm test -- password-here' } });
  status('working', '執行指令：npm test', '改名後的任務');
  event('PostToolUse', {
    tool_name: 'Bash', tool_input: { command: 'git status extra-argument' }, tool_response: 'private result',
  });
  status('working', '執行指令：git status', '改名後的任務');

  event('Stop', { last_assistant_message: 'private answer' });
  const first = status('done', '完成了，等你下一步', '改名後的任務');
  event('SessionStart', { session_id: 'other_thread' });
  status('working', '開始處理任務', undefined, 'other_thread');
  event('SessionEnd', { session_id: 'other_thread', reason: 'exit' });
  expect(existsSync(join(sessions, 'other_thread.json'))).toBe(false);
  expect(existsSync(join(root, 'codex.json'))).toBe(false);
  expect(readFileSync(join(sessions, session + '.json'), 'utf8')).toBe(first);
});

it('摘要遮蔽敏感標記、限制單行與字數', () => {
  event('PostToolUse', { tool_name: 'Edit', tool_input: { file_path: '/work/sk-sensitive\nsecond-line' } });
  status('working', '編輯 sk-***');
  event('PostToolUse', { tool_name: 'Edit', tool_input: { file_path: '/work/' + '字'.repeat(100) } });
  status('working', '編輯 ' + '字'.repeat(56) + '…');
});

it('略過非法 ID、無法解析或過大的 stdin、參數、未知事件與缺少的目錄', () => {
  const data = { ...input, hook_event_name: 'SessionStart' };
  for (const session_id of [null, '', '../escaped', 'one/two', 'abc\n', 'a'.repeat(81)]) {
    run({ ...data, session_id });
  }
  run('{broken');
  run({ ...data, padding: ' '.repeat(1024 * 1024) });
  run(data, root, ['unexpected']);
  event('SubagentStart');
  expect(readdirSync(root)).toEqual(['codex']);
  expect(readdirSync(sessions)).toEqual([]);
  run(data, join(fixture, 'missing'));
  expect(existsSync(join(fixture, 'missing'))).toBe(false);
  rmSync(sessions, { recursive: true });
  run(data);
  expect(readdirSync(root)).toEqual([]);
});

it('拒絕根目錄的祖先與 codex 子目錄的符號連結', () => {
  const outside = join(fixture, 'outside');
  mkdirSync(outside);
  const alias = join(fixture, 'alias');
  symlinkSync(fixture, alias);
  run({ ...input, hook_event_name: 'SessionStart' }, join(alias, 'status'));
  const childAlias = join(root, 'child-alias');
  symlinkSync(sessions, childAlias);
  run({ ...input, hook_event_name: 'SessionStart' }, childAlias + '/..');
  expect(readdirSync(sessions)).toEqual([]);
  rmSync(sessions, { recursive: true });
  symlinkSync(outside, sessions);
  event('SessionStart');
  expect(readdirSync(outside)).toEqual([]);
  expect(existsSync(join(root, 'codex.json'))).toBe(false);
});

it('清理只刪除檔名相符的過期紀錄，單次最多 20 個', () => {
  const old = new Date(Date.now() - 601_000);
  function seed(name: string, contents: string) {
    const file = join(sessions, name);
    writeFileSync(file, contents);
    utimesSync(file, old, old);
  }
  for (let i = 0; i < 21; i++) seed(`old-${i}.json`, JSON.stringify({ session: `old-${i}` }));
  seed('wrong.json', '{"session":"other"}');
  seed('bad name.json', '{"session":"bad name"}');
  seed('broken.json', '{');
  seed('other.txt', '{"session":"other"}');
  writeFileSync(join(sessions, 'fresh.json'), '{"session":"fresh"}');
  symlinkSync(join(sessions, 'other.txt'), join(sessions, 'other.json'));
  expect(event('Stop')).toBeLessThan(300);
  expect(readdirSync(sessions).filter((name) => name.startsWith('old-'))).toHaveLength(1);
  expect(readdirSync(sessions)).toEqual(expect.arrayContaining([
    'wrong.json', 'bad name.json', 'broken.json', 'other.txt', 'other.json', 'fresh.json', session + '.json',
  ]));
});

it('核准事件使用共用等待契約，後續 PostToolUse 恢復工作', () => {
  event('PermissionRequest', { tool_name: 'Bash', tool_input: { command: 'private permission data' } });
  const data = JSON.parse(readFileSync(join(sessions, session + '.json'), 'utf8'));
  expect(data).toEqual({
    session, 狀態: 'waiting', 等待原因: 'permission', 正在做什麼: '等你允許', 專案: '辦公室',
    更新時間: expect.any(String),
  });
  event('Stop');
  event('PreToolUse', { tool_name: 'Read' });
  expect(JSON.parse(readFileSync(join(sessions, session + '.json'), 'utf8'))).toEqual(data);
  event('PostToolUse', { tool_name: 'Read' });
  status('working', '讀取');
});

it('中斷後回到閒置，工具結束或送出新提示時恢復工作', () => {
  event('UserPromptSubmit');
  expect(event('Interrupt', { turn_id: 'turn_1' })).toBeLessThan(300);
  status('idle', '已中斷');
  event('PostToolUse', { tool_name: 'Read' });
  status('working', '讀取');
  event('Interrupt', { turn_id: 'turn_1' });
  status('idle', '已中斷');
  event('UserPromptSubmit');
  status('working', '開始處理任務');
});

it('模型成功、必要欄位缺失或 JSON 損毀時靜默略過，且不碰檔案系統', () => {
  const guard = join(fixture, 'fs-guard.cjs');
  writeFileSync(guard, `
    const fs = require('node:fs');
    const guard = () => { process.exitCode = 91; throw new Error('unexpected filesystem access'); };
    for (const method of ['openSync', 'lstatSync', 'opendirSync', 'writeFileSync', 'renameSync', 'unlinkSync']) {
      fs[method] = guard;
    }
    fs.realpathSync.native = guard;
  `);
  event('UserPromptSubmit');
  const before = status('working', '開始處理任務');
  const payload = {
    ...input, hook_event_name: 'PostModelRequest', turn_id: 'turn_1',
    transcript_path: join(fixture, 'rollout.jsonl'),
  };
  for (const data of [
    { ...payload, status: 'success' },
    { ...payload, status: 'failed' },
    { ...payload, status: 'failed', error: 'request failed', turn_id: undefined },
    { ...payload, status: 'failed', error: 'request failed', transcript_path: null },
    { ...payload, error: 'request failed' },
    '{"hook_event_name":"PostModelRequest"',
  ]) {
    expect(run(data, root, [], ['--require', guard])).toBeLessThan(300);
  }
  expect(status('working', '開始處理任務')).toBe(before);
});

it('模型失敗只採用同回合已確認的 rollout 限額錯誤', () => {
  const transcript_path = rolloutPath();
  event('UserPromptSubmit');
  const before = status('working', '開始處理任務');
  const timestamp = new Date().toISOString();
  const failure = { status: 'failed', error: 'request failed', turn_id: 'turn_1', transcript_path };
  function complete(code: string, turn_id = 'turn_1') {
    writeRollout(transcript_path, [{
      type: 'event_msg', timestamp,
      payload: { type: 'task_complete', turn_id, error: { codex_error_info: code } },
    }]);
  }
  complete('server_overloaded');
  event('PostModelRequest', { ...failure, error: 'usage_limit_exceeded' });
  expect(status('working', '開始處理任務')).toBe(before);
  complete('usage_limit_exceeded', 'older_turn');
  event('PostModelRequest', failure);
  expect(status('working', '開始處理任務')).toBe(before);
  complete('usage_limit_exceeded');
  expect(event('PostModelRequest', failure)).toBeLessThan(300);
  const overloaded = status('overloaded', '我要過勞了', undefined, session, 'turn_1');
  expect(JSON.parse(overloaded).更新時間).toBe(timestamp);
  event('Stop', { transcript_path, turn_id: 'turn_1' });
  status('overloaded', '我要過勞了', undefined, session, 'turn_1');
});

it('只採用 Codex sessions 內檔名和首筆 metadata 都屬於該 session 的 rollout', () => {
  const transcript = rolloutPath();
  const filename = basename(transcript);
  const project = dirname(transcript);
  const other = join(project, 'rollout-2026-12-03T10-00-00-other.jsonl');
  const outside = join(fixture, 'sessions-other');
  const alias = join(fixture, 'sessions', 'alias');
  const linkDirectory = join(fixture, 'sessions', 'link');
  mkdirSync(outside);
  mkdirSync(linkDirectory);
  const outsideFile = join(outside, filename);
  const link = join(linkDirectory, filename);
  symlinkSync(project, alias);
  symlinkSync(transcript, link);
  const completion = {
    type: 'event_msg', timestamp: new Date().toISOString(),
    payload: { type: 'task_complete', turn_id: 'turn_1' },
  };
  for (const file of [transcript, other, outsideFile]) writeRollout(file, [completion]);
  for (const path of [other, outsideFile, join(alias, filename), link]) {
    event('Stop', { transcript_path: path });
    status('done', '完成了，等你下一步');
  }
  writeRollout(transcript, [{ type: 'session_meta', payload: { id: session } }, completion], 'other');
  event('Stop', { transcript_path: transcript });
  status('done', '完成了，等你下一步');

  const largeRecord = { type: 'event_msg', payload: { message: 'x'.repeat(300_000) } };
  writeRollout(transcript, [largeRecord, completion]);
  event('Stop', { transcript_path: transcript });
  status('done', '完成了，等你下一步', undefined, session, 'turn_1');
});

it('只以 rollout 最新回合的結構化錯誤確認撞限，後續 PostToolUse 恢復工作', () => {
  const transcript_path = rolloutPath();
  const at = new Date().toISOString();
  const write = (...rows: object[]) => writeRollout(transcript_path, rows);
  const task = (code: string) => ({
    type: 'event_msg', timestamp: at, payload: {
      type: 'task_complete', turn_id: 'test-turn', error: {
        message: "You've hit your usage limit. Private error details.", codex_error_info: code,
      },
    },
  });

  write(task('server_overloaded'));
  event('Stop', { transcript_path });
  status('done', '完成了，等你下一步', undefined, session, 'test-turn');

  event('SessionEnd');
  write(task('usage_limit_exceeded'), { type: 'turn_context' });
  event('Stop', { transcript_path });
  status('done', '完成了，等你下一步');

  event('SessionEnd');
  write(task('usage_limit_exceeded'));
  event('Stop', { transcript_path });
  const raw = status('overloaded', '我要過勞了', undefined, session, 'test-turn');
  expect(JSON.parse(raw).更新時間).toBe(at);
  event('PreToolUse', { tool_name: 'Read' });
  event('PermissionRequest');
  expect(readFileSync(join(sessions, session + '.json'), 'utf8')).toBe(raw);
  event('PostToolUse', { tool_name: 'Read' });
  status('working', '讀取');
});

it('已有相同回合的處理紀錄時，重送 Stop 不會產生新的完成事件', () => {
  const file = join(sessions, session + '.json');
  event('Stop', { turn_id: 'turn_1' });
  const completed = JSON.parse(readFileSync(file, 'utf8'));
  expect(completed).toMatchObject({ 狀態: 'done', turnId: 'turn_1' });
  const idle = { ...completed, 狀態: 'idle', acknowledgedDoneAt: completed.更新時間 };
  writeFileSync(file, JSON.stringify(idle));
  event('Stop', { turn_id: 'turn_1' });
  expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(idle);
  event('UserPromptSubmit');
  const working = JSON.parse(readFileSync(file, 'utf8'));
  expect(working).toMatchObject({
    狀態: 'working', acknowledgedDoneAt: completed.更新時間, acknowledgedTurnId: 'turn_1',
  });
  event('Stop', { turn_id: 'turn_1' });
  expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(working);
  event('Stop', { turn_id: 'turn_2' });
  expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ 狀態: 'done', turnId: 'turn_2' });
});

it('保留 24 小時內可比對 rollout 的工作檔和防重送的完成確認檔', () => {
  const day = 24 * 60 * 60_000;
  for (const state of ['working', 'idle']) {
    for (const [suffix, age] of [['old', day + 60_000], ['valid', day - 60_000]] as const) {
      const id = `${state}-${suffix}`;
      const file = join(sessions, id + '.json');
      const time = new Date(Date.now() - age);
      writeFileSync(file, JSON.stringify({
        session: id, 狀態: state, 更新時間: time.toISOString(),
        ...(state === 'idle' ? { acknowledgedDoneAt: time.toISOString() } : {}),
      }));
      utimesSync(file, time, time);
    }
  }
  event('SessionStart');
  expect(readdirSync(sessions).sort()).toEqual([session + '.json', 'idle-valid.json', 'working-valid.json']);
});
