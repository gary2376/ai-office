import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { isAbsolute, posix } from 'node:path';

export type MapRow = { path: string; purpose: string; readFirst: string };

const MAX_ROWS = 30;
const MAX_BYTES = 256 * 1024;
// Private or generated folders are never listed, whatever the map says.
const DENIED_FIRST = new Set(['local', 'data', 'dist', 'build', 'out', 'coverage']);
const DENIED_ANY = new Set(['node_modules', '.git', '.ssh', 'secrets']);

const MAX_ROWS_PARSED = 200;
const MAX_LINE = 500;

/** Reads the `## 專案地圖` section: lines of "- `path` — purpose — what to read it for". Fenced examples are ignored. */
export function parseProjectMap(markdown: string): MapRow[] {
  const rows: MapRow[] = [];
  let inMap = false;
  let fence = '';
  for (const line of markdown.split(/\r?\n/)) {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker) {
      // A fence closes only with the same character and at least as many of them.
      if (!fence) fence = marker;
      else if (marker[0] === fence[0] && marker.length >= fence.length) fence = '';
      continue;
    }
    if (fence) continue;
    if (!inMap) { inMap = /^##\s+專案地圖\s*$/.test(line); continue; }
    if (/^#{1,2}\s/.test(line)) break;
    if (line.length > MAX_LINE) continue;
    const match = /^[-*]\s+`([^`]+)`\s*[—–-]{1,2}\s*(.+)$/u.exec(line.trim());
    if (!match) continue;
    const [purpose = '', ...rest] = match[2]!.split(' — ');
    rows.push({ path: match[1]!, purpose: clean(purpose), readFirst: clean(rest.join(' — ')) });
    if (rows.length === MAX_ROWS_PARSED) break;
  }
  return rows;
}

function clean(text: string): string {
  return text.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, '').trim();
}

/** Relative project path to show, or undefined when it is absolute, escapes the project or points at a denied place. */
export function mapPath(raw: string): string | undefined {
  if (/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(raw) || isAbsolute(raw) || raw.startsWith('~')) return;
  const path = posix.normalize(raw).replace(/\/+$/, '');
  if (!path || path === '.' || path === '..' || path.startsWith('../')) return;
  const segments = path.toLowerCase().split('/');
  if (path === 'data/README.md') return path;
  if (DENIED_FIRST.has(segments[0]!) || segments.some((part) => DENIED_ANY.has(part))) return;
  if (segments.some((part) => part.startsWith('.env') && part !== '.env.example')) return;
  return path;
}

/** Reads at most MAX_BYTES of an already verified regular file. */
export function readProjectMap(agentsFile: string): MapRow[] {
  let fd: number | undefined;
  try {
    fd = openSync(agentsFile, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
    if (!fstatSync(fd).isFile()) return [];
    const buffer = Buffer.alloc(MAX_BYTES + 1);
    const size = readSync(fd, buffer, 0, buffer.length, 0);
    return size > MAX_BYTES ? [] : parseProjectMap(buffer.subarray(0, size).toString('utf8'));
  } catch {
    return [];
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
