import { createHash } from 'node:crypto';
import type { Stats } from 'node:fs';
import { lstat, mkdtemp, open, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { nonblockingRead } from './local-file';
import { TODO_CONFLICT, type TodoBoard, type TodoExpectation, type TodoItem } from '../shared/types';

const checkbox = /^- \[([ xX])\](?:[ \t]+(.*))?$/;
const lineEnding = /\r\n|\n|\r/;
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const maxWriteAttempts = 5;
type ParsedTodo = Omit<TodoItem, 'boardId'>;

const fence = /^ {0,3}(`{3,}|~{3,})/;

export function parseTodos(markdown: string): ParsedTodo[] {
  const occurrences = new Map<string, number>();
  let open: string | undefined;
  return markdown.replace(/^\uFEFF/, '').split(lineEnding).flatMap((content, line) => {
    // Checkbox-looking lines inside a code fence are examples, not to-dos.
    const marker = fence.exec(content)?.[1];
    if (marker && (!open || (marker[0] === open[0] && marker.length >= open.length))) {
      open = open ? undefined : marker;
      return [];
    }
    if (open) return [];
    const match = checkbox.exec(content);
    if (!match) return [];
    const text = match[2] ?? '';
    const done = match[1] !== ' ';
    const key = JSON.stringify([text, done]);
    const occurrence = occurrences.get(key) ?? 0;
    occurrences.set(key, occurrence + 1);
    return [{ line, text, done, occurrence }];
  });
}

/** Identifies one finished item: its text plus which finished copy of that text it is. */
export const doneKey = (todo: Pick<TodoItem, 'text' | 'occurrence'>): string => JSON.stringify([todo.text, todo.occurrence]);

export function toggleTodoAt(markdown: string, line: number): string {
  const parts = markdown.split(/(\r\n|\n|\r)/);
  const index = line * 2;
  const content = parts[index];
  const bomLength = line === 0 && content?.startsWith('\uFEFF') ? 1 : 0;
  const match = Number.isInteger(line) && content !== undefined ? checkbox.exec(content.slice(bomLength)) : null;
  if (!match) throw new Error(`第 ${line + 1} 行不是待辦事項`);
  parts[index] = content.slice(0, bomLength + 3) + (match[1] === ' ' ? 'x' : ' ') + content.slice(bomLength + 4);
  return parts.join('');
}

export function addTodo(markdown: string, text: string): string {
  if (!text.trim() || /[\r\n\u2028\u2029]/.test(text)) throw new Error('待辦內容不可空白或包含換行');
  const item = `- [ ] ${text}`;
  if (!markdown || markdown === '\uFEFF') return markdown + item;

  const parts = markdown.split(/(\r\n|\n|\r)/);
  const lastTodo = parseTodos(markdown).at(-1);
  const ending = markdown.match(lineEnding)?.[0] ?? '\n';
  if (!lastTodo) return markdown + (parts.at(-1) === '' ? '' : ending) + item;

  const boundary = lastTodo.line * 2 + 1;
  if (boundary === parts.length) return markdown + ending + item;
  const localEnding = parts[boundary];
  parts.splice(boundary + 1, 0, item, localEnding);
  return parts.join('');
}

function decodeBoard(bytes: Buffer): string {
  try {
    return utf8.decode(bytes);
  } catch {
    throw new Error('白板檔案不是有效的 UTF-8');
  }
}

function boardIdentity(path: string): string {
  return createHash('sha256').update(path).digest('hex');
}

function identifyTodos(markdown: string, boardId: string): TodoBoard {
  return { boardId, items: parseTodos(markdown).map((todo) => ({ ...todo, boardId })) };
}

async function readBoardBytes(file: string): Promise<Buffer> {
  const handle = await open(file, nonblockingRead);
  try {
    if (!(await handle.stat()).isFile()) throw new Error('白板路徑必須是一般檔案');
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}

export async function readTodos(file: string): Promise<TodoBoard> {
  const path = await realpath(file);
  return identifyTodos(decodeBoard(await readBoardBytes(path)), boardIdentity(path));
}

const pendingEdits = new Map<string, Promise<TodoBoard>>();
type BoardEdit = (markdown: string) => string;

async function boardStat(file: string) {
  const info = await lstat(file);
  if (info.isSymbolicLink()) throw new Error('白板檔案是符號連結，無法寫入');
  if (!info.isFile()) throw new Error('白板路徑必須是一般檔案');
  return info;
}

function sameVersion(original: Stats, current: Stats): boolean {
  return current.mtimeMs === original.mtimeMs && current.size === original.size &&
    current.ino === original.ino && current.dev === original.dev && current.ctimeMs === original.ctimeMs;
}

async function replaceTodos(file: string, expectedBoardId: string, edit: BoardEdit): Promise<TodoBoard> {
  await boardStat(file);
  const path = await realpath(file);
  const boardId = boardIdentity(path);
  if (boardId !== expectedBoardId) throw new Error(`${TODO_CONFLICT} 白板位置已變更`);
  const tempDir = await mkdtemp(join(dirname(file), '.office-todo-'));
  const tempFile = join(tempDir, 'whiteboard');
  const tempBackup = join(tempDir, 'backup');
  try {
    for (let attempt = 0; attempt < maxWriteAttempts; attempt++) {
      try {
        const originalInfo = await boardStat(file);
        if (await realpath(file) !== path) throw new Error(`${TODO_CONFLICT} 白板位置已變更`);
        const original = await readBoardBytes(file);
        const updated = edit(decodeBoard(original));
        const options = { mode: originalInfo.mode & 0o777 };
        await writeFile(tempFile, updated, options);
        if (!sameVersion(originalInfo, await boardStat(file))) continue;
        await writeFile(tempBackup, original, options);
        if (!sameVersion(originalInfo, await boardStat(file))) continue;
        await rename(tempBackup, `${file}.bak`);
        await rename(tempFile, file);
        return identifyTodos(updated, boardId);
      } catch (error) {
        const failure = error as NodeJS.ErrnoException;
        if (failure.code !== 'ENOENT' || failure.path !== file) throw error;
        // Some editors briefly remove the board before replacing it.
      }
    }
    throw new Error(`${TODO_CONFLICT} 白板持續被外部修改，已停止重試`);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

async function editTodos(file: string, expectedBoardId: string, edit: BoardEdit): Promise<TodoBoard> {
  const path = resolve(file);
  const previous = pendingEdits.get(path);
  const current = (previous ? previous.catch(() => undefined) : Promise.resolve())
    .then(() => replaceTodos(path, expectedBoardId, edit));
  pendingEdits.set(path, current);
  try {
    return await current;
  } finally {
    if (pendingEdits.get(path) === current) pendingEdits.delete(path);
  }
}

export function toggleTodo(file: string, line: number, expected: TodoExpectation): Promise<TodoBoard> {
  return editTodos(file, expected.boardId, (markdown) => {
    const todo = parseTodos(markdown).find((item) => item.line === line);
    if (!todo || todo.text !== expected.text || todo.done !== expected.done ||
        todo.occurrence !== expected.occurrence) {
      throw new Error(`${TODO_CONFLICT} 待辦已被外部修改`);
    }
    return toggleTodoAt(markdown, line);
  });
}

export function addTodoToFile(file: string, text: string, boardId: string): Promise<TodoBoard> {
  return editTodos(file, boardId, (markdown) => addTodo(markdown, text));
}

/** Drops the finished items named by `[text, occurrence]` keys; every other line, its ending and a leading BOM stay as they were. */
export function removeDoneTodos(markdown: string, keys: ReadonlySet<string>): string {
  const bom = markdown.startsWith('\uFEFF') ? '\uFEFF' : '';
  const drop = new Set(parseTodos(markdown).filter((todo) => todo.done && keys.has(doneKey(todo))).map((todo) => todo.line));
  if (!drop.size) return markdown;
  const parts = markdown.replace(/^\uFEFF/, '').split(/(\r\n|\n|\r)/);
  const lines: Array<[string, string]> = [];
  for (let i = 0; i < parts.length; i += 2) lines.push([parts[i], parts[i + 1] ?? '']);
  const kept = lines.filter((_, line) => !drop.has(line));
  if (lines[lines.length - 1][1] === '' && kept.length) kept[kept.length - 1][1] = '';
  return bom + kept.map(([content, ending]) => content + ending).join('');
}

export function removeDoneTodosFromFile(file: string, boardId: string, keys: ReadonlySet<string>): Promise<TodoBoard> {
  return editTodos(file, boardId, (markdown) => removeDoneTodos(markdown, keys));
}
