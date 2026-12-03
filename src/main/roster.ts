import { globSync, opendirSync, readdirSync, statSync, type Dirent } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { PathEntry, RosterFile } from '../shared/types';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonBlankString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(isNonBlankString);
}

export async function loadRoster(file: string): Promise<RosterFile> {
  let bytes: Buffer;
  try {
    bytes = await readFile(file);
  } catch (cause) {
    throw new Error(`無法讀取員工名冊：${file}`, { cause });
  }

  let source: string;
  try {
    source = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch (cause) {
    throw new Error(`員工名冊不是有效的 UTF-8：${file}`, { cause });
  }

  let data: unknown;
  try {
    data = JSON.parse(source);
  } catch (cause) {
    throw new Error(`員工名冊的 JSON 格式有誤：${file}`, { cause });
  }

  if (!isRecord(data)) throw new Error('員工名冊必須是 JSON 物件');
  const { 共用, 活動門檻秒數, 員工 } = data;
  if (!isRecord(共用) || !isNonBlankString(共用.書架) || !isNonBlankString(共用.白板)) {
    throw new Error('共用設定的書架與白板都必須是非空白路徑字串');
  }
  if (typeof 活動門檻秒數 !== 'number' || !Number.isFinite(活動門檻秒數) || 活動門檻秒數 <= 0) {
    throw new Error('活動門檻秒數必須是有限的正數');
  }
  if (!Array.isArray(員工) || 員工.length !== 6) {
    throw new Error('員工名冊必須剛好有 6 個座位');
  }

  const seats = new Set<number>();
  for (const [index, seat] of 員工.entries()) {
    if (!isRecord(seat) || typeof seat.座位 !== 'number' ||
        !Number.isInteger(seat.座位) || seat.座位 < 1 || seat.座位 > 6) {
      throw new Error(`第 ${index + 1} 筆員工資料的座位必須是 1–6 的整數`);
    }
    const { 座位, id, 名稱, 私人規則, 偵測 } = seat;
    if (seats.has(座位)) throw new Error(`座位 ${座位} 重複`);
    seats.add(座位);
    if (id !== null && typeof id !== 'string') {
      throw new Error(`座位 ${座位} 的 id 必須是字串或 null`);
    }
    if (名稱 !== undefined && typeof 名稱 !== 'string') {
      throw new Error(`座位 ${座位} 的名稱必須是字串`);
    }
    if (私人規則 !== undefined && !isStringList(私人規則)) {
      throw new Error(`座位 ${座位} 的私人規則必須是非空白路徑字串陣列`);
    }
    if (偵測 !== undefined && (!isRecord(偵測) ||
        !isStringList(偵測.行程) || !isStringList(偵測.活動紀錄))) {
      throw new Error(`座位 ${座位} 的偵測設定必須包含行程與活動紀錄的非空白字串陣列`);
    }
  }
  return data as unknown as RosterFile;
}

export function expandPath(path: string, home = homedir()): string {
  if (path === '~') return home;
  if (path.startsWith('~/')) return join(home, path.slice(2));
  return path;
}

export function ruleGlobRoot(expanded: string): string {
  const parts = expanded.split(sep);
  const wildcard = parts.findIndex((part) => /[*?\[\]{}]/.test(part));
  return parts.slice(0, wildcard).join(sep) || sep;
}

export function describePath(path: string, home: string, kind: PathEntry['kind']): PathEntry {
  const fromHome = relative(home, path);
  const withinHome = !isAbsolute(fromHome) && fromHome !== '..' && !fromHome.startsWith(`..${sep}`);
  const label = withinHome ? (fromHome ? `~/${fromHome}` : '~') : path;
  return { path, label, kind, exists: kind !== 'missing' };
}

export function isMissingPath(error: unknown): boolean {
  return isRecord(error) && (error.code === 'ENOENT' || error.code === 'ENOTDIR');
}

function unreadablePath(path: string, home: string, error: unknown): PathEntry {
  const entry = describePath(path, home, 'missing');
  if (!isMissingPath(error)) entry.label += '（讀取失敗）';
  return entry;
}

const MAX_SCAN_DEPTH = 16;
const MAX_SCAN_ENTRIES = 2000;

function makeContainsFile() {
  let remaining = MAX_SCAN_ENTRIES;
  const scanned = new Map<string, Dirent[] | Error>();

  function readEntries(dir: string): Dirent[] {
    const cached = scanned.get(dir);
    if (cached instanceof Error) throw cached;
    if (cached) return cached;

    const entries: Dirent[] = [];
    if (!remaining) return entries;
    try {
      const handle = opendirSync(dir);
      try {
        while (remaining > 0) {
          const entry = handle.readSync();
          if (!entry) break;
          remaining--;
          entries.push(entry);
        }
      } finally {
        handle.closeSync();
      }
    } catch (error) {
      if (!isMissingPath(error)) {
        const failure = error instanceof Error ? error : new Error(String(error));
        scanned.set(dir, failure);
        throw failure;
      }
    }
    scanned.set(dir, entries);
    return entries;
  }

  // Overlapping glob matches share both directory reads and checks at the same depth.
  const checked = new Map<string, Map<number, boolean>>();
  function containsFile(dir: string, depth = MAX_SCAN_DEPTH): boolean {
    let byDepth = checked.get(dir);
    if (!byDepth) {
      byDepth = new Map();
      checked.set(dir, byDepth);
    }
    const cached = byDepth.get(depth);
    if (cached !== undefined) return cached;

    const entries = readEntries(dir);
    const found = entries.some((entry) => entry.isFile()) ||
      (depth > 0 && entries.some((entry) => {
        if (!entry.isDirectory()) return false;
        try {
          return containsFile(join(dir, entry.name), depth - 1);
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          if (code === 'EACCES' || code === 'EPERM') return false;
          throw error;
        }
      }));
    byDepth.set(depth, found);
    return found;
  }

  return containsFile;
}

export function resolveEntries(patterns: string[], { home = homedir() } = {}): PathEntry[] {
  const containsFile = makeContainsFile();
  return patterns.flatMap((pattern) => {
    const path = resolve(expandPath(pattern, home));
    const isGlob = pattern.includes('*');
    let matches: string[];
    try {
      if (isGlob) {
        // Native glob can silently omit an inaccessible starting directory.
        opendirSync(ruleGlobRoot(path)).closeSync();
      }
      matches = isGlob ? globSync(path).sort() : [path];
    } catch (error) {
      return [unreadablePath(path, home, error)];
    }

    const entries: PathEntry[] = [];
    for (const match of matches) {
      try {
        const stats = statSync(match);
        if (stats.isFile() || (stats.isDirectory() && (!isGlob || containsFile(match)))) {
          entries.push(describePath(match, home, stats.isFile() ? 'file' : 'dir'));
        }
      } catch (error) {
        if (!isMissingPath(error)) entries.push(unreadablePath(match, home, error));
      }
    }
    return entries.length ? entries : [describePath(path, home, 'missing')];
  });
}

export function listShelf(shared: RosterFile['共用'], home = homedir()): PathEntry[] {
  const paths: PathEntry[] = [];
  const ruleFolders = new Set(['共同規則', '標準流程', '個人背景與習慣', '資料位置']);
  function visit(dir: string, atRoot = false): void {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch (error) {
      paths.push(unreadablePath(dir, home, error));
      return;
    }
    for (const entry of entries) {
      if (atRoot && !(entry.isDirectory() && ruleFolders.has(entry.name)) &&
          !(entry.isFile() && entry.name === '00-從這裡開始.md')) continue;
      if (entry.name.startsWith('.') || entry.name.endsWith('.bak') ||
          ['node_modules', '辦公室', '待辦任務.md'].includes(entry.name)) continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) visit(path);
      if (entry.isFile()) paths.push(describePath(path, home, 'file'));
    }
  }
  visit(resolve(expandPath(shared.書架, home)), true);
  return paths.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
}
