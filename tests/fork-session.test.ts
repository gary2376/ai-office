import { execFileSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  buildForkArgv, buildForkCommand, buildOsascript, createResumeDeduper, createSessionAuthorization, forkSession,
} from '../src/main/sessions';
import type { ForkResult, RosterFile, Session } from '../src/shared/types';

let home: string;
let cwd: string;
let roster: RosterFile;

beforeEach(async () => {
  home = await realpath(await mkdtemp(join(tmpdir(), 'office-fork-')));
  cwd = join(home, '範例專案');
  await mkdir(cwd);
  roster = {
    共用: { 書架: home, 白板: join(home, '白板.md') },
    活動門檻秒數: 5,
    員工: [{ 座位: 1, id: 'claude' }, { 座位: 2, id: 'codex' }],
  };
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(home, { recursive: true, force: true });
});

const sid = '01abcdef-2345-6789-abcd-ef1234567890';

function session(employeeId = 'claude', directory = cwd): Session {
  return { employeeId, sessionId: sid, name: '測試對話', project: '範例專案', state: 'idle', lastActivityMs: 0, cwd: directory };
}

async function fakeCli(kind: string, cliPath = join(home, '.local/bin', kind)): Promise<string> {
  await mkdir(join(cliPath, '..'), { recursive: true });
  await writeFile(cliPath, '#!/bin/sh\nprintf "%s\\0" "$PWD" "$@"\n', { mode: 0o755 });
  return cliPath;
}

it.each([
  ['claude', ['--resume', sid, '--fork-session']],
  ['codex', ['fork', sid]],
] as const)('保留 %s 的完整分支 argv 與含 shell 字元的 cwd', async (kind, args) => {
  const directory = join(home, "space ' \" $(printf fake) `printf fake` \\");
  await mkdir(directory);
  const cli = await fakeCli('fixture', join(home, "cli's bin", 'fixture'));
  expect(buildForkArgv(kind, cli, sid)).toEqual([cli, ...args]);

  // Execute only the local fixture. The fixture prints the directory and each argv boundary.
  const command = buildForkCommand(kind, cli, directory, sid);
  expect(execFileSync('/bin/sh', ['-c', command], { encoding: 'utf8' }).split('\0'))
    .toEqual([directory, ...args, '']);
});

it.each(['--help', '../outside', 'a\n', '$(printf fake)'])('兩個提供者都拒絕非安全的 session ID %j', (id) => {
  for (const kind of ['claude', 'codex'] as const) {
    expect(() => buildForkArgv(kind, '/test/bin/fixture', id)).toThrow('Session ID 格式不符');
  }
});

it.each(['relative', '/test/poison\0', '/test/multi\nline'])('拒絕無效的啟動路徑 %j', (path) => {
  expect(() => buildForkArgv('claude', path, sid)).toThrow('執行檔路徑格式不符');
  expect(() => buildForkCommand('codex', '/test/bin/fixture', path, sid)).toThrow('工作目錄格式不符');
});

it.each(['claude', 'codex'] as const)('分支 %s 只交付 AppleScript，成功後記資料夾名稱', async (kind) => {
  const cli = await fakeCli(kind);
  const execute = vi.fn(async (_script: string) => {});
  const record = vi.fn();
  const item = session(kind);
  await expect(forkSession(roster, [item], kind, sid, { home, execute, record }))
    .resolves.toBe('已在終端機開啟分支');
  expect(execute.mock.calls).toEqual([[buildOsascript(buildForkCommand(kind, cli, cwd, sid))]]);
  expect(record.mock.calls).toEqual([['範例專案']]);
  execute.mockRejectedValueOnce(new Error(cli + cwd));
  await expect(forkSession(roster, [item], kind, sid, { home, execute, record }))
    .rejects.toThrow(/^無法在終端機開啟分支$/);
  expect(record).toHaveBeenCalledTimes(1);
});

it('拒絕世界可寫目錄和指向根目錄外的連結', async () => {
  await fakeCli('claude');
  const outside = '/usr';
  const escaped = join(home, 'escaped');
  const execute = vi.fn(async (_script: string) => {});
  await symlink(outside, escaped);
  await chmod(cwd, 0o777);
  for (const invalid of [outside, escaped, cwd]) {
    await expect(forkSession(roster, [session('claude', invalid)], 'claude', sid, { home, execute }))
      .rejects.toThrow('無法使用分支的工作目錄');
  }
  expect(execute).not.toHaveBeenCalled();
});

it('未發布、配對不同或驗證後授權已撤銷時不啟動', async () => {
  const authorization = createSessionAuthorization();
  const item = session();
  const execute = vi.fn(async (_script: string) => {});
  await expect(forkSession(roster, authorization.publish([]), 'claude', sid, { home, execute }))
    .rejects.toThrow('找不到最近列出的 Session');
  authorization.publish([item]);
  await expect(forkSession(roster, authorization.get(), 'codex', sid, { home, execute }))
    .rejects.toThrow('找不到最近列出的 Session');
  await fakeCli('claude');
  const sessions = authorization.get();
  authorization.clear();
  await expect(forkSession(roster, sessions, 'claude', sid, {
    home, execute, authorize: () => { authorization.get(); },
  })).rejects.toThrow('請重新整理工作階段清單');
  expect(execute).not.toHaveBeenCalled();
});

it('smoke 檢查發布配對並略過 CLI、Terminal 與活動寫入', async () => {
  const execute = vi.fn(async (_script: string) => {});
  const record = vi.fn();
  const authorize = vi.fn();
  const options = { home: join(home, '不存在'), execute, record, authorize };
  const item = session();
  await expect(forkSession(roster, [], 'claude', sid, { ...options, smoke: true }))
    .rejects.toThrow('找不到最近列出的 Session');
  await expect(forkSession(roster, [item], 'claude', sid, { ...options, smoke: true }))
    .resolves.toBe('已略過');
  vi.stubEnv('AI_OFFICE_SMOKE', '1');
  await expect(forkSession(roster, [item], 'claude', sid, options)).resolves.toBe('已略過');
  expect(execute).not.toHaveBeenCalled();
  expect(record).not.toHaveBeenCalled();
  expect(authorize).not.toHaveBeenCalled();
});

it('同一分支在 8 秒內共用請求，時間到可再分支', async () => {
  await fakeCli('claude');
  const item = session();
  const execute = vi.fn(async (_script: string) => {});
  const record = vi.fn();
  let now = 1000;
  const once = createResumeDeduper<ForkResult>(() => now);
  const open = () => once(item.sessionId, () =>
    forkSession(roster, [item], 'claude', sid, { home, execute, record }));
  await expect(Promise.all([open(), open()]))
    .resolves.toEqual(['已在終端機開啟分支', '已在終端機開啟分支']);
  now += 7999;
  await open();
  expect(execute).toHaveBeenCalledTimes(1);
  expect(record).toHaveBeenCalledTimes(1);
  now++;
  await open();
  expect(execute).toHaveBeenCalledTimes(2);
  expect(record).toHaveBeenCalledTimes(2);
});
