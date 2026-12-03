import { execFileSync } from 'node:child_process';
import { access, chmod, mkdir, mkdtemp, realpath, rm, stat, symlink, truncate, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  assignSeats, buildOsascript, contextSize, createResumeDeduper, typedPrompt, dedupeSameConversation, isSubagentTranscript, buildResumeCommand, createSessionAuthorization, createSessionCache,
  discoverSessions, resolveCliPath, resumeSession, validateResumeCwd,
} from '../src/main/sessions';
import type { RosterFile, Session } from '../src/shared/types';

const now = Date.parse('2026-11-29T08:00:00Z');
const day = 24 * 60 * 60 * 1000;
let dir: string;
let statusDir: string;
let codexIndex: string;
let projectDir: string;
let roster: RosterFile;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'office-sessions-'));
  statusDir = join(dir, '狀態');
  codexIndex = join(dir, '.codex', 'session_index.jsonl');
  projectDir = join(dir, 'projects', '範例專案');
  await Promise.all([
    mkdir(join(statusDir, 'claude'), { recursive: true }),
    mkdir(join(dir, '.codex'), { recursive: true }),
    mkdir(projectDir, { recursive: true }),
  ]);
  roster = {
    共用: { 書架: dir, 白板: join(dir, '白板.md') },
    活動門檻秒數: 5,
    員工: [
      { 座位: 1, id: 'claude', 偵測: { 行程: ['claude'], 活動紀錄: [join(dir, 'projects', '**', '*.jsonl')] } },
      { 座位: 2, id: 'codex', 偵測: { 行程: ['codex'], 活動紀錄: [codexIndex] } },
    ],
  };
});

afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

function lines(...entries: unknown[]): string {
  return entries.map((entry) => JSON.stringify(entry)).join('\n') + '\n';
}

async function transcript(sessionId: string, updated: number, content: string) {
  const path = join(projectDir, sessionId + '.jsonl');
  await writeFile(path, content);
  await utimes(path, updated / 1000, updated / 1000);
  return path;
}

function status(fields: object = {}) {
  return JSON.stringify({
    更新時間: new Date(now - 10_000).toISOString(),
    狀態: 'idle',
    名稱: '狀態\n名稱\u0000 token 原始內容',
    專案: '設定\t專案\u2028secret 原始內容',
    正在做什麼: '整理測試',
    ...fields,
  });
}

it('合併同一個 Claude session 並優先採用狀態檔，保留接續所需的 cwd', async () => {
  await writeFile(join(statusDir, 'claude', 'same-session.json'), status());
  await transcript('same-session', now - 1_000, lines(
    { type: 'custom-title', customTitle: '紀錄名稱' },
    { type: 'user', cwd: projectDir },
  ));
  expect(await discoverSessions(roster, now, statusDir)).toEqual([
    expect.objectContaining({
      employeeId: 'claude', sessionId: 'same-session', name: '狀態 名稱  token***',
      project: '設定 專案 secret***', state: 'idle', doing: '整理測試', cwd: projectDir,
    }),
  ]);
});

it('依 24 小時與 60 秒門檻補列 Claude，跳過壞行，採用最後的自訂名稱', async () => {
  await transcript('working', now - 60_000, lines(
    { type: 'custom-title', customTitle: '舊名稱' },
    { type: 'user', cwd: join(dir, '子\n專案') },
    { type: 'custom-title', customTitle: '名'.repeat(45) },
  ) + '{broken\n');
  await transcript('nameless', now - day, lines({ type: 'custom-title', customTitle: ' \t ' }));
  await transcript('named-old', now - day - 1_000, lines({ type: 'custom-title', customTitle: '舊但有名稱' }));
  await transcript('unnamed-too-old', now - day - 1_000, lines({ type: 'user' }));
  const sessions = await discoverSessions(roster, now, statusDir);
  expect(sessions.map(({ sessionId }) => sessionId).sort()).toEqual(['named-old', 'nameless', 'working']);
  expect(sessions).toHaveLength(3);
  expect(sessions).toContainEqual(expect.objectContaining({
    sessionId: 'working', state: 'working', project: '子 專案', lastActivityMs: now - 60_000,
  }));
  expect(Array.from(sessions.find(({ sessionId }) => sessionId === 'working')!.name)).toHaveLength(30);
  expect(sessions).toContainEqual(expect.objectContaining({
    sessionId: 'nameless', name: expect.stringMatching(/^未命名.*namele$/),
    state: 'idle', project: '範例專案', lastActivityMs: now - day,
  }));
});

it('Claude 只解析最近 60 個紀錄與每個檔案最後 256 KiB', async () => {
  await transcript('large', now - 1_000,
    lines({ type: 'custom-title', customTitle: '尾端範圍外' }) + 'x'.repeat(300 * 1024) + '\n' +
    lines({ type: 'custom-title', customTitle: '尾端名稱' }));
  await transcript('prefix-only', now - 2_000,
    lines({ type: 'custom-title', customTitle: '前段名稱' }) + 'x'.repeat(300 * 1024));
  await Promise.all(Array.from({ length: 59 }, (_, index) =>
    transcript(`other-${index}`, now - (index + 3) * 1_000, lines({ type: 'user' })),
  ));
  const sessions = await discoverSessions(roster, now, statusDir);
  expect(sessions).toHaveLength(60);
  expect(sessions).toContainEqual(expect.objectContaining({ sessionId: 'large', name: '尾端名稱' }));
  expect(sessions).toContainEqual(expect.objectContaining({
    sessionId: 'prefix-only', name: expect.stringMatching(/^未命名.*prefix$/),
  }));
  expect(sessions.some(({ sessionId }) => sessionId === 'other-58')).toBe(false);
});

it('排除符號連結與過大的狀態檔，其他來源仍能探索', async () => {
  const externalDir = join(dir, 'external');
  await mkdir(externalDir);
  const external = join(externalDir, 'outside.jsonl');
  await writeFile(external, lines({ type: 'custom-title', customTitle: '不可讀' }));
  await utimes(external, now / 1000, now / 1000);
  await symlink(external, join(projectDir, 'linked-file.jsonl'));
  await symlink(externalDir, join(dir, 'projects', 'linked-directory'), 'dir');
  const externalStatus = join(dir, 'outside.json');
  await writeFile(externalStatus, status());
  await symlink(externalStatus, join(statusDir, 'claude', 'linked-status.json'));
  const externalIndex = join(externalDir, 'outside-index.jsonl');
  await writeFile(externalIndex, lines({ id: 'linked-index', updated_at: new Date(now).toISOString() }));
  await symlink(externalIndex, codexIndex);
  const tooBig = join(statusDir, 'claude', 'oversize.json');
  await writeFile(tooBig, status() + ' '.repeat(128 * 1024));
  await transcript('normal', now - 1_000, lines({ type: 'custom-title', customTitle: '有效' }));
  expect((await discoverSessions(roster, now, statusDir)).map(({ sessionId }) => sessionId)).toEqual(['normal']);
});

it('Codex 取近期索引，略過壞行並保留每個 id 的最新活動', async () => {
  const index = (id: string, updated: number, thread_name?: string) => ({
    id, thread_name, updated_at: new Date(updated).toISOString(),
  });
  await writeFile(codexIndex,
    lines(index('duplicate', now - 60_000, '最新\u2029 password 不顯示')) + 'null\n{bad\n' + lines(
      index('duplicate', now - 90_000, '舊的'),
      index('unnamed', now - day),
      index('too-old', now - day - 1),
      { id: 'invalid', updated_at: 'invalid' },
    ));
  const sessions = await discoverSessions(roster, now, statusDir);
  expect(sessions).toHaveLength(2);
  expect(sessions).toContainEqual(expect.objectContaining({
    employeeId: 'codex', sessionId: 'duplicate', name: '最新  password***',
    lastActivityMs: now - 60_000, state: 'working',
  }));
  expect(sessions).toContainEqual(expect.objectContaining({
    employeeId: 'codex', sessionId: 'unnamed', name: expect.stringMatching(/^未命名.*unname$/),
    lastActivityMs: now - day, state: 'idle',
  }));
});

it('超大索引仍受讀取限制，且 Claude 不受索引失敗影響', async () => {
  await writeFile(codexIndex, lines({ id: 'index-prefix', updated_at: new Date(now).toISOString() }));
  await truncate(codexIndex, 64 * 1024 * 1024);
  await transcript('normal', now - 1_000, lines({ type: 'user' }));
  expect((await discoverSessions(roster, now, statusDir)).map(({ sessionId }) => sessionId)).toEqual(['normal']);
});

function session(sessionId: string, state: Session['state'] = 'working', lastActivityMs = now): Session {
  return { employeeId: 'claude', sessionId, name: sessionId, project: '', state, lastActivityMs };
}

it('工作中的 session 依活動順序坐書桌，僅閒置者進會議室', () => {
  const sessions = [
    session('work-old', 'working', 1), session('idle-new', 'idle', 7),
    session('work-new', 'working', 6), session('idle-old', 'idle', 0),
    session('work-mid', 'working', 4),
  ];
  const ids = (items: Session[]) => items.map(({ sessionId }) => sessionId);
  const { desks, meeting } = assignSeats(sessions, 2);
  expect(ids(desks)).toEqual(['work-new', 'work-mid']);
  expect(meeting.claude?.shown.map(({ sessionId }) => sessionId)).toEqual(['idle-new', 'idle-old']);
  expect(ids(sessions)).toEqual(['work-old', 'idle-new', 'work-new', 'idle-old', 'work-mid']);
  expect(assignSeats(sessions, 0).desks).toEqual([]);
  expect(ids(assignSeats(sessions, 9).desks)).toEqual(['work-new', 'work-mid', 'work-old']);
});

it.each([
  ['missing', 'safe_1'], ['codex', 'safe_1'], ['claude', 'unlisted'],
  ['claude', '../bad'], ['claude', 'a'.repeat(81)], ['claude', 'safe_1\n'],
])('接續拒絕未授權的員工與 session %#', async (employeeId, sessionId) => {
  const execute = vi.fn(async (_script: string) => {});
  const sessions = [session('safe_1'), session('../bad'), session('a'.repeat(81)), session('safe_1\n')];
  await expect(resumeSession(roster, sessions, employeeId, sessionId, { execute })).rejects.toThrow();
  expect(execute).not.toHaveBeenCalled();
});

async function fakeScreen(): Promise<string> {
  // Stand-in for /usr/bin/screen: "-dmS name cmd…" runs cmd in the foreground, "-ls" lists nothing, "-x" attaches nothing.
  const file = join(dir, 'fake-screen');
  await writeFile(file, '#!/bin/sh\ncase "$1" in\n  -dmS) shift 2; exec "$@" ;;\n  -ls) exit 1 ;;\n  -x) exit 0 ;;\nesac\n', { mode: 0o700 });
  return file;
}

async function fakeCli(kind: 'claude' | 'codex', path = join(dir, '.local', 'bin', kind)) {
  await mkdir(join(path, '..'), { recursive: true });
  await writeFile(path, '#!/bin/sh\nprintf "%s\\0" "$PWD" "$@"\n', { mode: 0o755 });
  return path;
}

it.each(['claude', 'codex'] as const)('只在固定目錄解析 %s，接受指向可執行一般檔案的連結', async (kind) => {
  const first = join(dir, '.local', 'bin', kind);
  const second = join(dir, '.claude', 'local', kind);
  const third = join(dir, '.npm-global', 'bin', kind);
  await mkdir(first, { recursive: true });
  await mkdir(join(second, '..'), { recursive: true });
  await mkdir(join(third, '..'), { recursive: true });
  await writeFile(second, '', { mode: 0o644 });
  await fakeCli(kind, join(dir, kind));
  const deps = {
    home: dir,
    // Keep the test independent of system-wide CLI installations.
    stat: (path: string) => path.startsWith(dir + '/') ? stat(path) : Promise.reject(new Error('不存在')),
    access,
  };
  await expect(resolveCliPath(kind, deps)).rejects.toThrow(`找不到 ${kind} 執行檔`);
  await symlink(join(dir, kind), third);
  expect(await resolveCliPath(kind, deps)).toBe(third);
  await chmod(second, 0o755);
  expect(await resolveCliPath(kind, deps)).toBe(second);
});

it.each(['claude', 'codex'] as const)('透過假執行器接續 %s，失效 cwd 改用家目錄', async (employeeId) => {
  const cli = await fakeCli(employeeId);
  const execute = vi.fn(async (_script: string) => {});
  const item = { ...session('safe_1-2'), employeeId, cwd: join(dir, 'missing') };
  await expect(resumeSession(roster, [item], employeeId, item.sessionId, { execute, home: dir }))
    .resolves.toBe('已在終端機開啟（已改用家目錄）');
  expect(execute).toHaveBeenCalledTimes(1);
  expect(execute).toHaveBeenCalledWith(
    buildOsascript(buildResumeCommand(employeeId, cli, await realpath(dir), item.sessionId)),
  );
});

it('接續採用已列出的 session 目錄，並遮蔽執行器錯誤內容', async () => {
  const cli = await fakeCli('claude');
  const execute = vi.fn(async (_script: string) => {});
  const item = { ...session('safe_1-2'), cwd: projectDir };
  await expect(resumeSession(roster, [item], 'claude', item.sessionId, { execute, home: dir }))
    .resolves.toBe('已在終端機開啟');
  expect(execute).toHaveBeenCalledTimes(1);
  expect(execute).toHaveBeenCalledWith(
    buildOsascript(buildResumeCommand('claude', cli, await realpath(projectDir), item.sessionId)),
  );
  execute.mockRejectedValueOnce(new Error(projectDir + ' ' + cli));
  await expect(resumeSession(roster, [item], 'claude', item.sessionId, { execute, home: dir }))
    .rejects.toThrow(/^無法在終端機接續工作階段$/);
});

it('拒絕家目錄外的路徑、符號連結逃逸與群組可寫目錄', async () => {
  const cli = await fakeCli('claude');
  const outside = '/usr';
  const escaped = join(dir, 'escaped');
  await symlink(outside, escaped);
  await chmod(projectDir, 0o775);
  for (const cwd of [outside, escaped, projectDir]) {
    const execute = vi.fn(async (_script: string) => {});
    const item = { ...session('safe_1'), cwd };
    await expect(resumeSession(roster, [item], 'claude', item.sessionId, { execute, home: dir }))
      .resolves.toBe('已在終端機開啟（已改用家目錄）');
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalledWith(
      buildOsascript(buildResumeCommand('claude', cli, await realpath(dir), item.sessionId)),
    );
  }
});

it('可用自己的專案，包括位於群組可寫上層之下，並拒絕其他帳號擁有的專案', async () => {
  await chmod(dir, 0o775);
  await chmod(projectDir, 0o755);
  await expect(validateResumeCwd(projectDir, dir)).resolves.toBe(await realpath(projectDir));
  const uid = (await stat(projectDir)).uid;
  const getuid = vi.spyOn(process as NodeJS.Process & { getuid: () => number }, 'getuid').mockReturnValue(uid + 1);
  try {
    await expect(validateResumeCwd(projectDir, dir)).resolves.toBeUndefined();
  } finally {
    getuid.mockRestore();
  }
  await chmod(projectDir, 0o757);
  await expect(validateResumeCwd(projectDir, dir)).resolves.toBeUndefined();
});

it('接續授權從最後一次發布起算十分鐘，畫面只收到不含 cwd 的清單', () => {
  let clock = 0;
  const authorization = createSessionAuthorization(() => clock);
  const item = { ...session('safe_1'), cwd: projectDir };
  expect(authorization.publish([item])).toEqual([session('safe_1')]);
  clock = 599_999;
  expect(authorization.get()).toEqual([item]);
  clock = 600_000;
  expect(() => authorization.get()).toThrow('請重新整理工作階段清單後再接續');
  authorization.publish([item]);
  expect(authorization.get()).toEqual([item]);
  authorization.clear();
  expect(() => authorization.get()).toThrow('請重新整理工作階段清單後再接續');
});

it('smoke 模式回報已略過且不呼叫執行器', async () => {
  const execute = vi.fn(async (_script: string) => {});
  const report = vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.stubEnv('AI_OFFICE_SMOKE', '1');
  try {
    const item = session('safe_1');
    const result = await resumeSession(roster, [item], 'claude', item.sessionId, { execute });
    expect(result).toBe('已略過');
    expect(execute).not.toHaveBeenCalled();
    expect(report.mock.calls.flat().join(' ')).toContain('已略過');
  } finally {
    vi.unstubAllEnvs();
    report.mockRestore();
  }
});

it.each([
  ['claude', ['--bg', '--resume', 'safe_1-2']],
  ['codex', ['resume', 'safe_1-2']],
] as const)('保留 %s 工作目錄中的特殊字元與接續參數', async (kind, tail) => {
  const cwd = join(dir, "space single' double\" $(printf fake) `printf fake`\nnext \\ line");
  await mkdir(cwd);
  const cli = await fakeCli(kind, join(dir, "cli's bin", kind));
  await writeFile(join(dir, '.zshenv'), 'exit 23\n');
  const command = buildResumeCommand(kind, cli, cwd, 'safe_1-2', await fakeScreen());
  expect(command).toMatch(/^\/bin\/zsh -f -c '/);
  let output: string;
  try {
    output = execFileSync('/bin/sh', ['-c', command], {
      encoding: 'utf8', env: { ...process.env, ZDOTDIR: dir },
    });
  } catch (error) {
    // Claude: no background job exists for the fake ID, so the script reports it and exits 1 after --bg.
    output = (error as { stdout: string }).stdout;
  }
  expect(output.split('\0').slice(0, 1 + tail.length + 1)).toEqual([cwd, ...tail, expect.any(String)]);
});

it('AppleScript 字串還原命令原文，含引號、反斜線及換行', () => {
  const cwd = join(dir, "space single' double\" $(printf fake) `printf fake`\nnext \\ line");
  const command = buildResumeCommand('claude', join(dir, '.local/bin/claude'), cwd, 'safe_1-2');
  const script = buildOsascript(command);
  expect(script).toMatch(/^tell application "Terminal"\n/);
  expect(script).toMatch(/\n\s*activate\nend tell\s*$/);
  const expression = script.match(/^\s*do script (.+)$/m)?.[1];
  expect(expression).toBeDefined();
  if (process.platform === 'darwin') {
    // Evaluate only the string expression. The Terminal application is never addressed.
    expect(execFileSync('/usr/bin/osascript', ['-e', 'return ' + expression], { encoding: 'utf8' }))
      .toBe(command + '\n');
  }
});

it('從名冊指定的 Codex rollout 補回 cwd，忽略與索引 ID 不符的中繼資料', async () => {
  const rollouts = join(dir, '.codex', 'sessions', '2026', '11', '29');
  await mkdir(rollouts, { recursive: true });
  roster.員工[1].偵測!.活動紀錄 = [join(dir, '.codex', 'sessions', '**', '*.jsonl')];
  const updated_at = new Date(now).toISOString();
  await writeFile(codexIndex, lines({ id: 'valid', updated_at }, { id: 'mismatch', updated_at }));
  const prefix = join(rollouts, 'rollout-2026-11-29T08-00-00-');
  await writeFile(prefix + 'valid.jsonl', lines({ type: 'session_meta', payload: { id: 'valid', cwd: projectDir } }));
  await writeFile(prefix + 'mismatch.jsonl', lines({ type: 'session_meta', payload: { id: 'valid', cwd: dir } }));

  const sessions = await discoverSessions(roster, now, statusDir);
  expect(sessions.find(({ sessionId }) => sessionId === 'valid')).toMatchObject({ cwd: projectDir, project: '範例專案' });
  expect(sessions.find(({ sessionId }) => sessionId === 'mismatch')).not.toHaveProperty('cwd');
});

it('計入超過 20 筆的有效狀態檔，未來的紀錄時間標為閒置', async () => {
  await Promise.all(Array.from({ length: 21 }, (_, i) =>
    writeFile(join(statusDir, 'claude', `status-${i}.json`), status({ 狀態: 'working', 名稱: `對話 ${i}` })),
  ));
  await transcript('clock-skew', now + 10_000, lines({ type: 'user' }));
  const sessions = await discoverSessions(roster, now, statusDir);
  expect(sessions.filter(({ state }) => state === 'working')).toHaveLength(21);
  expect(sessions.find(({ sessionId }) => sessionId === 'clock-skew')?.state).toBe('idle');
});

it('Codex 把連字號開頭的 ID 當成值；Claude 背景接續直接拒絕連字號開頭的 ID', async () => {
  const cli = await fakeCli('codex');
  const command = buildResumeCommand('codex', cli, dir, '--help', await fakeScreen());
  expect(execFileSync('/bin/sh', ['-c', command], { encoding: 'utf8' }).split('\0').slice(0, 4))
    .toEqual([dir, 'resume', '--', '--help']);
  expect(() => buildResumeCommand('claude', cli, dir, '--help')).toThrow('Session ID 格式不符');
});

it('Claude 接續腳本：先找既有背景工作，沒有才 --bg --resume，並以工作 id 當檢視器 attach', () => {
  const command = buildResumeCommand('claude', '/Users/x/.local/bin/claude', '/tmp/p', 'abc-123');
  expect(command).toContain('.claude/jobs/*/state.json(N.om)');
  expect(command).toContain('(sessionId|resumeSessionId)');
  expect(command).toContain('"$cli" --bg --resume "$sid"');
  expect(command).toContain('"$cli" attach "$job"');
  expect(command).toContain('背景接續失敗');
  expect(command).toContain('ai-office/resume-jobs');
  expect(command).toContain('print -r -- "$sid $job" >> "$map"');
  expect(command).not.toMatch(/--resume abc-123/);
});

it('快取共用掃描中的 Promise，並在掃描完成三秒後更新', async () => {
  let clock = 0;
  let finish!: (sessions: Session[]) => void;
  const load = vi.fn()
    .mockImplementationOnce(() => new Promise<Session[]>((resolve) => { finish = resolve; }))
    .mockResolvedValueOnce([session('updated')]);
  const get = createSessionCache(load, () => clock);
  const pending = get();
  expect(get()).toBe(pending);
  clock = 500;
  finish([session('initial')]);
  await pending;
  clock = 3499;
  expect((await get())[0].sessionId).toBe('initial');
  expect(load).toHaveBeenCalledOnce();
  clock = 3500;
  expect((await get())[0].sessionId).toBe('updated');
  expect(load).toHaveBeenCalledTimes(2);
});

it('以有效 Codex 狀態檔優先，讓 rollout 補 cwd 並保留索引備援', async () => {
  const codexDir = join(statusDir, 'codex');
  const rollouts = join(dir, '.codex', 'sessions');
  await mkdir(codexDir);
  await mkdir(rollouts);
  roster.員工[1].偵測!.活動紀錄!.push(join(rollouts, '**', '*.jsonl'));
  const updated_at = new Date(now - 1000).toISOString();
  await writeFile(codexIndex, lines(
    { id: 'overlap', updated_at, thread_name: '索引名稱' },
    { id: 'index-only', updated_at, thread_name: '索引備援' },
  ));
  await writeFile(join(rollouts, 'rollout-2026-11-29T08-00-00-overlap.jsonl'),
    lines({ type: 'session_meta', payload: { id: 'overlap', cwd: projectDir } }));
  await Promise.all([
    writeFile(join(codexDir, 'overlap.json'), status({ session: 'overlap' })),
    writeFile(join(codexDir, 'hook-only.json'), status({ session: 'hook-only', 狀態: 'working', 名稱: '只有 hook' })),
    writeFile(join(codexDir, 'index-only.json'), status({
      session: 'index-only', 更新時間: new Date(now - 61_000).toISOString(),
    })),
    writeFile(join(codexDir, 'mismatch.json'), status({ session: 'other' })),
  ]);

  const sessions = await discoverSessions(roster, now, statusDir);
  expect(sessions).toHaveLength(3);
  expect(sessions.find(({ sessionId }) => sessionId === 'overlap')).toMatchObject({
    employeeId: 'codex', name: '狀態 名稱  token***', project: '設定 專案 secret***',
    state: 'idle', doing: '整理測試', cwd: projectDir, lastActivityMs: now - 10_000,
  });
  expect(sessions.find(({ sessionId }) => sessionId === 'hook-only')).toMatchObject({
    employeeId: 'codex', state: 'working',
  });
  expect(sessions.find(({ sessionId }) => sessionId === 'index-only')).toMatchObject({
    employeeId: 'codex', name: '索引備援', state: 'working',
  });
});

it.each(['claude', 'codex'])('%s 等待 23 小時 59 分仍留在書桌，24 小時 1 分後離開', async (kind) => {
  if (kind === 'codex') await mkdir(join(statusDir, kind));
  await writeFile(join(statusDir, kind, 'waiting.json'), status({
    session: 'waiting', 狀態: 'waiting', 等待原因: 'idle', 更新時間: new Date(now).toISOString(),
  }));
  const valid = await discoverSessions(roster, now + day - 60_000, statusDir);
  expect(assignSeats(valid, 6).desks).toEqual([expect.objectContaining({ sessionId: 'waiting', state: 'waiting' })]);
  expect(await discoverSessions(roster, now + day + 60_000, statusDir)).toEqual([]);
});

it('等待超過 60 秒仍保有座位，新對話活動才結束等待', async () => {
  const updated = now - 90_000;
  await writeFile(join(statusDir, 'claude', 'waiting.json'), status({
    狀態: 'waiting', 等待原因: 'question', 更新時間: new Date(updated).toISOString(),
  }));
  await transcript('waiting', now - 1000, lines(
    { type: 'assistant', cwd: projectDir, timestamp: new Date(updated - 1).toISOString() },
    { type: 'custom-title', customTitle: '較晚存檔的標題' },
  ));
  const waiting = (await discoverSessions(roster, now, statusDir))[0];
  expect(waiting).toMatchObject({
    state: 'waiting', waitingReason: 'question', doing: '等你回覆', lastActivityMs: updated, cwd: projectDir,
  });
  expect(assignSeats([waiting], 6).desks).toEqual([waiting]);

  await transcript('waiting', now - 1000, lines({
    type: 'assistant', cwd: projectDir, timestamp: new Date(updated + 5000).toISOString(),
  }));
  expect((await discoverSessions(roster, now, statusDir))[0]).toMatchObject({
    state: 'waiting', lastActivityMs: updated,
  });

  await transcript('waiting', now - 1000, lines({
    type: 'user', cwd: projectDir, timestamp: new Date(updated + 5001).toISOString(),
  }));
  const resumed = (await discoverSessions(roster, now, statusDir))[0];
  expect(resumed).toMatchObject({ state: 'idle', lastActivityMs: updated + 5001 });
  expect(resumed).not.toHaveProperty('waitingReason');
  expect(resumed).not.toHaveProperty('doing');
});

it('Codex 核准等待有效，且較晚的索引活動可結束等待', async () => {
  const updated = now - 50_000;
  const codexStatus = join(statusDir, 'codex');
  await mkdir(codexStatus);
  await writeFile(join(codexStatus, 'pending.json'), status({
    session: 'pending', 狀態: 'waiting', 等待原因: 'permission', 更新時間: new Date(updated).toISOString(),
  }));
  const index = (activity: number) => lines({ id: 'pending', updated_at: new Date(activity).toISOString() });
  await writeFile(codexIndex, index(updated + 5000));
  expect((await discoverSessions(roster, now, statusDir))[0]).toMatchObject({
    state: 'waiting', waitingReason: 'permission', doing: '等你允許', lastActivityMs: updated,
  });
  await writeFile(codexIndex, index(updated + 5001));
  const resumed = (await discoverSessions(roster, now, statusDir))[0];
  expect(resumed).toMatchObject({ state: 'working', lastActivityMs: updated + 5001 });
  expect(resumed).not.toHaveProperty('waitingReason');
});

it('超過六張桌時等待優先，各組依活動排序，未分到桌的活躍 session 留在清單', () => {
  const workers = Array.from({ length: 7 }, (_, index) => session('worker-' + index, 'working', 10 + index));
  const sessions = [...workers, session('older-wait', 'waiting', 1), session('newer-wait', 'waiting', 2),
    session('idle', 'idle', 100)];
  expect(assignSeats(sessions, 6)).toEqual({
    desks: [sessions[8], sessions[7], workers[6], workers[5], workers[4], workers[3]],
    meeting: { claude: { shown: [sessions[9]], overflow: 0 } }, lobby: [], lobbyOverflow: 0,
  });
});

it('同一個對話續跑後會有多個 session ID：同員工、同專案、同名稱只保留最適合的一個', () => {
  const base = session('a');
  const old = { ...base, sessionId: 'old', name: '示範對話', project: 'demo-web', state: 'idle' as const, lastActivityMs: 100 };
  const current = { ...old, sessionId: 'current', lastActivityMs: 200 };
  const waiting = { ...old, sessionId: 'waiting', lastActivityMs: 50, state: 'waiting' as const };
  const otherProject = { ...old, sessionId: 'other', project: 'demo-notes' };
  const otherEmployee = { ...old, sessionId: 'codex-1', employeeId: 'codex' };
  const unnamed1 = { ...old, sessionId: 'u1', name: '未命名 u1' };
  const unnamed2 = { ...old, sessionId: 'u2', name: '未命名 u2' };
  expect(dedupeSameConversation([old, current]).map((s) => s.sessionId)).toEqual(['current']);
  expect(dedupeSameConversation([old, current, waiting]).map((s) => s.sessionId)).toEqual(['waiting']);
  expect(dedupeSameConversation([old, otherProject, otherEmployee]).map((s) => s.sessionId).sort())
    .toEqual(['codex-1', 'old', 'other']);
  expect(dedupeSameConversation([unnamed1, unnamed2]).length).toBe(2);
});

it('子代理（Task 工具）的紀錄不算 session：agent-*.jsonl 與 subagents/ 底下的檔案都略過', () => {
  expect(isSubagentTranscript('/p/-Users-x/agent-a5f3.jsonl')).toBe(true);
  expect(isSubagentTranscript('/p/-Users-x/436f26f5-9099/subagents/agent-ae12.jsonl')).toBe(true);
  expect(isSubagentTranscript('/p/-Users-x/436f26f5-9099/subagents/anything.jsonl')).toBe(true);
  expect(isSubagentTranscript('/p/-Users-x/436f26f5-9099-4d1c.jsonl')).toBe(false);
  expect(isSubagentTranscript('/p/-Users-x/my-agent-notes.jsonl')).toBe(false);
});

it('探索結果不含子代理紀錄', async () => {
  await mkdir(join(dir, '.claude', 'projects', 'p', 'real', 'subagents'), { recursive: true });
  const logs = join(dir, '.claude', 'projects', 'p');
  roster.員工[0].偵測!.活動紀錄 = [join(logs, '**', '*.jsonl')];
  await writeFile(join(logs, 'real.jsonl'), lines({ type: 'custom-title', customTitle: '真的 session' }));
  await writeFile(join(logs, 'agent-abc123.jsonl'), lines({ type: 'user' }));
  await writeFile(join(logs, 'real', 'subagents', 'agent-def456.jsonl'), lines({ type: 'user' }));
  const names = (await discoverSessions(roster, now, statusDir)).map((s) => s.sessionId);
  expect(names).toContain('real');
  expect(names.filter((id) => id.startsWith('agent-'))).toEqual([]);
});

it('使用者取過名稱的舊 session 保留 14 天，沒名稱的只保留 1 天', async () => {
  const logs = join(dir, '.claude', 'projects', 'p');
  await mkdir(logs, { recursive: true });
  roster.員工[0].偵測!.活動紀錄 = [join(logs, '*.jsonl')];
  const DAY = 24 * 60 * 60 * 1000;
  const old = (file: string, ageDays: number, ...rows: object[]) =>
    writeFile(join(logs, file), lines(...rows)).then(() => utimes(join(logs, file), (now - ageDays * DAY) / 1000, (now - ageDays * DAY) / 1000));
  await old('named-old.jsonl', 8, { type: 'custom-title', customTitle: 'personal website' });
  await old('unnamed-old.jsonl', 8, { type: 'user' });
  await old('named-ancient.jsonl', 15, { type: 'custom-title', customTitle: '太舊了' });
  await old('unnamed-fresh.jsonl', 0.5, { type: 'user' });
  const ids = (await discoverSessions(roster, now, statusDir)).map((s) => s.sessionId).sort();
  expect(ids).toEqual(['named-old', 'unnamed-fresh']);
});

it('完成大廳獨立於滿座書桌，依完成時間取八位並計算其餘人數', () => {
  const workers = Array.from({ length: 6 }, (_, i) => session('work-' + i, 'working', i + 10));
  const completed = Array.from({ length: 10 }, (_, i) => session('done-' + i, 'done', i));
  const waiting = session('needs-input', 'waiting', 0);
  const quota = session('quota', 'overloaded', 1);
  const idle = session('idle', 'idle', 100);
  expect(assignSeats([...workers, ...completed, idle, quota, waiting], 6)).toEqual({
    desks: [waiting, quota, ...workers.slice(2).reverse()],
    lobby: completed.slice(2).reverse(),
    lobbyOverflow: 2,
    meeting: { claude: { shown: [idle], overflow: 0 } },
  });
});

it.each(['done', 'overloaded'] as const)('%s 回報保留 24 小時，以事件時間而非逐字稿修改時間排序', async (state) => {
  const updated = now - day;
  const file = join(statusDir, 'claude', 'outcome.json');
  await writeFile(file, status({ 狀態: state, 更新時間: new Date(updated).toISOString() }));
  await transcript('outcome', now - 1000, lines({ type: 'custom-title', customTitle: '示範對話' }));
  expect(await discoverSessions(roster, now, statusDir)).toEqual([
    expect.objectContaining({ state, lastActivityMs: updated }),
  ]);
  expect((await discoverSessions(roster, now + 1, statusDir))[0].state).not.toBe(state);
});

it('Codex Stop 未執行仍可從匹配的 rollout 辨識限額，SessionEnd 移除狀態後不復活', async () => {
  const id = 'quota-thread';
  const rollout = join(dir, '.codex', 'rollout-2026-11-29T05-00-00-quota-thread.jsonl');
  roster.員工[1].偵測!.活動紀錄.push(rollout);
  const file = join(statusDir, 'codex', id + '.json');
  await mkdir(join(statusDir, 'codex'));
  const started = now - 3 * 60 * 60_000;
  const finished = started + 10_000;
  const timestamp = (time: number) => new Date(time).toISOString();
  await writeFile(file, status({ session: id, 狀態: 'working', 更新時間: timestamp(started) }));
  await writeFile(rollout, lines(
    { type: 'session_meta', payload: { id, cwd: projectDir } },
    { timestamp: timestamp(finished), type: 'event_msg',
      payload: { type: 'task_complete', error: { codex_error_info: 'usage_limit_exceeded' } } },
  ));
  expect(await discoverSessions(roster, now, statusDir)).toEqual([
    expect.objectContaining({ state: 'overloaded', lastActivityMs: finished, cwd: projectDir }),
  ]);
  await writeFile(file, status({ session: id, 狀態: 'working', 更新時間: timestamp(now - 500) }));
  expect((await discoverSessions(roster, now, statusDir))[0].state).toBe('working');
  await rm(file);
  expect(await discoverSessions(roster, now, statusDir)).toEqual([]);
});

it('對話的明確完成事件不會被較舊的工作複本蓋過，重排輸入也相同', () => {
  const base = { ...session('working-copy', 'working', 30), name: '示範對話' };
  const done = { ...base, sessionId: 'finished', state: 'done' as const, lastActivityMs: 35 };
  const idle = { ...base, sessionId: 'handled', state: 'idle' as const, lastActivityMs: 40 };
  expect(dedupeSameConversation([base, done])).toEqual([done]);
  expect(dedupeSameConversation([base, idle, done])).toEqual([idle]);
  expect(dedupeSameConversation([idle, done, base])).toEqual([idle]);
});

it('Codex 具名索引保留到第 14 天，未命名維持 24 小時', async () => {
  await writeFile(codexIndex, lines(
    { id: 'named', thread_name: '保留的任務', updated_at: new Date(now - 14 * day).toISOString() },
    { id: 'expired', thread_name: '更舊的任務', updated_at: new Date(now - 14 * day - 1).toISOString() },
    { id: 'unnamed', updated_at: new Date(now - day - 1).toISOString() },
  ));
  expect((await discoverSessions(roster, now, statusDir)).map(({ sessionId }) => sessionId)).toEqual(['named']);
});

it('Terminal 未開啟時沿用預設視窗，避免冷啟動出現兩個視窗', () => {
  const script = buildOsascript('echo hi');
  expect(script).toContain('application "Terminal" is running');
  expect(script).toMatch(/do script \("echo hi"\) in window 1/);
  expect(script).toMatch(/\n    do script \("echo hi"\)\n/);
});

it('同一個 session 在 8 秒內共用開啟結果，失敗後可重試', async () => {
  let now = 1000;
  const once = createResumeDeduper(() => now);
  const launch = vi.fn(async () => '已在終端機開啟（已改用家目錄）' as const);
  const first = once('claude/s1', launch);
  const second = once('claude/s1', launch);
  expect(first).toBe(second);
  await expect(second).resolves.toBe('已在終端機開啟（已改用家目錄）');
  await once('claude/s1', launch);
  expect(launch).toHaveBeenCalledTimes(1);
  await once('claude/s2', launch);
  await once('codex/s1', launch);
  expect(launch).toHaveBeenCalledTimes(3);
  now += 8000;
  launch.mockRejectedValueOnce(new Error('無法啟動'));
  await expect(once('claude/s1', launch)).rejects.toThrow('無法啟動');
  await expect(once('claude/s1', launch)).resolves.toBe('已在終端機開啟（已改用家目錄）');
  expect(launch).toHaveBeenCalledTimes(5);
});

it('typedPrompt 只取使用者實際輸入的文字，略過工具結果、指令包裝、系統提醒，並遮蔽秘密與截短', () => {
  const user = (content: unknown, extra: object = {}) => ({ type: 'user', message: { role: 'user', content }, ...extra });
  expect(typedPrompt(user('幫我修登入頁\n的 bug'))).toBe('幫我修登入頁 的 bug');
  expect(typedPrompt(user([{ type: 'text', text: '第二段文字' }]))).toBe('第二段文字');
  expect(typedPrompt(user([{ type: 'tool_result', content: '檔案內容' }]))).toBeUndefined();
  expect(typedPrompt(user('<command-name>/clear</command-name>'))).toBeUndefined();
  expect(typedPrompt(user('<system-reminder>x</system-reminder>'))).toBeUndefined();
  expect(typedPrompt(user('Caveat: injected'))).toBeUndefined();
  expect(typedPrompt(user('hi', { isMeta: true }))).toBeUndefined();
  expect(typedPrompt(user('hi', { isSidechain: true }))).toBeUndefined();
  expect(typedPrompt({ type: 'assistant', message: { content: 'x' } })).toBeUndefined();
  expect(typedPrompt(user('我的 token=abc123 請用'))).not.toContain('abc123');
  expect(Array.from(typedPrompt(user('長'.repeat(200)))!).length).toBeLessThanOrEqual(40);
});

it('Claude session 帶出最後一句使用者指令，且不採用工具結果', async () => {
  await transcript('prompted', now - 1_000, lines(
    { type: 'user', cwd: projectDir, message: { content: '第一個任務' } },
    { type: 'assistant', message: { content: [{ type: 'text', text: '好的' }] } },
    { type: 'user', message: { content: '接著修登入頁' } },
    { type: 'user', message: { content: [{ type: 'tool_result', content: '密碼是 secret' }] } },
  ));
  const sessions = await discoverSessions(roster, now, statusDir);
  expect(sessions.find(({ sessionId }) => sessionId === 'prompted')?.lastPrompt).toBe('接著修登入頁');
});

it('contextSize 取助理回合讀到的上下文（輸入＋快取讀取＋快取建立），略過子代理與沒有用量的列', () => {
  const turn = (usage: unknown, extra: object = {}) => ({ type: 'assistant', message: { usage }, ...extra });
  expect(contextSize(turn({ input_tokens: 10, cache_read_input_tokens: 300_000, cache_creation_input_tokens: 5, output_tokens: 999 }))).toBe(300_015);
  expect(contextSize(turn({ output_tokens: 5 }))).toBeUndefined();
  expect(contextSize(turn({ input_tokens: -1, cache_read_input_tokens: 'x' }))).toBeUndefined();
  expect(contextSize(turn({ input_tokens: 5 }, { isSidechain: true }))).toBeUndefined();
  expect(contextSize({ type: 'user', message: { usage: { input_tokens: 5 } } })).toBeUndefined();
  expect(contextSize({ type: 'assistant' })).toBeUndefined();
});

it('Claude session 帶出最後一回合的上下文大小', async () => {
  await transcript('sized', now - 1_000, lines(
    { type: 'user', cwd: projectDir, message: { content: '開始' } },
    { type: 'assistant', message: { usage: { input_tokens: 5, cache_read_input_tokens: 1000 } } },
    { type: 'assistant', message: { usage: { input_tokens: 7, cache_read_input_tokens: 2000, cache_creation_input_tokens: 3 } } },
    { type: 'assistant', isSidechain: true, message: { usage: { input_tokens: 99_999 } } },
  ));
  const sessions = await discoverSessions(roster, now, statusDir);
  expect(sessions.find(({ sessionId }) => sessionId === 'sized')?.contextTokens).toBe(2010);
});

it('Codex 接續放進 detached screen：已有同一個 session 的 screen 就直接 attach，不重複啟動', () => {
  const command = buildResumeCommand('codex', '/Users/x/.local/bin/codex', '/tmp/p', 'abc-123');
  expect(command).toContain('name="ai-office-codex-$(print -r -- "$3" | cut -c1-8)"');
  expect(command).toContain('"$4" -ls');
  expect(command).toContain('-dmS');
  expect(command).toContain('"$4" -x "$name"');
  expect(command).toContain("'/usr/bin/screen'");
});
