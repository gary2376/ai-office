import { randomUUID } from 'node:crypto';
import { closeSync, fstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AssignmentNote } from '../shared/types';
import { noFollowRead } from './local-file';

const MAX_ENTRIES = 100;
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_BYTES = 256 * 1024;

function clean(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return;
  const text = value.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, ' ').replace(/\s+/g, ' ').trim();
  return text ? Array.from(text).slice(0, max).join('') : undefined;
}

function parse(value: unknown, now: number): AssignmentNote[] {
  if (!Array.isArray(value)) return [];
  const notes: AssignmentNote[] = [];
  for (const item of value) {
    const entry = typeof item === 'object' && item !== null ? item as Record<string, unknown> : {};
    const text = clean(entry.text, 500);
    const ai = clean(entry.ai, 20);
    const target = clean(entry.target, 80);
    const at = entry.at;
    if (text && ai && target && typeof at === 'number' && Number.isFinite(at) && at <= now + 60_000 && now - at < MAX_AGE_MS) {
      notes.push({ text, ai, target, at });
    }
  }
  return notes.slice(-MAX_ENTRIES);
}

/** Remembers which to-do was handed to which AI so the whiteboard can show it; the board file is never touched. */
export function createAssignmentLog(userData: string, clock: () => number = Date.now) {
  const path = join(userData, 'assignments.json');
  let notes: AssignmentNote[] = [];
  try {
    const fd = openSync(path, noFollowRead);
    try {
      if (fstatSync(fd).isFile() && fstatSync(fd).size <= MAX_BYTES) {
        notes = parse(JSON.parse(readFileSync(fd, 'utf8')), clock());
      }
    } finally {
      closeSync(fd);
    }
  } catch {
    // Missing or unreadable: start empty; the file is only a convenience.
  }

  function save(): void {
    mkdirSync(userData, { recursive: true });
    const temp = join(userData, `assignments-${randomUUID()}.tmp`);
    try {
      writeFileSync(temp, JSON.stringify(notes) + '\n', { flag: 'wx', mode: 0o600 });
      renameSync(temp, path);
    } catch (error) {
      rmSync(temp, { force: true });
      throw error;
    }
  }

  return {
    list(): AssignmentNote[] {
      const now = clock();
      return notes.filter(({ at }) => now - at < MAX_AGE_MS).map((note) => ({ ...note }));
    },
    record(entry: { text: unknown; ai: unknown; target: unknown }): void {
      const text = clean(entry.text, 500);
      const ai = clean(entry.ai, 20);
      const target = clean(entry.target, 80);
      if (!text || !ai || !target) return;
      notes = [...notes.filter((note) => note.text !== text), { text, ai, target, at: clock() }].slice(-MAX_ENTRIES);
      try {
        save();
      } catch {
        // Losing the reminder must never fail the hand-off itself.
      }
    },
  };
}
