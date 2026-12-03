import { spawnSync } from 'node:child_process';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assignSeats, discoverSessions } from '../src/main/sessions';
import type { RosterFile } from '../src/shared/types';
import { afterEach, beforeEach, expect, it } from 'vitest';

const hook = fileURLToPath(new URL('../hooks/office-status.cjs', import.meta.url));
let fixture: string;
let root: string;
let transcript: string;
const input = { session_id: 'session_1', cwd: '/private/work/專案/' };
const titleLine = (customTitle: string, sessionId = input.session_id) =>
  JSON.stringify({ type: 'custom-title', customTitle, sessionId });

beforeEach(() => {
  fixture = mkdtempSync(join(tmpdir(), 'office-hook-'));
  root = join(fixture, 'status');
  const project = join(fixture, 'projects', '-private-work-project');
  mkdirSync(root);
  mkdirSync(project, { recursive: true });
  transcript = join(project, input.session_id + '.jsonl');
});
afterEach(() => rmSync(fixture, { recursive: true, force: true }));

function run(data: object | string, dir = root) {
  const start = performance.now();
  const result = spawnSync(process.execPath, [hook], {
    input: typeof data === 'string' ? data : JSON.stringify(data),
    env: { PATH: process.env.PATH, HOME: fixture, AI_OFFICE_STATUS_DIR: dir, CLAUDE_CONFIG_DIR: fixture },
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
  return run({ ...input, hook_event_name, transcript_path: transcript, ...extra });
}

const sessionFile = (session = input.session_id) => join(root, 'claude', session + '.json');

function status(expected: object) {
  const raw = readFileSync(sessionFile(), 'utf8');
  expect(readFileSync(join(root, 'claude.json'), 'utf8')).toBe(raw);
  const data = JSON.parse(raw);
  expect(new Date(data.更新時間).toISOString()).toBe(data.更新時間);
  expect(data).toEqual({ ...expected, 專案: '專案', session: input.session_id, 更新時間: data.更新時間 });
  return raw;
}

it('寫入五種事件，工具與停止事件沿用名稱，結束時刪除自己的 session', () => {
  writeFileSync(transcript, [titleLine('舊名稱'), titleLine('初始名稱'), '{broken', ''].join('\n'));
  expect(event('SessionStart')).toBeLessThan(300);
  status({ 狀態: 'working', 正在做什麼: '開始處理任務', 名稱: '初始名稱' });

  writeFileSync(transcript, titleLine('更新名稱'));
  event('UserPromptSubmit');
  status({ 狀態: 'working', 正在做什麼: '開始處理任務', 名稱: '更新名稱' });

  writeFileSync(transcript, titleLine('這次不讀'));
  event('PostToolUse', { tool_name: 'Edit', tool_input: { file_path: '/private/sk-fake-example\nmore' } });
  const raw = status({ 狀態: 'working', 正在做什麼: '編輯 sk-***', 名稱: '更新名稱' });
  expect(raw).not.toContain('sk-fake-example');
  event('PostToolUse', { tool_name: 'Edit', tool_input: { file_path: '/private/' + '字'.repeat(100) } });
  status({ 狀態: 'working', 正在做什麼: '編輯 ' + '字'.repeat(56) + '…', 名稱: '更新名稱' });

  event('Stop');
  status({ 狀態: 'done', 正在做什麼: '完成了，等你下一步', 名稱: '更新名稱' });
  event('SessionStart', { session_id: 'another_session' });
  const latest = readFileSync(sessionFile('another_session'), 'utf8');
  event('SessionEnd');
  expect(existsSync(sessionFile())).toBe(false);
  expect(readFileSync(sessionFile('another_session'), 'utf8')).toBe(latest);
  expect(readFileSync(join(root, 'claude.json'), 'utf8')).toBe(latest);
});

it('只讀 transcript 尾端，略過截斷行與範圍外的名稱', () => {
  const truncated = titleLine('不可用');
  writeFileSync(transcript, 'x'.repeat(300_000) + truncated + '\n' +
    'x'.repeat(256 * 1024 - Buffer.byteLength(truncated + '\n')));
  event('SessionStart');
  status({ 狀態: 'working', 正在做什麼: '開始處理任務' });
  writeFileSync(transcript, 'x'.repeat(300_000) + '\n' + titleLine('找到名稱'));
  event('UserPromptSubmit');
  status({ 狀態: 'working', 正在做什麼: '開始處理任務', 名稱: '找到名稱' });
});

it('只從 Claude projects 內同 ID 的一般檔案與標題列讀取名稱', () => {
  const project = dirname(transcript);
  const other = join(project, 'other_session.jsonl');
  const outside = join(fixture, 'projects-other');
  mkdirSync(outside);
  const outsideFile = join(outside, basename(transcript));
  const aliasedProject = join(fixture, 'projects', 'alias');
  const linkProject = join(fixture, 'projects', 'link');
  mkdirSync(linkProject);
  const link = join(linkProject, basename(transcript));
  symlinkSync(project, aliasedProject);
  symlinkSync(transcript, link);
  writeFileSync(other, titleLine('其他檔名'));
  writeFileSync(outsideFile, titleLine('其他根目錄'));
  writeFileSync(transcript, titleLine('有效的名稱'));

  for (const path of [other, outsideFile, join(aliasedProject, basename(transcript)), link]) {
    event('SessionStart', { transcript_path: path });
    status({ 狀態: 'working', 正在做什麼: '開始處理任務' });
  }
  writeFileSync(transcript, titleLine('不同內容 ID', 'other_session'));
  event('SessionStart');
  status({ 狀態: 'working', 正在做什麼: '開始處理任務' });

  writeFileSync(transcript, titleLine('有效的名稱') + '\n' + titleLine('不同內容 ID', 'other_session'));
  event('SessionStart');
  status({ 狀態: 'working', 正在做什麼: '開始處理任務', 名稱: '有效的名稱' });
});

it('尾端大量空白行時仍能在時間門檻內取得名稱', () => {
  writeFileSync(transcript, titleLine('找到名稱') + '\n'.repeat(250_000));
  expect(event('SessionStart')).toBeLessThan(300);
  status({ 狀態: 'working', 正在做什麼: '開始處理任務', 名稱: '找到名稱' });
});

it('忽略非法 session、壞 JSON、超過 1 MiB 的有效 JSON 與不存在的狀態目錄', () => {
  for (const session_id of ['../escaped', 'bad/session', '', 'x'.repeat(81)]) {
    event('SessionStart', { session_id });
  }
  run('{broken');
  run(JSON.stringify({ ...input, hook_event_name: 'SessionStart', padding: ' '.repeat(1024 * 1024) }));
  run({ ...input, hook_event_name: 'SessionStart' }, join(root, 'missing'));
  expect(readdirSync(root)).toEqual([]);
});

it('狀態目錄的祖先是符號連結時，靜默離開且不寫入或清理', () => {
  const target = join(root, 'target');
  const redirectedRoot = join(target, 'status');
  const sessions = join(redirectedRoot, 'claude');
  mkdirSync(sessions, { recursive: true });
  const latest = join(redirectedRoot, 'claude.json');
  writeFileSync(latest, '原有內容');
  const stale = join(sessions, 'stale.json');
  writeFileSync(stale, '{"session":"stale"}');
  const old = new Date(Date.now() - 601_000);
  utimesSync(stale, old, old);

  const alias = join(root, 'alias');
  symlinkSync(target, alias);
  run({ ...input, hook_event_name: 'SessionStart' }, join(alias, 'status'));

  expect(readFileSync(latest, 'utf8')).toBe('原有內容');
  expect(readdirSync(sessions)).toEqual(['stale.json']);
});

it('claude 子目錄是符號連結時，靜默離開且不寫入或清理', () => {
  const target = join(root, 'target');
  mkdirSync(target);
  const stale = join(target, 'stale.json');
  writeFileSync(stale, '{"session":"stale"}');
  const old = new Date(Date.now() - 601_000);
  utimesSync(stale, old, old);
  symlinkSync(target, join(root, 'claude'));

  event('SessionStart');

  expect(existsSync(join(root, 'claude.json'))).toBe(false);
  expect(readdirSync(target)).toEqual(['stale.json']);
});

it('每次最多清理 20 個過期且檔名與 session 相符的狀態檔', () => {
  const dir = join(root, 'claude');
  mkdirSync(dir);
  const old = new Date(Date.now() - 601_000);
  for (let i = 0; i < 21; i++) {
    const file = join(dir, `old-${i}.json`);
    writeFileSync(file, JSON.stringify({ session: `old-${i}` }));
    utimesSync(file, old, old);
  }
  const text = join(dir, 'old.txt');
  writeFileSync(text, '');
  utimesSync(text, old, old);
  symlinkSync(text, join(dir, 'link.json'));
  mkdirSync(join(dir, 'directory.json'));
  writeFileSync(join(dir, 'fresh.json'), '{"session":"fresh"}');
  const unrelated = {
    'unrelated.json': '{}',
    'mismatch.json': '{"session":"other"}',
    'invalid name.json': '{"session":"invalid name"}',
    'broken.json': '{',
  };
  for (const [name, contents] of Object.entries(unrelated)) {
    const file = join(dir, name);
    writeFileSync(file, contents);
    utimesSync(file, old, old);
  }

  event('SessionStart');
  expect(readdirSync(dir).filter((name) => name.startsWith('old-'))).toHaveLength(1);
  expect(readdirSync(dir)).toEqual(expect.arrayContaining([
    'old.txt', 'link.json', 'directory.json', 'fresh.json', 'session_1.json',
  ]));
  event('Stop');
  expect(readdirSync(dir).filter((name) => name.startsWith('old-'))).toHaveLength(0);
  for (const [name, contents] of Object.entries(unrelated)) {
    expect(readFileSync(join(dir, name), 'utf8')).toBe(contents);
  }
});

it('只處理需要回覆的通知及 AskUserQuestion，Stop 保留等待直到後續事件或結束', () => {
  event('PreToolUse', { tool_name: 'Read' });
  event('Notification', { notification_type: 'auth_success' });
  expect(existsSync(sessionFile())).toBe(false);
  event('Notification', { notification_type: 'permission_prompt', message: '核准的私人內容' });
  const permission = status({ 狀態: 'waiting', 等待原因: 'permission', 正在做什麼: '等你允許' });
  event('Notification', { notification_type: 'unrelated', message: 'permission_prompt' });
  expect(readFileSync(sessionFile(), 'utf8')).toBe(permission);
  event('Notification', { notification_type: 'elicitation_dialog' });
  status({ 狀態: 'waiting', 等待原因: 'question', 正在做什麼: '等你回覆' });
  event('Notification', { notification_type: 'idle_prompt' });
  status({ 狀態: 'waiting', 等待原因: 'question', 正在做什麼: '等你回覆' });
  event('PreToolUse', { tool_name: 'AskUserQuestion', tool_input: { questions: ['私人問題'] } });
  status({ 狀態: 'waiting', 等待原因: 'question', 正在做什麼: '等你回覆' });
  event('PostToolUse', { tool_name: 'AskUserQuestion' });
  status({ 狀態: 'working', 正在做什麼: '使用 AskUserQuestion' });
  event('Notification', { notification_type: 'permission_prompt' });
  event('UserPromptSubmit');
  status({ 狀態: 'working', 正在做什麼: '開始處理任務' });
  event('Notification', { notification_type: 'idle_prompt' });
  status({ 狀態: 'working', 正在做什麼: '開始處理任務' });
  event('Stop');
  const done = status({ 狀態: 'done', 正在做什麼: '完成了，等你下一步' });
  event('Notification', { notification_type: 'idle_prompt' });
  expect(readFileSync(sessionFile(), 'utf8')).toBe(done);
  event('Notification', { notification_type: 'permission_prompt' });
  const waiting = status({ 狀態: 'waiting', 等待原因: 'permission', 正在做什麼: '等你允許' });
  event('Stop');
  expect(readFileSync(sessionFile(), 'utf8')).toBe(waiting);
  event('SessionEnd');
  expect(existsSync(sessionFile())).toBe(false);
  expect(existsSync(join(root, 'claude.json'))).toBe(false);
});

it('清理保留仍有效的等待、完成和過勞，且超過 24 小時才刪除', () => {
  mkdirSync(join(root, 'claude'));
  const day = 24 * 60 * 60_000;
  for (const reason of ['permission', 'question', 'idle', 'done', 'overloaded']) {
    for (const [suffix, age] of [['old', day + 60_000], ['valid', day - 60_000]] as const) {
      const id = `${reason}-${suffix}`;
      const time = new Date(Date.now() - age);
      writeFileSync(sessionFile(id), JSON.stringify({
        session: id, 狀態: ['done', 'overloaded'].includes(reason) ? reason : 'waiting', 更新時間: time.toISOString(),
      }));
      // Cleanup must use waiting's reported timestamp even if the file was recently copied.
      if (suffix === 'valid') utimesSync(sessionFile(id), time, time);
    }
  }
  event('SessionStart');
  expect(readdirSync(join(root, 'claude')).sort()).toEqual([
    'done-valid.json', 'idle-valid.json', 'overloaded-valid.json', 'permission-valid.json', 'question-valid.json', 'session_1.json',
  ]);
});

it('回合完成後保留在辦公室大廳，直到下一次有工作', async () => {
  const roster: RosterFile = {
    共用: { 書架: root, 白板: '' }, 活動門檻秒數: 60, 員工: [{ 座位: 1, id: 'claude' }],
  };
  const seats = async () => assignSeats(await discoverSessions(roster, Date.now(), root), 6);
  event('SessionStart');
  expect((await seats()).desks.map((item) => item.sessionId)).toEqual([input.session_id]);
  event('Stop');
  event('Notification', { notification_type: 'idle_prompt' });
  const completed = await seats();
  expect(completed.desks).toEqual([]);
  expect(completed.lobby.map((item) => item.sessionId)).toEqual([input.session_id]);
  expect(completed.meeting).toEqual({});
  event('PostToolUse', { tool_name: 'Read' });
  expect((await seats()).desks.map((item) => item.state)).toEqual(['working']);
});

it('只以 StopFailure 的限額類型標為過勞，忽略其他錯誤與訊息中的關鍵字', () => {
  event('SessionStart');
  const working = status({ 狀態: 'working', 正在做什麼: '開始處理任務' });
  for (const error of ['network', 'authentication_failed', 'billing_error', 'overloaded', 'unknown']) {
    event('StopFailure', { error, last_assistant_message: 'usage limit reached' });
    expect(readFileSync(sessionFile(), 'utf8')).toBe(working);
  }
  event('StopFailure', { error: 'rate_limit', error_details: 'private error details' });
  const overloaded = status({ 狀態: 'overloaded', 正在做什麼: '我要過勞了' });
  event('Stop');
  event('Notification', { notification_type: 'permission_prompt' });
  expect(readFileSync(sessionFile(), 'utf8')).toBe(overloaded);
  event('UserPromptSubmit');
  status({ 狀態: 'working', 正在做什麼: '開始處理任務' });
});

it('用 transcript 的助理訊息 ID 擋下同一回合重送的 Stop', () => {
  const assistant = (uuid: string) => JSON.stringify({ type: 'assistant', sessionId: input.session_id, uuid });
  writeFileSync(transcript, assistant('message_1'));
  event('Stop');
  const completed = JSON.parse(status({ 狀態: 'done', 正在做什麼: '完成了，等你下一步', turnId: 'message_1' }));
  const idle = { ...completed, 狀態: 'idle', acknowledgedDoneAt: completed.更新時間 };
  writeFileSync(sessionFile(), JSON.stringify(idle));
  event('Stop');
  expect(JSON.parse(readFileSync(sessionFile(), 'utf8'))).toEqual(idle);
  event('PostToolUse', { tool_name: 'Read' });
  const working = status({
    狀態: 'working', 正在做什麼: '讀取', acknowledgedDoneAt: completed.更新時間,
    acknowledgedTurnId: 'message_1',
  });
  event('Stop');
  expect(readFileSync(sessionFile(), 'utf8')).toBe(working);
  writeFileSync(transcript, assistant('message_1') + '\n' + assistant('message_2'));
  event('Stop');
  status({
    狀態: 'done', 正在做什麼: '完成了，等你下一步', turnId: 'message_2',
    acknowledgedDoneAt: completed.更新時間, acknowledgedTurnId: 'message_1',
  });
});
