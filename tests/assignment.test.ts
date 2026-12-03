import { execFileSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createActivityLog } from '../src/main/activity';
import { assignmentText, buildConversationCommand, conversationTitle, createConversationAssignment, resolveProjectsRoot, resumeWithTodo } from '../src/main/assignment';

let home: string;
beforeEach(async () => { home = await mkdtemp(join(tmpdir(), 'office-assignment-')); });
afterEach(async () => { await rm(home, { recursive: true, force: true }); });

it('專案根目錄可由環境變數指定，未指定時使用既有路徑', async () => {
  const root = await folder('configured');
  await folder('configured/one-project');
  expect(resolveProjectsRoot({ HOME: '/home/office' })).toBe('/home/office/ai-office/projects');
  const projectRoots = [resolveProjectsRoot({ AI_OFFICE_PROJECTS_ROOT: root })];
  const projects = await createConversationAssignment({ home, projectRoots }).listProjects([]);
  expect(projects.map(({ label }) => label)).toEqual(['one-project', '家目錄']);
});

it('交辦已發布的專案變成群組可寫時，不會啟動 CLI', async () => {
  const cwd = await folder('project');
  const execute = vi.fn();
  const assignment = createConversationAssignment({ home, smoke: false, execute });
  const [project] = await assignment.listProjects([{ cwd, lastActivityMs: 1 }]);
  await chmod(cwd, 0o775);
  await expect(assignment.startNewConversation('codex', project.projectId, '待辦'))
    .rejects.toThrow('無法使用選擇的專案資料夾');
  expect(execute).not.toHaveBeenCalled();
});

async function fakeScreen(directory: string): Promise<string> {
  // Stand-in for /usr/bin/screen: "-dmS name cmd…" runs cmd in the foreground, "-ls" lists nothing, "-x" attaches nothing.
  const file = join(directory, 'fake-screen');
  await writeFile(file, '#!/bin/sh\ncase "$1" in\n  -dmS) shift 2; exec "$@" ;;\n  -ls) exit 1 ;;\n  -x) exit 0 ;;\nesac\n', { mode: 0o700 });
  return file;
}

async function folder(name: string) {
  const cwd = join(home, name);
  await mkdir(cwd, { recursive: true });
  return cwd;
}

it('以實際 cwd 去重，按最近活動排序，同名標註上一層並最多發布 12 個專案和家目錄', async () => {
  const a = await folder('client/work');
  const b = await folder('internal/work');
  const alias = join(home, 'alias');
  await symlink(a, alias);
  const unsafe = await folder('unsafe');
  await chmod(unsafe, 0o777);
  const others = await Promise.all(Array.from({ length: 12 }, (_, i) => folder(`other-${i}`)));
  const input = [a, ...others, b, alias, unsafe, home]
    .map((cwd, i) => ({ cwd, lastActivityMs: i }));
  const options = await createConversationAssignment({ home }).listProjects(input);

  expect(options.map(({ label }) => label)).toEqual([
    'work（client）', 'work（internal）', ...others.slice(2).reverse().map((_, i) => `other-${11 - i}`), '家目錄',
  ]);
  expect(options.every((option) => Object.keys(option).sort().join() === 'label,projectId')).toBe(true);
  expect(options.every(({ projectId }) => /^[a-f0-9-]{36}$/.test(projectId))).toBe(true);
  expect(new Set(options.map(({ projectId }) => projectId)).size).toBe(13);
  expect(JSON.stringify(options)).not.toContain(home);
});

it('拒絕絕對路徑、被取代或過期的 projectId，也拒絕發布後換成符號連結的工作目錄', async () => {
  let now = 0;
  const assignment = createConversationAssignment({ home, clock: () => now, smoke: true });
  const cwd = await folder('project');
  const sessions = [{ cwd, lastActivityMs: 0 }];
  const [first] = await assignment.listProjects(sessions);
  const [second, atHome] = await assignment.listProjects(sessions);
  const start = (id: string) => assignment.startNewConversation('claude', id, '待辦');
  await expect(start(cwd)).rejects.toThrow('選擇專案');
  await expect(start(first.projectId)).rejects.toThrow('選擇專案');
  await expect(start(atHome.projectId)).resolves.toBe('已略過');
  await expect(start(second.projectId)).resolves.toBe('已略過');
  await rename(cwd, cwd + '-renamed');
  await symlink(cwd + '-renamed', cwd);
  await expect(start(second.projectId)).rejects.toThrow('無法使用');
  now += 10 * 60_000;
  await expect(start(atHome.projectId)).rejects.toThrow('選擇專案');
  await expect(assignment.startNewConversation('other', atHome.projectId, '待辦')).rejects.toThrow('Claude 或 Codex');
});

const nasty = "-n 測 試 ' \" `printf expanded` $(printf expanded) \\ ; | & * ! < >";

it('Codex 新對話放進 detached screen，提示只當一個原樣 argv，關閉終端機視窗不會中止它', async () => {
  const cwd = await folder("space ' double\" $(printf cwd) `printf cwd`");
  const cli = join(cwd, 'codex');
  await writeFile(cli, '#!/bin/sh\nprintf "%s\\0" "$PWD" "$@"\n', { mode: 0o700 });
  const screen = await fakeScreen(home);
  const command = buildConversationCommand('codex', cli, cwd, nasty, screen);
  expect(command).toContain('-dmS');
  expect(command).toContain('"$4" -x "$name"');
  const output = execFileSync('/bin/sh', ['-c', command], { encoding: 'utf8' });
  expect(output.split('\0').slice(0, 3)).toEqual([cwd, '--', nasty]);
  expect(() => buildConversationCommand('codex', cli, cwd, 'a\nb', screen)).toThrow('單行');
});

it('Claude 新對話以 claude --bg 啟動背景工作再 attach，提示只當一個原樣 argv', async () => {
  const cwd = await folder("space ' double\" $(printf cwd) `printf cwd`");
  const log = join(home, 'claude-calls');
  const cli = join(cwd, 'claude');
  await writeFile(cli, `#!/bin/sh
printf "%s\\0" "$PWD" "$@" >> ${JSON.stringify(log)}
printf "\\n" >> ${JSON.stringify(log)}
if [ "$1" = "--bg" ]; then printf 'backgrounded · 0123abcd\\n  claude attach 0123abcd    open in this terminal\\n'; fi
`, { mode: 0o700 });
  const command = buildConversationCommand('claude', cli, cwd, nasty);
  expect(command).toContain('--bg');
  expect(command).toContain('exec "$2" attach "$job"');
  execFileSync('/bin/sh', ['-c', command], { encoding: 'utf8' });
  const calls = (await readFile(log, 'utf8')).split('\n').filter(Boolean).map((line) => line.split('\0'));
  expect(calls).toEqual([
    [cwd, '--bg', '--name', conversationTitle(nasty), '--', nasty, ''], [cwd, 'attach', '0123abcd', ''],
  ]);
  expect(() => buildConversationCommand('claude', cli, cwd, 'a\nb')).toThrow('單行');
});

it('Claude 背景啟動失敗時顯示說明並以非零結束，不會 attach', async () => {
  const cwd = await folder('fail');
  const log = join(home, 'fail-calls');
  const cli = join(cwd, 'claude');
  await writeFile(cli, `#!/bin/sh\nprintf "%s\\n" "$1" >> ${JSON.stringify(log)}\necho "Workspace not trusted"\nexit 1\n`, { mode: 0o700 });
  let output = '';
  try {
    execFileSync('/bin/sh', ['-c', buildConversationCommand('claude', cli, cwd, '待辦')], { encoding: 'utf8', input: '' });
  } catch (error) {
    output = (error as { stdout: string }).stdout;
  }
  expect(output).toContain('背景啟動失敗');
  expect((await readFile(log, 'utf8')).trim()).toBe('--bg');
});

it('相同待辦與專案同時及八秒內只開一次，失敗可重試，活動只收到資料夾名', async () => {
  let now = 0;
  const execute = vi.fn(async (_script: string) => {});
  const activity = createActivityLog(() => now);
  const resolveExecutable = vi.fn(async () => '/trusted/claude');
  const assignment = createConversationAssignment({ home, clock: () => now, execute, resolveExecutable,
    record: activity.recordAssignment });
  const cwd = await folder('project');
  const [project] = await assignment.listProjects([{ cwd, lastActivityMs: 0 }]);
  const start = (text: string) => assignment.startNewConversation('claude', project.projectId, text);
  await expect(Promise.all([start('private task'), start('private task')]))
    .resolves.toEqual(['已在終端機開啟', '已在終端機開啟']);
  now = 7999;
  await start('private task');
  expect(execute).toHaveBeenCalledTimes(1);
  expect(activity.getActivity()).toEqual([{ 時間: 0, 座位: 0, 員工: '白板', 摘要: '交辦 · project' }]);
  now = 8000;
  await start('private task');
  expect(execute).toHaveBeenCalledTimes(2);
  execute.mockRejectedValueOnce(new Error(cwd));
  await expect(start('retry')).rejects.toThrow(/^無法在終端機開新對話$/);
  await expect(start('retry')).resolves.toBe('已在終端機開啟');
  resolveExecutable.mockRejectedValueOnce(new Error(cwd));
  await expect(start('missing')).rejects.toThrow(/^找不到 AI 執行檔$/);
});

it('smoke 驗證輸入後略過啟動、剪貼簿及交辦紀錄', async () => {
  const execute = vi.fn();
  const resolveExecutable = vi.fn();
  const record = vi.fn();
  const copy = vi.fn();
  const assignment = createConversationAssignment({ home, smoke: true, execute, resolveExecutable, record });
  const [project] = await assignment.listProjects([]);
  await expect(assignment.startNewConversation('codex', project.projectId, '測試')).resolves.toBe('已略過');
  await expect(resumeWithTodo('測試', async () => '已略過', copy, true)).resolves.toBe('已略過');
  expect(execute).not.toHaveBeenCalled();
  expect(resolveExecutable).not.toHaveBeenCalled();
  expect(record).not.toHaveBeenCalled();
  expect(copy).not.toHaveBeenCalled();
});

it('剪貼簿只接收合格的原文，且在接續成功後才寫入', async () => {
  const copy = vi.fn();
  const resume = vi.fn(async () => '已在終端機開啟' as const);
  for (const text of [undefined, 42, ' ', 'a\n b', 'a\r b', 'a\u2028b', 'a\u2029b', 'a\u0085b',
    'a\t b', 'a\0b', 'a\x1bb', '字'.repeat(501)]) {
    await expect(resumeWithTodo(text, resume, copy, false)).rejects.toThrow('單行');
  }
  expect(resume).not.toHaveBeenCalled();
  expect(copy).not.toHaveBeenCalled();
  resume.mockRejectedValueOnce(new Error('無法接續'));
  await expect(resumeWithTodo('待辦', resume, copy, false)).rejects.toThrow('無法接續');
  expect(copy).not.toHaveBeenCalled();

  const text = ' 😀'.repeat(250);
  await expect(resumeWithTodo(text, resume, copy, false)).resolves.toBe('已在終端機開啟');
  expect(copy).toHaveBeenCalledWith(text);
  expect(assignmentText('abc\t\u0000\x1bdef', true)).toBe('abcdef');
});

it('解析 CLI 期間置換 cwd 時拒絕開啟終端機', async () => {
  const cwd = await folder('project');
  const other = await folder('other');
  const execute = vi.fn();
  const assignment = createConversationAssignment({
    home, execute,
    async resolveExecutable() {
      await rename(cwd, cwd + '-old');
      await symlink(other, cwd);
      return '/trusted/claude';
    },
  });
  const [project] = await assignment.listProjects([{ cwd, lastActivityMs: 0 }]);
  await expect(assignment.startNewConversation('claude', project.projectId, '待辦')).rejects.toThrow('無法使用');
  expect(execute).not.toHaveBeenCalled();
});

it('專案根目錄下的子資料夾也會列出（跳過隱藏、檔案、他人可寫與符號連結），工作階段的專案排在前面', async () => {
  const root = await folder('projects');
  await folder('projects/zeta');
  await folder('projects/alpha');
  await folder('projects/.hidden');
  await folder('projects/_backups');
  await writeFile(join(root, 'file.txt'), 'x');
  const open = await folder('projects/open');
  await chmod(open, 0o777);
  await symlink('/usr', join(root, 'linked'));
  const used = await folder('used');
  const options = await createConversationAssignment({ home, projectRoots: [root] })
    .listProjects([{ cwd: used, lastActivityMs: 1 }]);
  expect(options.map(({ label }) => label)).toEqual(['used', 'alpha', 'zeta', '家目錄']);
  expect(JSON.stringify(options)).not.toContain(home);
});

it('使用者用系統對話框挑選的資料夾：通過信任檢查才登記，同一資料夾重複挑選沿用同一個 ID，可用來開新對話', async () => {
  const assignment = createConversationAssignment({ home, smoke: true });
  const picked = await folder('my/existing-project');
  const option = await assignment.addProject(picked);
  expect(option.label).toBe('existing-project');
  expect(JSON.stringify(option)).not.toContain(home);
  expect(await assignment.addProject(picked)).toEqual(option);
  await expect(assignment.startNewConversation('claude', option.projectId, '待辦')).resolves.toBe('已略過');
  const same = await folder('other/existing-project');
  expect((await assignment.addProject(same)).label).toBe('existing-project（2）');

  const unsafe = await folder('unsafe');
  await chmod(unsafe, 0o777);
  await expect(assignment.addProject(unsafe)).rejects.toThrow('只能選擇');
  await expect(assignment.addProject('/etc')).rejects.toThrow('只能選擇');
  await expect(assignment.addProject('relative/path')).rejects.toThrow('無法使用');
  await expect(assignment.addProject(1)).rejects.toThrow('無法使用');
  await expect(assignment.addProject(join(home, 'no-such-folder'))).rejects.toThrow('只能選擇');
});

it('交辦的對話有可辨識的名稱：Claude 用待辦文字當 --name，Codex 的 screen 名稱含資料夾名', async () => {
  expect(conversationTitle('整理登入頁的版面')).toBe('交辦：整理登入頁的版面');
  expect(Array.from(conversationTitle('長'.repeat(100))).length).toBe(3 + 24);
  expect(conversationTitle('-x 怪')).toMatch(/^交辦：/);
  expect(conversationTitle('我的 token=abc123 請用')).not.toContain('abc123');
  const cwd = await folder('我的 project_1');
  const claude = buildConversationCommand('claude', join(cwd, 'claude'), cwd, '做某件事');
  expect(claude).toContain("'交辦：做某件事'");
  expect(claude).toContain('--bg --name "$5"');
  const codex = buildConversationCommand('codex', join(cwd, 'codex'), cwd, '做某件事');
  expect(codex).toContain('name="ai-office-$5-$(date +%H%M%S)-$$"');
  expect(codex).toContain("'project_1'");
});

it('待辦文字留空時只在資料夾裡互動式開啟 AI，不記錄交辦', async () => {
  const execute = vi.fn(async () => {});
  const record = vi.fn();
  const assignment = createConversationAssignment({
    home, execute, record, smoke: false, resolveExecutable: async () => '/opt/homebrew/bin/claude',
  });
  const [project] = await assignment.listProjects([]);
  await expect(assignment.startNewConversation('claude', project.projectId, '')).resolves.toBe('已在終端機開啟');
  expect(execute).toHaveBeenCalledOnce();
  expect(String((execute.mock.calls[0] as unknown[])[0])).toContain('exec \\"$2\\"');
  expect(String((execute.mock.calls[0] as unknown[])[0])).not.toContain('--bg');
  expect(record).not.toHaveBeenCalled();
});

it('同資料夾同時開 Claude 與 Codex 不會共用去重結果', async () => {
  const execute = vi.fn(async () => {});
  const assignment = createConversationAssignment({
    home, execute, smoke: false, resolveExecutable: async (kind) => `/opt/homebrew/bin/${kind}`,
  });
  const [project] = await assignment.listProjects([]);
  await Promise.all([
    assignment.startNewConversation('claude', project.projectId, ''),
    assignment.startNewConversation('codex', project.projectId, ''),
  ]);
  expect(execute).toHaveBeenCalledTimes(2);
});
