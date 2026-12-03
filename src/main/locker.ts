import { lstatSync, opendirSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import type { LockerResult, PathEntry, RosterFile, Session } from '../shared/types';
import { decideOpenAction } from './open-policy';
import { mapPath, readProjectMap } from './project-map';
import { describePath, expandPath, resolveEntries, ruleGlobRoot } from './roster';
import { assignSeats, sessionKind, validateResumeCwd } from './sessions';

const PROJECT_RULES = ['AGENTS.md', 'CLAUDE.md', 'CONTRIBUTING.md'];
const EMPTY_LOCKER = '這個座位目前沒有 session';
const fs = { lstat: lstatSync, realpath: realpathSync };

export function encodeClaudeProjectDirectory(cwd: string): string {
  return cwd.replaceAll(/[/.]/g, '-');
}

function projectFile(root: string, name: string, displayRoot: string, home: string): PathEntry | undefined {
  const path = join(root, name);
  try {
    if (realpathSync(root) !== root) return;
    const action = decideOpenAction(path, [root], fs);
    if (!lstatSync(action.path).isFile()) return;
    const entry = describePath(join(displayRoot, name), home, 'file');
    // Outside the home directory, show the filename without exposing the working directory.
    return { ...entry, path, label: entry.label.startsWith('~/') ? entry.label : name };
  } catch {
    // Missing files and links that escape the project root are omitted.
  }
}

/** Entries for the folders and files the project's own map points at (docs, evals, models …). */
function projectMapEntries(cwd: string): PathEntry[] {
  const entries: PathEntry[] = [];
  const seen = new Set<string>();
  try {
    if (realpathSync(cwd) !== cwd) return [];
    const real = realpathSync(cwd);
    // The map file itself must be a regular file inside the project and not lead into a private folder.
    const source = decideOpenAction(join(cwd, 'AGENTS.md'), [cwd], fs);
    if (!lstatSync(source.path).isFile() || !mapPath(relative(real, source.path))) return [];
    for (const row of readProjectMap(source.path)) {
      if (entries.length >= 30) break;
      const rel = mapPath(row.path);
      if (!rel || seen.has(rel)) continue;
      try {
        const action = decideOpenAction(join(cwd, rel), [cwd], fs);
        // A link inside the project must not lead into a private folder.
        if (!mapPath(relative(real, action.path))) continue;
        const kind = lstatSync(action.path).isDirectory() ? 'dir' : 'file';
        seen.add(rel);
        const purpose = Array.from(row.purpose).slice(0, 40).join('');
        entries.push({ path: action.path, kind, exists: true, label: `${rel}${kind === 'dir' ? '/' : ''}${purpose ? ` — ${purpose}` : ''}` });
      } catch {
        // Entries that are missing or leave the project are left out.
      }
    }
  } catch {
    return [];
  }
  return entries;
}

function memoryFiles(root: string): string[] {
  try {
    if (realpathSync(root) !== root) return [];
    const directory = opendirSync(root);
    try {
      const names: string[] = [];
      for (let scanned = 0; scanned < 5000; scanned++) {
        const entry = directory.readSync();
        if (!entry) break;
        if ((entry.isFile() || entry.isSymbolicLink()) && entry.name !== '.DS_Store') names.push(entry.name);
      }
      return names.sort();
    } finally {
      directory.closeSync();
    }
  } catch {
    return [];
  }
}

async function verifiedMemoryRoot(memory: string, home: string): Promise<string | undefined> {
  const verified = await validateResumeCwd(memory, home);
  try {
    // An encoded project folder must not redirect to another project's memory.
    if (verified && verified === join(realpathSync(home), relative(home, memory))) return verified;
  } catch {
    // The home directory may become unavailable while reading the locker.
  }
}

export async function listSessionLocker(
  seat: unknown,
  roster: RosterFile,
  sessions: readonly Session[],
  home = homedir(),
): Promise<{
  locker: LockerResult;
  roots: readonly string[];
  entryRoots: ReadonlyMap<PathEntry, readonly string[]>;
}> {
  if (typeof seat !== 'number' || !Number.isInteger(seat) || seat < 1 || seat > 6) {
    throw new Error('座位必須是 1 至 6 的整數');
  }
  const session = assignSeats(sessions, 6).desks[seat - 1];
  const entries: PathEntry[] = [];
  const roots: string[] = [];
  const entryRoots = new Map<PathEntry, readonly string[]>();
  const locker: LockerResult = { entries };
  const result = { locker, roots, entryRoots };
  const employee = session
    ? roster.員工.find((entry) => entry.id === session.employeeId)
    : roster.員工.find((entry) => entry.座位 === seat && entry.id !== null);
  if (!session && !employee) {
    locker.note = EMPTY_LOCKER;
    return result;
  }
  locker.employeeName = employee?.名稱 ?? employee?.id ?? session?.employeeId;

  function include(group: NonNullable<PathEntry['group']>, groupEntries: PathEntry[], groupRoots: string[]) {
    roots.push(...groupRoots);
    for (const entry of groupEntries) {
      const grouped = { ...entry, group };
      entries.push(grouped);
      entryRoots.set(grouped, groupRoots);
    }
  }

  if (session) {
    locker.sessionName = session.name;
    const recordedCwd = session.cwd;
    const cwd = await validateResumeCwd(recordedCwd, home);
    if (cwd && recordedCwd) {
      const rules = PROJECT_RULES.map((name) => projectFile(cwd, name, recordedCwd, home))
        .filter((entry) => entry !== undefined);
      include('project-rules', rules, [cwd]);
      const mapped = projectMapEntries(cwd);
      if (mapped.length) include('project-map', mapped, [cwd]);
      if (employee && sessionKind(employee) === 'claude') {
        const memory = join(home, '.claude/projects', encodeClaudeProjectDirectory(recordedCwd), 'memory');
        const verifiedMemory = await verifiedMemoryRoot(memory, home);
        if (verifiedMemory) {
          const files = memoryFiles(verifiedMemory).map((name) => projectFile(verifiedMemory, name, memory, home))
            .filter((entry) => entry !== undefined);
          include('project-memory', files, [verifiedMemory]);
        }
      }
    } else {
      locker.note = '工作目錄未通過驗證，僅顯示員工私人規則';
    }
  }

  const patterns = employee?.私人規則 ?? [];
  const personal = resolveEntries(patterns, { home });
  const personalRoots = patterns.map((pattern) => {
    const path = resolve(expandPath(pattern, home));
    if (pattern.includes('*')) return ruleGlobRoot(path);
    return personal.some((entry) => entry.path === path && entry.kind === 'dir') ? path : dirname(path);
  });
  include('personal-rules', personal, personalRoots);
  return result;
}
