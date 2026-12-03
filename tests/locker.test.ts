import {
  chmodSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { encodeClaudeProjectDirectory, listSessionLocker } from '../src/main/locker';
import { createOpenAuthorization } from '../src/main/open-policy';
import type { RosterFile, Session } from '../src/shared/types';

describe('依書桌工作階段列出鐵櫃', () => {
  let temporary: string;
  let home: string;
  let cwd: string;
  let memory: string;
  let roster: RosterFile;
  let claude: Session;
  let codex: Session;

  beforeEach(() => {
    temporary = realpathSync(mkdtempSync(join(tmpdir(), 'ai-office-locker-')));
    home = join(temporary, 'home');
    cwd = join(home, 'project.with.dots');
    memory = join(home, '.claude/projects', encodeClaudeProjectDirectory(cwd), 'memory');
    mkdirSync(cwd, { recursive: true });
    mkdirSync(memory, { recursive: true });
    writeFileSync(join(cwd, 'AGENTS.md'), 'fixture');
    writeFileSync(join(memory, 'MEMORY.md'), 'fixture');
    writeFileSync(join(memory, '.DS_Store'), 'junk');
    mkdirSync(join(memory, 'directory.md'));
    mkdirSync(join(home, 'personal'));
    writeFileSync(join(home, 'personal', 'claude.md'), 'fixture');
    roster = {
      共用: { 書架: home, 白板: join(home, 'board.md') },
      活動門檻秒數: 60,
      員工: [
        { 座位: 1, id: 'codex', 名稱: '編輯' },
        { 座位: 2, id: 'writer', 名稱: '寫手', 偵測: { 行程: ['claude'], 活動紀錄: [] }, 私人規則: ['~/personal/*.md'] },
        ...[3, 4, 5, 6].map((座位) => ({ 座位, id: null })),
      ],
    };
    claude = { employeeId: 'writer', sessionId: 'writer-1', name: '整修專案', project: 'project.with.dots',
      state: 'working', lastActivityMs: 2, cwd };
    codex = { ...claude, employeeId: 'codex', sessionId: 'codex-1', name: '校對', lastActivityMs: 1 };
  });

  afterEach(() => rmSync(temporary, { recursive: true, force: true }));

  it('依活動分配位置，從工作階段員工取得私人規則，省略不存在或非檔案的專案項目', async () => {
    const { locker, roots } = await listSessionLocker(1, roster, [codex, claude], home);
    expect(locker).toEqual({
      sessionName: '整修專案', employeeName: '寫手',
      entries: [
        { path: join(cwd, 'AGENTS.md'), label: '~/project.with.dots/AGENTS.md', exists: true, kind: 'file', group: 'project-rules' },
        { path: join(memory, 'MEMORY.md'), label: `~/${memory.slice(home.length + 1)}/MEMORY.md`, exists: true, kind: 'file', group: 'project-memory' },
        { path: join(home, 'personal', 'claude.md'), label: '~/personal/claude.md', exists: true, kind: 'file', group: 'personal-rules' },
      ],
    });
    expect(roots).toEqual([cwd, memory, join(home, 'personal')]);
    const second = await listSessionLocker(2, roster, [codex, claude], home);
    expect(second.locker.sessionName).toBe('校對');
    expect(second.locker.entries.map((entry) => entry.group)).toEqual(['project-rules']);
    expect(second.roots).toEqual([cwd]);
    const empty = await listSessionLocker(3, roster, [codex, claude], home);
    expect(empty.locker).toEqual({ entries: [], note: '這個座位目前沒有 session' });
    expect(empty.roots).toEqual([]);
  });

  it('空桌按名冊座位顯示全域規則，沿用每筆路徑的授權', async () => {
    roster.員工.reverse();
    const { locker, roots, entryRoots } = await listSessionLocker(2, roster, [
      { ...claude, state: 'idle' },
    ], home);
    const file = join(home, 'personal', 'claude.md');
    expect(locker).toEqual({
      employeeName: '寫手',
      entries: [{ path: file, label: '~/personal/claude.md', exists: true, kind: 'file', group: 'personal-rules' }],
    });
    const authorization = createOpenAuthorization({ lstat: lstatSync, realpath: realpathSync });
    authorization.publish(locker.entries, roots, entryRoots);
    expect(authorization.decide(file)).toEqual({ action: 'open', path: file });
    expect(() => authorization.decide(join(cwd, 'AGENTS.md'))).toThrow('只能開啟目前書架或鐵櫃清單');
    rmSync(file);
    symlinkSync(join(cwd, 'AGENTS.md'), file);
    expect(() => authorization.decide(file)).toThrow('根目錄之外');
    expect((await listSessionLocker(1, roster, [], home)).locker).toEqual({
      employeeName: '編輯', entries: [],
    });
  });

  it('維持 Claude 的路徑編碼，沒有專案記憶資料夾時省略', async () => {
    expect(encodeClaudeProjectDirectory('/Users/example/demo-web')).toBe('-Users-example-demo-web');
    expect(encodeClaudeProjectDirectory('/Users/user/.git/project.v1')).toBe('-Users-user--git-project-v1');
    rmSync(memory, { recursive: true });
    const { locker, roots } = await listSessionLocker(1, roster, [claude], home);
    expect(locker.entries.map((entry) => entry.group)).toEqual(['project-rules', 'personal-rules']);
    expect(roots).toEqual([cwd, join(home, 'personal')]);
  });

  it.each(['可任意寫入', '指向家目錄外', '不存在'])('工作目錄%s時只列私人規則', async (issue) => {
    if (issue === '可任意寫入') chmodSync(cwd, 0o777);
    if (issue === '指向家目錄外') {
      rmSync(cwd, { recursive: true });
      symlinkSync('/usr', cwd);
    }
    if (issue === '不存在') rmSync(cwd, { recursive: true });
    const { locker, roots } = await listSessionLocker(1, roster, [claude], home);
    expect(locker.entries.map((entry) => entry.group)).toEqual(['personal-rules']);
    expect(locker.note).toContain('工作目錄未通過驗證');
    expect(roots).toEqual([join(home, 'personal')]);
  });

  it('只開啟已列出的檔案，重驗連結且不混用三組的授權根目錄', async () => {
    const rule = join(cwd, 'AGENTS.md');
    const memoryFile = join(memory, 'MEMORY.md');
    const nestedPersonal = join(cwd, 'employee');
    mkdirSync(nestedPersonal);
    const crossGroupLink = join(nestedPersonal, 'outside.md');
    roster.員工[1].私人規則 = [join(nestedPersonal, '*.md')];
    symlinkSync(memoryFile, join(cwd, 'CLAUDE.md'));
    symlinkSync(rule, crossGroupLink);
    writeFileSync(join(cwd, 'hidden.md'), 'fixture');
    const { locker, roots, entryRoots } = await listSessionLocker(1, roster, [claude], home);
    expect(locker.entries.map((entry) => entry.path)).not.toContain(join(cwd, 'CLAUDE.md'));
    const authorization = createOpenAuthorization({ lstat: lstatSync, realpath: realpathSync });
    authorization.publish(locker.entries, roots, entryRoots);
    expect(authorization.decide(rule)).toEqual({ action: 'open', path: rule });
    expect(authorization.decide(memoryFile)).toEqual({ action: 'open', path: memoryFile });
    expect(() => authorization.decide(join(cwd, 'hidden.md'))).toThrow('只能開啟目前書架或鐵櫃清單');
    expect(() => authorization.decide(crossGroupLink)).toThrow('根目錄之外');
    rmSync(rule);
    symlinkSync(memoryFile, rule);
    expect(() => authorization.decide(rule)).toThrow('根目錄之外');
  });

  it('不從指到其他專案的記憶目錄連結取檔', async () => {
    rmSync(memory, { recursive: true });
    symlinkSync(cwd, memory);
    const { locker, roots } = await listSessionLocker(1, roster, [claude], home);
    expect(locker.entries.map((entry) => entry.group)).toEqual(['project-rules', 'personal-rules']);
    expect(roots).toEqual([cwd, join(home, 'personal')]);
  });
});
