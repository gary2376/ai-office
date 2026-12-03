import { randomUUID } from 'node:crypto';
import { closeSync, fstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PinnedSession } from '../shared/types';
import { limit, redact, singleLine } from '../shared/tool-summary';
import { noFollowRead } from './local-file';

const MAX_PINS = 100;
const MAX_BYTES = 256 * 1024;
const SESSION_ID = /^[A-Za-z0-9_-]{1,80}$/;

function clean(value: unknown): string {
  if (typeof value !== 'string') return '';
  return singleLine(value).replace(/\s+/g, ' ');
}

function entry(value: unknown, redactPin: boolean): Omit<PinnedSession, 'pinnedAt'> | undefined {
  const item = typeof value === 'object' && value !== null ? value as Record<string, unknown> : {};
  const employeeId = Array.from(clean(item.employeeId)).slice(0, 81).join('');
  const sessionId = typeof item.sessionId === 'string' ? item.sessionId : '';
  if (!employeeId || employeeId.length > 80 || !SESSION_ID.test(sessionId)) return;
  const display = (value: unknown, max: number) => {
    const text = clean(value);
    return redactPin ? limit(redact(text), max) : Array.from(text).slice(0, max).join('');
  };
  return {
    employeeId, sessionId,
    name: display(item.name, 80),
    project: display(item.project, 80),
    text: display(item.text, 300),
  };
}

/** Sessions the user pinned (or hid, with another file name); unlike the hand-off log they never expire. */
export function createPinStore(userData: string, clock: () => number = Date.now, file = 'pins.json', maxItems = MAX_PINS) {
  const path = join(userData, file);
  const redactPin = file === 'pins.json';
  let pins: PinnedSession[] = [];
  try {
    const fd = openSync(path, noFollowRead);
    try {
      if (fstatSync(fd).isFile() && fstatSync(fd).size <= MAX_BYTES) {
        const raw: unknown = JSON.parse(readFileSync(fd, 'utf8'));
        for (const item of Array.isArray(raw) ? raw : []) {
          const pin = entry(item, redactPin);
          const at = (item as { pinnedAt?: unknown }).pinnedAt;
          if (pin && typeof at === 'number' && Number.isFinite(at)) pins.push({ ...pin, pinnedAt: at });
        }
        pins = pins.slice(-maxItems);
      }
    } finally {
      closeSync(fd);
    }
  } catch {
    // Missing or unreadable: start empty.
  }

  function save(next: PinnedSession[]): void {
    mkdirSync(userData, { recursive: true });
    const temp = join(userData, `pins-${randomUUID()}.tmp`);
    try {
      writeFileSync(temp, JSON.stringify(next) + '\n', { flag: 'wx', mode: 0o600 });
      renameSync(temp, path);
    } catch (error) {
      rmSync(temp, { force: true });
      throw error;
    }
  }

  const list = () => pins.map((pin) => ({ ...pin })).reverse();
  return {
    list,
    pin(value: unknown): PinnedSession[] {
      const pin = entry(value, redactPin);
      if (!pin) throw new Error('無法釘選這筆紀錄');
      const same = (item: PinnedSession) => item.employeeId === pin.employeeId && item.sessionId === pin.sessionId;
      const previous = pins.find(same);
      const next = [...pins.filter((item) => !same(item)), { ...pin, text: pin.text || previous?.text || '', pinnedAt: previous?.pinnedAt ?? clock() }].slice(-maxItems);
      save(next);
      pins = next;
      return list();
    },
    unpin(employeeId: unknown, sessionId: unknown): PinnedSession[] {
      const next = pins.filter((item) => !(item.employeeId === employeeId && item.sessionId === sessionId));
      save(next);
      pins = next;
      return list();
    },
  };
}
