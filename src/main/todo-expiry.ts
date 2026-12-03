import { randomUUID } from 'node:crypto';
import { closeSync, fstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { noFollowRead } from './local-file';
import { doneKey, readTodos, removeDoneTodosFromFile } from './todo';

export const DONE_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_BYTES = 256 * 1024;

function load(path: string): Map<string, number> {
  const seen = new Map<string, number>();
  try {
    const fd = openSync(path, noFollowRead);
    try {
      if (fstatSync(fd).isFile() && fstatSync(fd).size <= MAX_BYTES) {
        const raw: unknown = JSON.parse(readFileSync(fd, 'utf8'));
        for (const [text, at] of Object.entries(typeof raw === 'object' && raw !== null ? raw : {})) {
          if (typeof at === 'number' && Number.isFinite(at)) seen.set(text, at);
        }
      }
    } finally {
      closeSync(fd);
    }
  } catch {
    // Missing or unreadable: every finished item simply starts its day again.
  }
  return seen;
}

/**
 * Finished to-dos are deleted from the whiteboard one day after the office first saw them checked.
 * The board file has no timestamps, so first-seen times live in userData; an item that is unchecked
 * or removed by hand forgets its clock, and one finished while the app was closed starts counting on the next check.
 */
export function createTodoExpiry(userData: string, clock: () => number = Date.now) {
  const path = join(userData, 'todo-done.json');
  let seen = load(path);

  function save(): void {
    mkdirSync(userData, { recursive: true });
    const temp = join(userData, `todo-done-${randomUUID()}.tmp`);
    try {
      writeFileSync(temp, JSON.stringify(Object.fromEntries(seen)) + '\n', { flag: 'wx', mode: 0o600 });
      renameSync(temp, path);
    } catch (error) {
      rmSync(temp, { force: true });
      throw error;
    }
  }

  return {
    /** Returns how many finished items were removed from the board. */
    async sweep(boardFile: string): Promise<number> {
      const board = await readTodos(boardFile);
      const now = clock();
      // One clock per finished item, scoped to its board, so a same-named item or another board never inherits it.
      const keyOf = (item: Parameters<typeof doneKey>[0]) => `${board.boardId}:${doneKey(item)}`;
      const done = board.items.filter((item) => item.done);
      // Other boards keep their clocks for a while, so switching boards back and forth does not reset them.
      const next = new Map([...seen].filter(([key, at]) => !key.startsWith(`${board.boardId}:`) && now - at < 2 * DONE_TTL_MS));
      for (const item of done) next.set(keyOf(item), Math.min(seen.get(keyOf(item)) ?? now, now));
      const expired = new Set(done.filter((item) => now - (next.get(keyOf(item)) as number) >= DONE_TTL_MS).map(doneKey));
      let removed = 0;
      if (expired.size) {
        const updated = await removeDoneTodosFromFile(boardFile, board.boardId, expired);
        removed = board.items.length - updated.items.length;
        for (const item of done) if (expired.has(doneKey(item))) next.delete(keyOf(item));
      }
      const changed = next.size !== seen.size || [...next].some(([text, at]) => seen.get(text) !== at);
      seen = next;
      if (changed) save();
      return removed;
    },
  };
}
