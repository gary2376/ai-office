import { opendirSync, readdirSync } from 'node:fs';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expandPath, listShelf, loadRoster, resolveEntries } from '../src/main/roster';
import { realNewestMtime } from '../src/main/status';

vi.mock('node:fs', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:fs')>();
  return { ...original, opendirSync: vi.fn(original.opendirSync), readdirSync: vi.fn(original.readdirSync) };
});

let home: string;

beforeEach(async () => {
  vi.clearAllMocks();
  home = await mkdtemp(join(tmpdir(), 'office-roster-'));
});
afterEach(async () => { await rm(home, { recursive: true, force: true }); });

describe('loadRoster', () => {
  const roster = {
    共用: { 書架: '~/shelf', 白板: '~/todo.md' },
    活動門檻秒數: 60,
    員工: Array.from({ length: 6 }, (_, index) => ({ 座位: index + 1, id: null })),
  };

  it.each([
    ['缺座位', { 員工: roster.員工.slice(1) }, /剛好有 6 個座位/],
    ['重複座位', { 員工: [...roster.員工.slice(1), { 座位: 2, id: null }] }, /座位 2 重複/],
    ['無效門檻', { 活動門檻秒數: 0 }, /正數/],
    ['無效 ID', { 員工: [{ 座位: 1, id: 42 }, ...roster.員工.slice(1)] }, /id 必須是字串或 null/],
  ])('拒絕%s', async (_, fields, error) => {
    const file = join(home, 'roster.json');
    await writeFile(file, JSON.stringify({ ...roster, ...fields }));
    await expect(loadRoster(file)).rejects.toThrow(error);
  });

  it.each([
    ['書架', { 共用: { ...roster.共用, 書架: '  ' } }],
    ['白板', { 共用: { ...roster.共用, 白板: '' } }],
    ['私人規則', { 員工: [{ ...roster.員工[0], 私人規則: ['  '] }, ...roster.員工.slice(1)] }],
    ['行程', { 員工: [{ ...roster.員工[0], 偵測: { 行程: [''], 活動紀錄: [] } }, ...roster.員工.slice(1)] }],
    ['活動紀錄', { 員工: [{ ...roster.員工[0], 偵測: { 行程: [], 活動紀錄: ['\t'] } }, ...roster.員工.slice(1)] }],
  ])('拒絕空白的%s', async (_, fields) => {
    const file = join(home, 'roster.json');
    await writeFile(file, JSON.stringify({ ...roster, ...fields }));
    await expect(loadRoster(file)).rejects.toThrow(/非空白/);
  });

  it('接受 JSON 開頭的 UTF-8 BOM', async () => {
    const file = join(home, 'roster.json');
    await writeFile(file, '\uFEFF' + JSON.stringify(roster));
    await expect(loadRoster(file)).resolves.toEqual(roster);
  });

  it('JSON 字串內的無效 UTF-8 會明確回報編碼錯誤', async () => {
    const file = join(home, 'roster.json');
    const [before, after] = JSON.stringify(roster).split('~/shelf');
    await writeFile(file, Buffer.concat([Buffer.from(before), Buffer.from([0xc3, 0x28]), Buffer.from(after)]));
    await expect(loadRoster(file)).rejects.toThrow(/員工名冊不是有效的 UTF-8/);
  });

  it('保留合法名冊的欄位', async () => {
    const file = join(home, 'roster.json');
    await writeFile(file, JSON.stringify(roster));
    expect(await loadRoster(file)).toEqual(roster);
  });
});

it('展開家目錄以及單層和遞迴 glob，並保留缺少的項目', async () => {
  await mkdir(join(home, 'notes/deep'), { recursive: true });
  await writeFile(join(home, 'notes/a.md'), '');
  await writeFile(join(home, 'notes/deep/b.md'), '');
  expect(expandPath('~', home)).toBe(home);
  expect(expandPath('~/notes', home)).toBe(join(home, 'notes'));
  expect(expandPath('~other/notes', home)).toBe('~other/notes');
  expect(resolveEntries(['~/notes/*.md', '~/notes/deep', '~/missing', '~/none/**/*.md'], { home }))
    .toEqual([
      { path: join(home, 'notes/a.md'), label: '~/notes/a.md', exists: true, kind: 'file' },
      { path: join(home, 'notes/deep'), label: '~/notes/deep', exists: true, kind: 'dir' },
      { path: join(home, 'missing'), label: '~/missing', exists: false, kind: 'missing' },
      { path: join(home, 'none/**/*.md'), label: '~/none/**/*.md', exists: false, kind: 'missing' },
    ]);
  expect(resolveEntries(['~/notes/**/*.md'], { home }).map(({ label }) => label))
    .toEqual(['~/notes/a.md', '~/notes/deep/b.md']);
});

it('私人規則的 glob 過濾空資料夾，保留含有檔案的資料夾', async () => {
  await mkdir(join(home, 'projects/empty/memory/nested'), { recursive: true });
  await mkdir(join(home, 'projects/filled/memory/nested'), { recursive: true });
  await writeFile(join(home, 'projects/filled/memory/nested/.note.md'), '');

  expect(resolveEntries(['~/projects/*/memory'], { home })).toEqual([
    { path: join(home, 'projects/filled/memory'), label: '~/projects/filled/memory', exists: true, kind: 'dir' },
  ]);
  expect(resolveEntries(['~/projects/empty/memory'], { home })).toEqual([
    { path: join(home, 'projects/empty/memory'), label: '~/projects/empty/memory', exists: true, kind: 'dir' },
  ]);
});

it('私人規則的 glob 只配對到空資料夾時，保留原樣式的缺少項目', async () => {
  await mkdir(join(home, 'projects/empty/memory'), { recursive: true });
  expect(resolveEntries(['~/projects/*/memory'], { home })).toEqual([
    { path: join(home, 'projects/*/memory'), label: '~/projects/*/memory', exists: false, kind: 'missing' },
  ]);
});

it('書架只列出規則範圍內的可見內容，略過備份、辦公室資料與連結', async () => {
  for (const dir of ['共同規則/子目錄', '共同規則/.private', '共同規則/辦公室',
    '標準流程', '個人背景與習慣', '資料位置', '辦公室/狀態', '其他資料']) {
    await mkdir(join(home, dir), { recursive: true });
    await writeFile(join(home, dir, 'note.md'), '');
  }
  for (const file of ['00-從這裡開始.md', '待辦任務.md', '待辦任務.md.bak',
    '共同規則/待辦任務.md', '共同規則/note.md.bak', '共同規則/.hidden',
    '辦公室/員工名冊.json', '辦公室/狀態/claude.json']) {
    await writeFile(join(home, file), '');
  }
  await symlink(join(home, '辦公室'), join(home, '共同規則/alias'));
  expect(listShelf({ 書架: '~', 白板: '~/待辦任務.md' }, home).map(({ label }) => label))
    .toEqual(['~/00-從這裡開始.md', '~/個人背景與習慣/note.md', '~/共同規則/子目錄/note.md',
      '~/標準流程/note.md', '~/資料位置/note.md']);
});

it('活動紀錄忽略不存在的資料夾並回傳最新的檔案時間', async () => {
  const { stat, utimes } = await import('node:fs/promises');
  for (const [file, epoch] of [['a.log', 100], ['z.log', 10]] as const) {
    const path = join(home, file);
    await writeFile(path, '');
    await utimes(path, epoch, epoch);
  }
  expect(await realNewestMtime([join(home, 'missing/**/*.log')])).toBeNull();
  expect(await realNewestMtime([join(home, 'missing/**/*.log'), join(home, '**/*.log')]))
    .toBe((await stat(join(home, 'a.log'))).mtimeMs);
});


it('私人規則無法解析單一路徑時，保留讀取失敗與其他檔案', async () => {
  await symlink('loop', join(home, 'loop'));
  await writeFile(join(home, 'note.md'), '');
  expect(resolveEntries(['~/loop', '~/note.md'], { home })).toEqual([
    { path: join(home, 'loop'), label: '~/loop（讀取失敗）', exists: false, kind: 'missing' },
    { path: join(home, 'note.md'), label: '~/note.md', exists: true, kind: 'file' },
  ]);
});

it('私人規則的 glob 基底目錄權限不足時標示讀取失敗', async () => {
  const directory = join(home, 'blocked');
  await mkdir(directory);
  await writeFile(join(directory, 'note.md'), '');
  await writeFile(join(home, 'other.md'), '');
  vi.mocked(opendirSync).mockImplementationOnce(() => {
    throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
  });
  expect(resolveEntries(['~/blocked/*.md', '~/other.md'], { home }).map(({ label, kind }) => [label, kind]))
    .toEqual([['~/blocked/*.md（讀取失敗）', 'missing'], ['~/other.md', 'file']]);
});

it('書架無法讀取一個資料夾時，仍列出其他資料夾', async () => {
  const unreadable = join(home, '共同規則');
  await mkdir(unreadable);
  await mkdir(join(home, '標準流程'));
  await writeFile(join(home, '標準流程/note.md'), '');
  const original = vi.mocked(readdirSync).getMockImplementation()!;
  vi.mocked(readdirSync).mockImplementation((path, options) => {
    if (path === unreadable) throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
    return original(path, options);
  });
  try {
    expect(listShelf({ 書架: '~', 白板: '~/board.md' }, home)).toEqual([
      { path: unreadable, label: '~/共同規則（讀取失敗）', exists: false, kind: 'missing' },
      { path: join(home, '標準流程/note.md'), label: '~/標準流程/note.md', exists: true, kind: 'file' },
    ]);
  } finally {
    vi.mocked(readdirSync).mockImplementation(original);
  }
});

it('重疊的私人規則 glob 共用子樹的讀取結果', async () => {
  const child = join(home, 'project/parent/child');
  await mkdir(child, { recursive: true });
  await writeFile(join(child, 'note.md'), '');
  const entries = resolveEntries(['~/project/*', '~/project/parent/*'], { home });
  expect(entries.map(({ label, kind }) => [label, kind])).toEqual([
    ['~/project/parent', 'dir'], ['~/project/parent/child', 'dir'],
  ]);
  expect(vi.mocked(opendirSync).mock.calls.filter(([path]) => path === child)).toHaveLength(1);
});

it('私人規則的子樹檢查有深度上限', async () => {
  const root = join(home, 'project/parent');
  const deep = join(root, ...Array(17).fill('nested'));
  await mkdir(deep, { recursive: true });
  await writeFile(join(deep, 'note.md'), '');
  expect(resolveEntries(['~/project/*'], { home }).map(({ kind }) => kind)).toEqual(['missing']);
  expect(opendirSync).not.toHaveBeenCalledWith(deep);
});

it('私人規則的子樹檢查有共用的項目數上限', async () => {
  const first = join(home, 'project/a');
  const second = join(home, 'project/b');
  await mkdir(first, { recursive: true });
  await mkdir(second);
  const nonFile = { isFile: () => false, isDirectory: () => false };
  let index = 0;
  const readFirst = vi.fn(() => index++ < 1999 ? nonFile : null);
  const readSecond = vi.fn()
    .mockReturnValueOnce(nonFile)
    .mockReturnValueOnce({ ...nonFile, isFile: () => true })
    .mockReturnValue(null);
  const closeSync = vi.fn();
  const directory = (readSync: () => unknown) => ({
    readSync, closeSync,
  } as unknown as ReturnType<typeof opendirSync>);
  vi.mocked(opendirSync)
    .mockReturnValueOnce(directory(() => null)) // Glob root preflight.
    .mockReturnValueOnce(directory(readFirst))
    .mockReturnValueOnce(directory(readSecond));

  expect(resolveEntries(['~/project/*'], { home }).map(({ kind }) => kind)).toEqual(['missing']);
  expect(readFirst).toHaveBeenCalledTimes(2000); // 1999 entries plus EOF.
  expect(readSecond).toHaveBeenCalledOnce();
  expect(closeSync).toHaveBeenCalledTimes(3);
});

it('鐵櫃遞迴略過權限不足的子目錄並繼續探查同層兄弟目錄', async () => {
  const root = join(home, 'project');
  const candidate = join(root, 'parent');
  const blocked = join(candidate, 'blocked');
  const readable = join(candidate, 'readable');
  await mkdir(blocked, { recursive: true });
  await mkdir(readable);
  await writeFile(join(readable, 'note.md'), '');
  const entries = readdirSync(candidate, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  const original = vi.mocked(opendirSync).getMockImplementation()!;
  const mock = vi.mocked(opendirSync).mockImplementation((path, options) => {
    if (path === blocked) throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
    if (path === candidate) {
      return { readSync: () => entries.shift() ?? null, closeSync: () => {} } as unknown as ReturnType<typeof opendirSync>;
    }
    return original(path, options);
  });
  try {
    expect(resolveEntries(['~/project/*'], { home })).toEqual([
      { path: candidate, label: '~/project/parent', exists: true, kind: 'dir' },
    ]);
    expect(opendirSync).toHaveBeenCalledWith(blocked);
    expect(opendirSync).toHaveBeenCalledWith(readable);
  } finally {
    mock.mockImplementation(original);
  }
});
