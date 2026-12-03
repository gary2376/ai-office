import { constants } from 'node:fs';
import { lstat, mkdtemp, open, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TODO_CONFLICT } from '../src/shared/types';
import { addTodo, addTodoToFile, parseTodos, readTodos, toggleTodo, toggleTodoAt } from '../src/main/todo';

vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return { ...fs, lstat: vi.fn(fs.lstat), open: vi.fn(fs.open), writeFile: vi.fn(fs.writeFile) };
});

let directory: string;
let file: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'office-todo-'));
  file = join(directory, 'todo.md');
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

const markdown = '# 白板\r\n原樣保留  \n- [ ] 第一件\r\n- [X] 第二件\n- [x] 第三件\n  - [ ] 子項目\n尾註';

it('只辨識指定格式並保留零起算行號', () => {
  expect(parseTodos(markdown)).toEqual([
    { line: 2, text: '第一件', done: false, occurrence: 0 },
    { line: 3, text: '第二件', done: true, occurrence: 0 },
    { line: 4, text: '第三件', done: true, occurrence: 0 },
  ]);
});

it('只切換目標的核取方塊', () => {
  expect(toggleTodoAt(markdown, 2)).toBe(markdown.replace('[ ] 第一件', '[x] 第一件'));
  expect(toggleTodoAt(markdown, 3)).toBe(markdown.replace('[X] 第二件', '[ ] 第二件'));
  expect(() => toggleTodoAt(markdown, 1)).toThrow(/第 2 行不是待辦事項/);
});

it('新增在最後一項之後或檔尾，保留其他行及原本的換行', () => {
  expect(addTodo(markdown, '第四件')).toBe(markdown.replace('第三件\n', '第三件\n- [ ] 第四件\n'));
  expect(addTodo('# 白板', '新任務')).toBe('# 白板\n- [ ] 新任務');
  expect(addTodo('- [ ] 最後一項\r\n', '新任務')).toBe('- [ ] 最後一項\r\n- [ ] 新任務\r\n');
  for (const text of ['', '  ', 'a\nb', 'a\rb', 'a\u2028b', 'a\u2029b', '\u2028a', 'a\n']) expect(() => addTodo(markdown, text)).toThrow(/待辦內容/);
});

it.each([
  '# 白板\n- [ ] 已替換',
  '# 白板\n- [x] 原本',
  '# 白板\n- [ ] 插入項目\n- [ ] 原本',
  '# 白板',
])('切換已被替換的項目會拒絕衝突並保留檔案 %#', async (external) => {
  await writeFile(file, '# 白板\n- [ ] 原本');
  const { items: [expected] } = await readTodos(file);
  await writeFile(file, external);
  await expect(toggleTodo(file, expected.line, expected)).rejects.toThrow(TODO_CONFLICT);
  expect(await readFile(file, 'utf8')).toBe(external);
});

it('切換到另一個白板後，即使該行的內容與狀態相同也拒絕舊操作', async () => {
  const other = join(directory, 'other.md');
  await writeFile(file, '- [ ] 相同');
  await writeFile(other, '- [ ] 相同');
  const { items: [expected] } = await readTodos(file);
  const otherBoard = await readTodos(other);
  expect(otherBoard.boardId).not.toBe(expected.boardId);
  await expect(toggleTodo(other, expected.line, expected)).rejects.toThrow(TODO_CONFLICT);
  expect(await readFile(other, 'utf8')).toBe('- [ ] 相同');
});

it('寫入前發現外部更新會重讀，保留外部內容並覆寫單一備份', async () => {
  await writeFile(file, '# 白板\n- [ ] 原本');
  await writeFile(`${file}.bak`, '舊備份');
  const { items: [expected] } = await readTodos(file);
  const external = '# 白板\n- [ ] 原本\n- [ ] 外部新增';
  const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  vi.mocked(writeFile).mockImplementationOnce(async (...args) => {
    await fs.writeFile(...args);
    await fs.writeFile(file, external);
  });
  expect(await toggleTodo(file, expected.line, expected)).toEqual({
    boardId: expected.boardId,
    items: [
      { ...expected, done: true },
      { ...expected, line: 2, text: '外部新增' },
    ],
  });
  expect(await readFile(file, 'utf8')).toBe('# 白板\n- [x] 原本\n- [ ] 外部新增');
  expect(await readFile(`${file}.bak`, 'utf8')).toBe(external);
});

it('寫入前若目標待辦被取代，重試時拒絕編輯並保留外部更新', async () => {
  await writeFile(file, '- [ ] 原本');
  const { items: [expected] } = await readTodos(file);
  const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  vi.mocked(writeFile).mockImplementationOnce(async (...args) => {
    await fs.writeFile(...args);
    await fs.writeFile(file, '- [ ] 外部取代');
  });
  await expect(toggleTodo(file, expected.line, expected)).rejects.toThrow(TODO_CONFLICT);
  expect(await readFile(file, 'utf8')).toBe('- [ ] 外部取代');
});

it('兩次版本檢查之間發生衝突時，保留既有備份', async () => {
  await writeFile(file, '- [ ] 原本');
  await writeFile(`${file}.bak`, '既有備份');
  const { items: [expected] } = await readTodos(file);
  const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  const external = '- [ ] 外部取代';
  const checks = vi.mocked(lstat).mockImplementationOnce(fs.lstat).mockImplementationOnce(fs.lstat)
    .mockImplementationOnce(async () => {
      const beforeEdit = await fs.lstat(file);
      await fs.writeFile(file, external);
      return beforeEdit;
    });
  try {
    await expect(toggleTodo(file, expected.line, expected)).rejects.toThrow(TODO_CONFLICT);
    expect(await readFile(file, 'utf8')).toBe(external);
    expect(await readFile(`${file}.bak`, 'utf8')).toBe('既有備份');
  } finally {
    checks.mockImplementation(fs.lstat);
  }
});

it('白板在版本檢查時短暫消失會重試，重建後保留外部內容', async () => {
  await writeFile(file, '- [ ] 原本');
  const { items: [expected] } = await readTodos(file);
  const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  const external = '- [ ] 原本\n外部重建';
  const edited = vi.mocked(lstat).mockImplementationOnce(fs.lstat).mockImplementationOnce(fs.lstat)
    .mockImplementationOnce(async () => {
      await fs.unlink(file);
      const missing = await fs.lstat(file).catch((error: unknown) => error);
      await fs.writeFile(file, external);
      throw missing;
    });
  try {
    await toggleTodo(file, expected.line, expected);
    expect(await readFile(file, 'utf8')).toBe('- [x] 原本\n外部重建');
    expect(await readFile(`${file}.bak`, 'utf8')).toBe(external);
  } finally {
    edited.mockImplementation(fs.lstat);
  }
});

it('持續遭外部編輯時最多嘗試五次，不覆蓋最新內容', async () => {
  await writeFile(file, '- [ ] 原本');
  const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  const { boardId } = await readTodos(file);
  let externalEdits = 0;
  const mock = vi.mocked(writeFile).mockImplementation(async (...args) => {
    await fs.writeFile(...args);
    if (String(args[0]).endsWith('/whiteboard')) {
      externalEdits++;
      await fs.writeFile(file, `- [ ] 原本\n${'外'.repeat(externalEdits)}`);
      if (externalEdits > 5) throw new Error('超出測試預期的嘗試次數');
    }
  });
  try {
    await expect(addTodoToFile(file, '本機新增', boardId)).rejects.toThrow(/白板持續被外部修改/);
    expect(externalEdits).toBe(5);
    expect(await readFile(file, 'utf8')).toBe('- [ ] 原本\n外外外外外');
  } finally {
    mock.mockImplementation(fs.writeFile);
  }
});

it('拒絕寫入白板符號連結並保留連結及目標', async () => {
  const target = join(directory, 'target.md');
  await writeFile(target, '- [ ] 原本');
  await symlink(target, file);
  const { items: [expected] } = await readTodos(file);
  await expect(toggleTodo(file, expected.line, expected)).rejects.toThrow(/符號連結/);
  await expect(addTodoToFile(file, '新增', expected.boardId)).rejects.toThrow(/符號連結/);
  expect((await lstat(file)).isSymbolicLink()).toBe(true);
  expect(await readFile(target, 'utf8')).toBe('- [ ] 原本');
});

it('同時送出的檔案編輯都會保留，無效行號不寫入', async () => {
  await writeFile(file, '# 白板\n- [ ] 原本\n尾註');
  const { items: [expected] } = await readTodos(file);
  await expect(toggleTodo(file, 0, expected)).rejects.toThrow(TODO_CONFLICT);
  expect(await readFile(file, 'utf8')).toBe('# 白板\n- [ ] 原本\n尾註');
  await Promise.all([
    toggleTodo(file, expected.line, expected),
    addTodoToFile(file, '新增一', expected.boardId),
    addTodoToFile(file, '新增二', expected.boardId),
  ]);
  expect(await readFile(file, 'utf8')).toBe('# 白板\n- [x] 原本\n- [ ] 新增一\n- [ ] 新增二\n尾註');
});

it('保留 UTF-8 BOM、CRLF 與原始位元組備份，也辨識首行待辦', async () => {
  const original = Buffer.from('\uFEFF- [ ] 原本\r\n尾註\r\n');
  await writeFile(file, original);
  const { items: [expected] } = await readTodos(file);
  expect(expected).toMatchObject({ line: 0, text: '原本', done: false });
  await toggleTodo(file, expected.line, expected);
  expect(await readFile(`${file}.bak`)).toEqual(original);
  await addTodoToFile(file, '新增', expected.boardId);
  expect(await readFile(file)).toEqual(Buffer.from('\uFEFF- [x] 原本\r\n- [ ] 新增\r\n尾註\r\n'));
});

it('拒絕讀寫無效的 UTF-8 並保留原始檔案', async () => {
  await writeFile(file, '- [ ] 原本');
  const { items: [expected] } = await readTodos(file);
  const invalid = Buffer.concat([Buffer.from('- [ ] 原本\n'), Buffer.from([0xc3, 0x28])]);
  await writeFile(file, invalid);
  await expect(readTodos(file)).rejects.toThrow(/UTF-8/);
  await expect(toggleTodo(file, expected.line, expected)).rejects.toThrow(/UTF-8/);
  await expect(addTodoToFile(file, '新增', expected.boardId)).rejects.toThrow(/UTF-8/);
  expect(await readFile(file)).toEqual(invalid);
  await expect(lstat(`${file}.bak`)).rejects.toMatchObject({ code: 'ENOENT' });
});

it('空白板仍有識別，切換白板後拒絕舊的新增且不動備份', async () => {
  const other = join(directory, 'other.md');
  await writeFile(file, '');
  await writeFile(other, '');
  const board = await readTodos(file);
  const current = await readTodos(other);
  expect(board).toEqual({ boardId: expect.any(String), items: [] });
  expect(board.boardId).not.toBe(current.boardId);

  await expect(addTodoToFile(other, '新任務', board.boardId)).rejects.toThrow(TODO_CONFLICT);
  expect(await readFile(other, 'utf8')).toBe('');
  await expect(lstat(`${other}.bak`)).rejects.toMatchObject({ code: 'ENOENT' });
  await expect(addTodoToFile(other, '新任務', current.boardId)).resolves.toMatchObject({
    boardId: current.boardId,
    items: [{ text: '新任務', occurrence: 0 }],
  });
});

it('行號、文字與狀態仍相同時，前置同文同狀態的筆數變動也會拒絕勾選', async () => {
  const original = '- [ ] 相同\n- [x] 相同\n- [ ] 相同\n尾註';
  const external = '- [ ] 相同\n- [ ] 相同\n- [ ] 相同\n尾註';
  await writeFile(file, original);
  const { items } = await readTodos(file);
  expect(items.map(({ occurrence }) => occurrence)).toEqual([0, 0, 1]);

  await writeFile(file, external);
  await expect(toggleTodo(file, items[2].line, items[2])).rejects.toThrow(TODO_CONFLICT);
  expect(await readFile(file, 'utf8')).toBe(external);

  const { items: refreshed } = await readTodos(file);
  expect(refreshed[2].occurrence).toBe(2);
  await toggleTodo(file, refreshed[2].line, refreshed[2]);
  expect(await readFile(file, 'utf8')).toBe('- [ ] 相同\n- [ ] 相同\n- [x] 相同\n尾註');
});

it('以非阻塞模式開啟白板，且 fstat 發現 FIFO 時關閉檔案而不讀內容', async () => {
  await writeFile(file, '');
  const handle = {
    stat: vi.fn(async () => ({ isFile: () => false, isFIFO: () => true })),
    readFile: vi.fn(),
    close: vi.fn(async () => undefined),
  };
  vi.mocked(open).mockResolvedValueOnce(handle as unknown as Awaited<ReturnType<typeof open>>);
  await expect(readTodos(file)).rejects.toThrow(/必須是一般檔案/);
  expect(open).toHaveBeenLastCalledWith(await realpath(file),
    constants.O_RDONLY | constants.O_NONBLOCK);
  expect(handle.stat).toHaveBeenCalledOnce();
  expect(handle.readFile).not.toHaveBeenCalled();
  expect(handle.close).toHaveBeenCalledOnce();
});
