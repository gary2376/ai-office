import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createOpenAuthorization, decideOpenAction } from '../src/main/open-policy';
import type { PathEntry } from '../src/shared/types';

const fs = { lstat: lstatSync, realpath: realpathSync };

describe('書架與鐵櫃的開啟授權', () => {
  let temp: string;
  let root: string;

  beforeEach(() => {
    temp = realpathSync(mkdtempSync(join(tmpdir(), 'office-open-')));
    root = join(temp, 'rules');
    mkdirSync(root);
  });

  afterEach(() => rmSync(temp, { recursive: true, force: true }));

  it.each(['Tool.app', '工具.command', '啟動器', 'run.sh', 'add-on.bundle', 'installer.pkg'])('只在檔案管理員顯示 %s', (name) => {
    const path = join(root, name);
    if (name.endsWith('.app')) mkdirSync(path);
    else writeFileSync(path, 'fixture', { mode: 0o644 });
    expect(decideOpenAction(path, [root], fs)).toEqual({ action: 'reveal', path });
  });

  it('允許白名單檔案與根目錄內的符號連結，資料夾只供顯示', () => {
    const path = join(root, 'rules.MARKDOWN');
    const link = join(root, 'alias.txt');
    writeFileSync(path, 'fixture');
    symlinkSync(path, link);
    expect(decideOpenAction(path, [root], fs)).toEqual({ action: 'open', path });
    expect(decideOpenAction(link, [root], fs)).toEqual({ action: 'open', path });
    expect(decideOpenAction(root, [root], fs)).toEqual({ action: 'reveal', path: root });
  });

  it('拒絕根目錄外的連結，包含同名前綴的兄弟目錄', () => {
    const outside = join(temp, 'rules-other');
    mkdirSync(outside);
    const path = join(outside, 'private.md');
    writeFileSync(path, 'fixture');
    const link = join(root, 'shortcut.md');
    symlinkSync(path, link);
    expect(() => decideOpenAction(link, [root], fs)).toThrow('根目錄之外');
  });

  it('以新清單撤銷舊清單授權，並限制最多 5000 項', () => {
    const auth = createOpenAuthorization(fs);
    const entry = (name: string): PathEntry => {
      const path = join(root, name);
      writeFileSync(path, 'fixture');
      return { path, label: name, kind: 'file', exists: true };
    };
    const first = entry('first.md');
    const second = entry('second.md');
    auth.publish([first], [root]);
    expect(auth.decide(first.path).action).toBe('open');
    auth.publish([second], [root]);
    expect(() => auth.decide(first.path)).toThrow('目前書架或鐵櫃清單');
    expect(auth.decide(second.path).action).toBe('open');
    expect(auth.publish([...Array<PathEntry>(5000).fill(first), second], [root])).toHaveLength(5000);
    expect(() => auth.decide(second.path)).toThrow('目前書架或鐵櫃清單');
  });
});
