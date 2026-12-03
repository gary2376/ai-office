import type { Stats } from 'node:fs';
import { dirname, extname, basename, isAbsolute, join, relative, sep } from 'node:path';
import type { PathEntry } from '../shared/types';

interface FsDeps {
  lstat(path: string): Stats;
  realpath(path: string): string;
}

const textExtensions = new Set(['.md', '.markdown', '.txt', '.json', '.jsonl', '.toml', '.yaml', '.yml', '.csv']);
const packageExtensions = new Set(['.app', '.bundle', '.pkg']);

function contains(root: string, path: string): boolean {
  const child = relative(root, path);
  return child !== '..' && !child.startsWith(`..${sep}`) && !isAbsolute(child);
}

function canonicalRoot(root: string, fs: FsDeps): string {
  if (!fs.lstat(root).isSymbolicLink()) return fs.realpath(root);
  // A configured symlink must not grant itself access to its own destination.
  return join(fs.realpath(dirname(root)), basename(root));
}

export function decideOpenAction(path: string, roots: readonly string[], fs: FsDeps): {
  action: 'open' | 'reveal';
  path: string;
} {
  const source = fs.lstat(path);
  const canonical = fs.realpath(path);
  const permitted = roots.some((root) => {
    try {
      return contains(root, path) && contains(canonicalRoot(root, fs), canonical);
    } catch {
      return false;
    }
  });
  if (!permitted) throw new Error('路徑指向授權根目錄之外');

  const target = source.isSymbolicLink() ? fs.lstat(canonical) : source;
  if (!target.isDirectory() && !target.isFile()) throw new Error('只允許開啟一般檔案或資料夾');
  const textFile = [path, canonical].every((name) => {
    const parts = name.toLowerCase().split(sep);
    return textExtensions.has(extname(name.toLowerCase())) &&
      !parts.some((part) => packageExtensions.has(extname(part)));
  });
  const action = target.isFile() && textFile && (target.mode & 0o111) === 0 ? 'open' : 'reveal';
  return { action, path: canonical };
}

const MAX_AUTHORIZED_PATHS = 5000;

export function createOpenAuthorization(fs: FsDeps) {
  let allowed = new Map<string, { canonical: string; roots: readonly string[] }>();
  return {
    clear() { allowed.clear(); },
    publish(
      entries: PathEntry[],
      roots: readonly string[],
      entryRoots?: ReadonlyMap<PathEntry, readonly string[]>,
    ): PathEntry[] {
      allowed = new Map();
      return entries.slice(0, MAX_AUTHORIZED_PATHS).map((entry) => {
        if (!entry.exists) return entry;
        try {
          const scopedRoots = entryRoots ? entryRoots.get(entry) ?? [] : roots;
          allowed.set(entry.path, { canonical: fs.realpath(entry.path), roots: scopedRoots });
          return entry;
        } catch (error) {
          const code = (error as NodeJS.ErrnoException)?.code;
          const missing = code === 'ENOENT' || code === 'ENOTDIR';
          return {
            ...entry,
            exists: false,
            kind: 'missing',
            label: missing ? entry.label : `${entry.label}（讀取失敗）`,
          };
        }
      });
    },
    decide(path: string) {
      const entry = allowed.get(path);
      if (!entry) throw new Error('只能開啟目前書架或鐵櫃清單中的路徑');
      const action = decideOpenAction(path, entry.roots, fs);
      if (entry.canonical !== action.path) throw new Error('路徑已變更，請重新開啟清單');
      return action;
    },
  };
}
