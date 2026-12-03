import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { listSessionLocker } from '../src/main/locker';
import { mapPath, parseProjectMap } from '../src/main/project-map';
import type { RosterFile, Session } from '../src/shared/types';

const MAP = `# x 的 agent 規則
- 其他規則

## 專案地圖
說明文字
- \`README.md\` — 專案門面 — 第一次接觸先讀
- \`evals/\` — 評測集與 runner — 改評測先讀 evals/README.md
- \`models/\` — 模型來源
- \`local/\` — 私人資料
- \`../secret\` — 往外
- \`data/README.md\` — 資料來源

## 之後的章節
- \`docs/\` — 不該被讀到
`;

describe('專案地圖', () => {
  it('只解析專案地圖章節，取出路徑、用途與先讀時機', () => {
    const rows = parseProjectMap(MAP);
    expect(rows.map((row) => row.path)).toEqual(['README.md', 'evals/', 'models/', 'local/', '../secret', 'data/README.md']);
    expect(rows[1]).toEqual({ path: 'evals/', purpose: '評測集與 runner', readFirst: '改評測先讀 evals/README.md' });
    expect(rows[2]!.readFirst).toBe('');
    expect(parseProjectMap('# 沒有地圖')).toEqual([]);
  });

  it('忽略 fenced 範例、超長行，並清掉用途裡的控制與方向字元', () => {
    const md = ['```', '## 專案地圖', '- `fake/` — 範例', '```', '## 專案地圖', '- `a/` — 用途 — 先讀 x — 還有 y',
      `- \`long/\` — ${'x'.repeat(600)}`, '- `b/` — 方向\u202e字元'].join('\n');
    const rows = parseProjectMap(md);
    expect(rows.map((row) => row.path)).toEqual(['a/', 'b/']);
    expect(rows[0]!.readFirst).toBe('先讀 x — 還有 y');
    expect(rows[1]!.purpose).toBe('方向字元');
    const nested = ['````', '```', '## 專案地圖', '- `x/` — 範例', '```', '````', '## 專案地圖', '- `y/` — 真的'].join('\n');
    expect(parseProjectMap(nested).map((row) => row.path)).toEqual(['y/']);
  });

  it('排除私人與產出資料夾、往外與絕對路徑、.env，保留 data/README.md 與 .env.example', () => {
    for (const bad of ['local', 'local/x.md', 'Local/', 'data', 'data/raw', 'node_modules/x', 'src/node_modules', 'dist/', '../x', 'a/../../x',
      '/etc/passwd', '~/x', '.env', '.env.local', '.git/config', 'a\nb', '']) expect(mapPath(bad), bad).toBeUndefined();
    expect(mapPath('docs/')).toBe('docs');
    expect(mapPath('./evals//')).toBe('evals');
    expect(mapPath('data/README.md')).toBe('data/README.md');
    expect(mapPath('.env.example')).toBe('.env.example');
  });

  describe('鐵櫃', () => {
    const roster = { 員工: [{ 座位: 1, id: 'claude', 名稱: 'C', 偵測: { 行程: ['claude'], 活動紀錄: [] } }] } as unknown as RosterFile;
    const sessionAt = (cwd: string) => ({ employeeId: 'claude', sessionId: 's1', name: 'n', project: 'proj', state: 'working', lastActivityMs: 1, cwd }) as Session;

    let temporary: string;
    afterEach(() => rmSync(temporary, { recursive: true, force: true }));

    it('AGENTS.md 若是指向專案外或私人資料夾的連結，不讀它', async () => {
      temporary = realpathSync(mkdtempSync(join(tmpdir(), 'ai-office-map-')));
      const home = join(temporary, 'home');
      const cwd = join(home, 'proj');
      mkdirSync(join(cwd, 'local'), { recursive: true });
      mkdirSync(join(cwd, 'docs'));
      writeFileSync(join(cwd, 'local/agents.md'), '## 專案地圖\n- `docs/` — 私人\n');
      symlinkSync(join(cwd, 'local/agents.md'), join(cwd, 'AGENTS.md'));
      const { locker } = await listSessionLocker(1, roster, [sessionAt(cwd)], home);
      expect(locker.entries.filter((entry) => entry.group === 'project-map')).toEqual([]);
    });

    it('列出地圖指到的存在項目；不存在、私人或經連結繞進私人資料夾的都略過', async () => {
      temporary = realpathSync(mkdtempSync(join(tmpdir(), 'ai-office-map-')));
      const home = join(temporary, 'home');
      const cwd = join(home, 'proj');
      for (const dir of ['evals', 'models', 'local/secret', 'docs']) mkdirSync(join(cwd, dir), { recursive: true });
      writeFileSync(join(cwd, 'README.md'), 'x');
      writeFileSync(join(cwd, 'local/secret/a.md'), 'private');
      symlinkSync(join(cwd, 'local/secret'), join(cwd, 'sneaky'));
      writeFileSync(join(cwd, 'AGENTS.md'), MAP.replace('## 之後的章節', '- `sneaky/` — 連結\n- `missing/` — 不存在\n- `README.md` — 重複\n\n## 之後的章節'));
      const { locker } = await listSessionLocker(1, roster, [sessionAt(cwd)], home);
      const mapped = locker.entries.filter((entry) => entry.group === 'project-map');
      expect(mapped.map((entry) => entry.label)).toEqual([
        'README.md — 專案門面', 'evals/ — 評測集與 runner', 'models/ — 模型來源',
      ]);
      expect(mapped.map((entry) => entry.kind)).toEqual(['file', 'dir', 'dir']);
      expect(mapped.every((entry) => entry.path.startsWith(`${cwd}/`) && !entry.path.includes('/local'))).toBe(true);
    });
  });
});
