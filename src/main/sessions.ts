import { execFile } from 'node:child_process';
import { constants, type Stats } from 'node:fs';
import { access, glob, open, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import { limit, parseObject, record, redact, singleLine } from '../shared/tool-summary';
import type { ForkResult, ResumeResult, RosterFile, SeatConfig, Session } from '../shared/types';
import { codexQuotaAt, quotaAction } from '../shared/quota';
import { hasResumedWaiting, isPersistentStatus } from '../shared/waiting';
export { assignSeats } from '../shared/seats';

import { readSessionStatuses } from './doing';
import { checkLocalDirectory, checkLocalFile, noFollowRead } from './local-file';
import { expandPath, ruleGlobRoot } from './roster';

type SessionKind = 'claude' | 'codex';

const DAY_MS = 24 * 60 * 60 * 1000;
const ACTIVE_MS = 60_000;
const TRANSCRIPT_BYTES = 256 * 1024;
const INDEX_BYTES = 4 * 1024 * 1024;
// Unnamed sessions are only listed for a day; sessions the user named (custom-title) stay listed for 14 days.
const NAMED_SESSION_MS = 14 * DAY_MS;
const TRANSCRIPT_LIMIT = 60;
const SESSION_ID = /^[A-Za-z0-9_-]{1,80}$/;
const utf8 = new TextDecoder('utf-8', { fatal: true });
const execFileAsync = promisify(execFile);

export function sessionKind(seat: SeatConfig): SessionKind | undefined {
  return [seat.id, ...(seat.偵測?.行程 ?? [])]
    .find((name): name is SessionKind => name === 'claude' || name === 'codex');
}

function displayText(value: string): string {
  return limit(redact(singleLine(value)), 30);
}

function promptText(value: string, max = 40): string {
  return limit(redact(singleLine(value)), max);
}

/** Text a person typed in a Claude user row; tool results, command wrappers and injected reminders are skipped. */
/** Tokens the model read on this assistant turn (new input plus cached context), i.e. the conversation's size. */
export function contextSize(row: Record<string, unknown>): number | undefined {
  if (row.type !== 'assistant' || row.isSidechain === true) return;
  const usage = record(record(row.message)?.usage);
  if (!usage) return;
  const parts = [usage.input_tokens, usage.cache_read_input_tokens, usage.cache_creation_input_tokens]
    .map((value) => (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0));
  const total = parts[0] + parts[1] + parts[2];
  return total > 0 ? total : undefined;
}

export function typedPrompt(row: Record<string, unknown>, max = 40): string | undefined {
  if (row.type !== 'user' || row.isMeta === true || row.isSidechain === true) return;
  const content = record(row.message)?.content;
  const parts = typeof content === 'string' ? [content]
    : Array.isArray(content) ? content.flatMap((item) => {
      const entry = record(item);
      return entry?.type === 'text' && typeof entry.text === 'string' ? [entry.text] : [];
    }) : [];
  const text = parts.map((part) => part.trim()).find((part) =>
    part && !part.startsWith('<') && !part.startsWith('Caveat:') && !part.startsWith('[Request interrupted'));
  return text ? promptText(text, max) || undefined : undefined;
}

function recordCwd(value: unknown): string | undefined {
  return typeof value === 'string' && isAbsolute(value) && !value.includes('\0') ? value : undefined;
}

function activityState(now: number, mtimeMs: number): Session['state'] {
  return mtimeMs <= now + 5000 && now - mtimeMs <= ACTIVE_MS ? 'working' : 'idle';
}

function byActivity(a: Session, b: Session): number {
  return b.lastActivityMs - a.lastActivityMs;
}

async function readJsonl(root: string, file: string, maxBytes: number, from: 'head' | 'tail' = 'tail') {
  try {
    const checked = await checkLocalFile(root, file);
    if (!checked) return [];
    const handle = await open(file, noFollowRead);
    try {
      const stats = await handle.stat();
      if (!stats.isFile() || stats.ino !== checked.ino || stats.dev !== checked.dev) return [];
      const length = Math.min(stats.size, maxBytes);
      const start = from === 'tail' ? stats.size - length : 0;
      const buffer = Buffer.alloc(length);
      let read = 0;
      while (read < length) {
        const { bytesRead } = await handle.read(buffer, read, length - read, start + read);
        if (!bytesRead) break;
        read += bytesRead;
      }
      const bytes = buffer.subarray(0, read);
      const firstBreak = start > 0 ? bytes.indexOf(10) : -1;
      if (start > 0 && firstBreak === -1) return [];
      const rows: Record<string, unknown>[] = [];
      let offset = firstBreak + 1;
      while (offset < bytes.length) {
        const newline = bytes.indexOf(10, offset);
        if (newline === -1 && from === 'head' && stats.size > length) break;
        const end = newline === -1 ? bytes.length : newline;
        try {
          const row = parseObject(utf8.decode(bytes.subarray(offset, end)));
          if (row) rows.push(row);
        } catch {
          // Invalid UTF-8 affects only this line.
        }
        offset = end + 1;
      }
      return rows;
    } finally {
      await handle.close();
    }
  } catch {
    return [];
  }
}

interface Transcript {
  sessionId: string;
  file: string;
  root: string;
  mtimeMs: number;
}

export async function* rosterFiles(patterns: string[]) {
  for (const pattern of patterns) {
    const path = resolve(expandPath(pattern));
    const wildcard = pattern.includes('*');
    const root = wildcard ? ruleGlobRoot(path) : dirname(path);
    try {
      if (!await checkLocalDirectory(root)) continue;
      const matches = wildcard
        ? glob(relative(root, path), {
          cwd: root,
          withFileTypes: true,
          exclude: (entry) => entry.isSymbolicLink(),
        })
        : [path];
      for await (const entry of matches) {
        if (typeof entry !== 'string' && !entry.isFile()) continue;
        const file = typeof entry === 'string' ? entry : join(entry.parentPath, entry.name);
        if (file.endsWith('.jsonl')) yield { file, root };
      }
    } catch {
      // Continue with the other roster patterns when a directory is unavailable.
    }
  }
}

// Claude Code writes every sub-agent (Task tool) run as its own transcript, either `agent-<id>.jsonl` or under
// a `subagents/` folder. They are not sessions a user can resume, and each run would appear as a new agent.
export function isSubagentTranscript(file: string): boolean {
  return /(^|\/)agent-[^/]*\.jsonl$/.test(file) || /(^|\/)subagents(\/|$)/.test(file);
}

async function recentTranscripts(patterns: string[], now: number): Promise<Transcript[]> {
  const newest: Transcript[] = [];
  for await (const { file, root } of rosterFiles(patterns)) {
    if (isSubagentTranscript(file)) continue;
    const sessionId = basename(file, '.jsonl');
    if (!SESSION_ID.test(sessionId)) continue;
    const stats = await checkLocalFile(root, file).catch(() => null);
    if (!stats || stats.mtimeMs < now - NAMED_SESSION_MS) continue;
    const previous = newest.findIndex((item) => item.sessionId === sessionId);
    if (previous !== -1) {
      if (newest[previous].mtimeMs >= stats.mtimeMs) continue;
      newest.splice(previous, 1);
    }
    newest.push({ sessionId, file, root, mtimeMs: stats.mtimeMs });
    newest.sort((a, b) => b.mtimeMs - a.mtimeMs);
    if (newest.length > TRANSCRIPT_LIMIT) newest.pop();
  }
  return newest;
}

async function claudeSessions(employeeId: string, patterns: string[], now: number, statusDir: string) {
  const [statuses, transcripts] = await Promise.all([
    readSessionStatuses(statusDir, 'claude', now, Infinity),
    recentTranscripts(patterns, now),
  ]);
  const sessions = new Map<string, Session>();
  for (const status of statuses) {
    const sessionId = status.session;
    if (!sessionId || !SESSION_ID.test(sessionId)) continue;
    const cwd = recordCwd(status.cwd);
    sessions.set(sessionId, {
      employeeId, sessionId, name: status.名稱 ?? '', project: status.專案 ?? (cwd ? basename(cwd) : ''),
      state: status.狀態, lastActivityMs: Date.parse(status.更新時間), doing: status.正在做什麼,
      ...(status.等待原因 ? { waitingReason: status.等待原因 } : {}),
      ...(cwd ? { cwd } : {}),
    });
  }
  for (const { sessionId, file, root, mtimeMs } of transcripts) {
    const existing = sessions.get(sessionId);
    let title = '';
    let transcriptCwd: string | undefined;
    let resumedAt = -Infinity;
    let lastPrompt: string | undefined;
    let contextTokens: number | undefined;
    for (const row of await readJsonl(root, file, TRANSCRIPT_BYTES)) {
      lastPrompt = typedPrompt(row) ?? lastPrompt;
      contextTokens = contextSize(row) ?? contextTokens;
      if (row.type === 'custom-title' && typeof row.customTitle === 'string') title = row.customTitle;
      transcriptCwd = recordCwd(row.cwd) ?? transcriptCwd;
      if (existing?.state !== 'waiting' || (row.type !== 'user' && row.type !== 'assistant')) continue;
      const timestamp = typeof row.timestamp === 'string' ? Date.parse(row.timestamp) : mtimeMs;
      if (Number.isFinite(timestamp) && timestamp <= now + 5000) resumedAt = Math.max(resumedAt, timestamp);
    }
    // Older than a day: only keep it when the user gave it a name or a status file reports it.
    if (!existing && !title && mtimeMs < now - DAY_MS) continue;
    const cwd = existing?.cwd ?? transcriptCwd;
    const reported = existing?.state === 'waiting' && hasResumedWaiting(existing.lastActivityMs, resumedAt)
      ? undefined : existing;
    sessions.set(sessionId, {
      employeeId, sessionId,
      name: existing && singleLine(existing.name) ? existing.name : title,
      project: existing && singleLine(existing.project) ? existing.project : basename(cwd ?? dirname(file)),
      state: reported?.state ?? activityState(now, existing?.state === 'waiting' ? resumedAt : mtimeMs),
      lastActivityMs: isPersistentStatus(existing?.state)
        ? reported?.lastActivityMs ?? resumedAt
        : Math.max(existing?.lastActivityMs ?? mtimeMs, mtimeMs),
      ...(reported?.doing ? { doing: reported.doing } : {}),
      ...(reported?.waitingReason ? { waitingReason: reported.waitingReason } : {}),
      ...(lastPrompt ? { lastPrompt } : {}),
      ...(contextTokens ? { contextTokens } : {}),
      ...(cwd ? { cwd } : {}),
    });
  }
  return sessions.values();
}

function codexIndexPaths(patterns: string[]): Set<string> {
  const indexes = new Set<string>();
  for (const pattern of patterns) {
    const path = resolve(expandPath(pattern));
    if (basename(path) === 'session_index.jsonl') indexes.add(path);
    // A configured Codex sessions tree also identifies its data directory.
    let directory = pattern.includes('*') ? ruleGlobRoot(path) : dirname(path);
    while (dirname(directory) !== directory) {
      if (basename(directory) === 'sessions' && basename(dirname(directory)) === '.codex') {
        indexes.add(join(dirname(directory), 'session_index.jsonl'));
        break;
      }
      directory = dirname(directory);
    }
  }
  return indexes;
}

async function codexSessions(employeeId: string, patterns: string[], now: number, statusDir: string) {
  const statuses = readSessionStatuses(statusDir, 'codex', now, Infinity, true);
  const quotaCandidates = new Map<string, { session: Session; turnId?: string }>();
  const sessions = new Map<string, Session>();
  for (const file of codexIndexPaths(patterns)) {
    for (const row of await readJsonl(dirname(file), file, INDEX_BYTES)) {
      const { id, thread_name, updated_at } = row;
      if (typeof id !== 'string' || !SESSION_ID.test(id) || typeof updated_at !== 'string') continue;
      const lastActivityMs = Date.parse(updated_at);
      const lifetime = typeof thread_name === 'string' && singleLine(thread_name) ? NAMED_SESSION_MS : DAY_MS;
      if (!Number.isFinite(lastActivityMs) || lastActivityMs > now || lastActivityMs < now - lifetime) continue;
      const previous = sessions.get(id);
      if (previous && previous.lastActivityMs > lastActivityMs) continue;
      const cwd = recordCwd(row.cwd);
      sessions.set(id, {
        employeeId, sessionId: id, name: typeof thread_name === 'string' ? thread_name : '',
        project: cwd ? basename(cwd) : '', state: activityState(now, lastActivityMs), lastActivityMs,
        ...(cwd ? { cwd } : {}),
      });
    }
  }
  for (const status of await statuses) {
    const sessionId = status.session;
    if (!sessionId || !SESSION_ID.test(sessionId)) continue;
    const indexed = sessions.get(sessionId);
    const cwd = recordCwd(status.cwd) ?? indexed?.cwd;
    if (status.狀態 === 'waiting' && indexed &&
        hasResumedWaiting(Date.parse(status.更新時間), indexed.lastActivityMs)) {
      sessions.set(sessionId, { ...indexed, ...(cwd ? { cwd } : {}) });
      continue;
    }
    const reported: Session = {
      employeeId, sessionId, name: status.名稱 || indexed?.name || '',
      project: status.專案 || indexed?.project || (cwd ? basename(cwd) : ''),
      state: status.狀態, lastActivityMs: Date.parse(status.更新時間), doing: status.正在做什麼,
      ...(status.等待原因 ? { waitingReason: status.等待原因 } : {}),
      ...(cwd ? { cwd } : {}),
    };
    if (reported.state === 'working' || reported.state === 'done') {
      quotaCandidates.set(sessionId, { session: reported, turnId: status.turnId });
      if (reported.state === 'working' && now - reported.lastActivityMs > ACTIVE_MS) continue;
    }
    sessions.set(sessionId, reported);
  }
  const missingCwd = new Set([...sessions.values()].filter((item) => !item.cwd).map((item) => item.sessionId));
  if (missingCwd.size || quotaCandidates.size) {
    for await (const { file, root } of rosterFiles(patterns)) {
      // Codex rollout filenames include the thread ID after the timestamp.
      const id = /^rollout-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-(.+)\.jsonl$/.exec(basename(file))?.[1];
      if (!id) continue;
      const candidate = quotaCandidates.get(id);
      if (candidate) {
        const { session, turnId } = candidate;
        const errorAt = codexQuotaAt(await readJsonl(root, file, 64 * 1024), now, turnId);
        const earliest = session.lastActivityMs - (session.state === 'done' && turnId ? 5000 : 0);
        const previous = sessions.get(id);
        if (errorAt !== undefined && errorAt >= earliest &&
            (previous?.state !== 'overloaded' || errorAt > previous.lastActivityMs)) {
          const cwd = previous?.cwd ?? session.cwd;
          sessions.set(id, { ...session, state: 'overloaded', doing: quotaAction, lastActivityMs: errorAt,
            ...(cwd ? { cwd, project: session.project || basename(cwd) } : {}) });
          if (!cwd) missingCwd.add(id);
        }
      }
      if (!missingCwd.has(id)) continue;
      for (const row of await readJsonl(root, file, 64 * 1024, 'head')) {
        if (row.type !== 'session_meta') continue;
        const payload = record(row.payload);
        const cwd = recordCwd(payload?.cwd);
        const session = sessions.get(id);
        if (payload?.id !== id || !cwd || !session) continue;
        sessions.set(id, { ...session, cwd, project: session.project || basename(cwd) });
        missingCwd.delete(id);
        break;
      }
      if (!missingCwd.size && !quotaCandidates.size) break;
    }
  }
  return sessions.values();
}

const STATE_RANK: Record<Session['state'], number> = { waiting: 4, overloaded: 3, working: 2, done: 1, idle: 0 };

// A resumed background session may receive a new ID. An explicit outcome makes the event
// chronology authoritative for that conversation. Legacy combinations retain their state priority.
export function dedupeSameConversation(sessions: readonly Session[]): Session[] {
  const groups = new Map<string, Session[]>();
  const kept: Session[] = [];
  for (const session of sessions) {
    if (session.name.startsWith('未命名 ')) { kept.push(session); continue; }
    const key = JSON.stringify([session.employeeId, session.project, session.name]);
    const group = groups.get(key);
    if (group) group.push(session);
    else groups.set(key, [session]);
  }
  for (const group of groups.values()) {
    const hasOutcome = group.some(({ state }) => state === 'done' || state === 'overloaded');
    group.sort((a, b) => {
      const byState = STATE_RANK[b.state] - STATE_RANK[a.state];
      return hasOutcome ? byActivity(a, b) || byState : byState || byActivity(a, b);
    });
    kept.push(group[0]);
  }
  return kept;
}

export async function discoverSessions(
  roster: RosterFile,
  now = Date.now(),
  statusDir = resolve(expandPath(roster.共用.書架), '辦公室', '狀態'),
): Promise<Session[]> {
  const sessions = new Map<string, Session>();
  // Claude's status-backed results take priority if providers report the same ID.
  for (const kind of ['claude', 'codex'] as const) {
    const employee = roster.員工.find((seat) => seat.id !== null && sessionKind(seat) === kind);
    if (employee?.id == null) continue;
    const patterns = employee.偵測?.活動紀錄 ?? [];
    const found = kind === 'claude'
      ? await claudeSessions(employee.id, patterns, now, statusDir)
      : await codexSessions(employee.id, patterns, now, statusDir);
    for (const session of found) {
      if (sessions.has(session.sessionId)) continue;
      sessions.set(session.sessionId, {
        ...session,
        name: displayText(session.name) || `未命名 ${session.sessionId.slice(0, 6)}`,
        project: displayText(session.project),
      });
    }
  }
  return dedupeSameConversation([...sessions.values()]).sort(byActivity);
}

export function createSessionCache(load: () => Promise<Session[]>, clock = Date.now) {
  let pending: Promise<Session[]> | undefined;
  let cached: { sessions: Session[]; expiresAt: number } | undefined;
  let revision = 0;
  function getSessions(): Promise<Session[]> {
    if (cached && clock() < cached.expiresAt) return Promise.resolve(cached.sessions);
    const requested = revision;
    return pending ??= load().then((sessions) => {
      if (requested !== revision) return getSessions();
      cached = { sessions, expiresAt: clock() + 3000 };
      return sessions;
    }, (error: unknown) => {
      if (requested !== revision) return getSessions();
      throw error;
    }).finally(() => {
      if (requested === revision) pending = undefined;
    });
  }
  return Object.assign(getSessions, {
    invalidate() {
      revision++;
      pending = undefined;
      cached = undefined;
    },
  });
}

type CliPathDeps = {
  home: string;
  stat(path: string): Promise<Stats>;
  access(path: string, mode: number): Promise<void>;
};

export async function resolveCliPath(name: SessionKind, deps: CliPathDeps): Promise<string> {
  for (const directory of [
    join(deps.home, '.local/bin'),
    join(deps.home, '.claude/local'),
    join(deps.home, '.npm-global/bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    join(deps.home, '.local/lib/node_modules/.bin'),
  ]) {
    const candidate = join(directory, name);
    try {
      if (!isAbsolute(candidate) || !(await deps.stat(candidate)).isFile()) continue;
      await deps.access(candidate, constants.X_OK);
      return candidate;
    } catch {
      // Unavailable candidates do not prevent checking the next trusted directory.
    }
  }
  throw new Error(`找不到 ${name} 執行檔`);
}

function isWithin(root: string, path: string): boolean {
  const child = relative(root, path);
  return child !== '..' && !child.startsWith('../') && !isAbsolute(child);
}

async function checkResumeDirectory(cwd: string, root: string): Promise<string | undefined> {
  try {
    if (!isWithin(root, cwd)) return;
    const canonical = await realpath(cwd);
    if (!isWithin(await realpath(root), canonical)) return;
    const info = await stat(canonical);
    // Check the working directory itself. A macOS volume may mount group-writable.
    if (info.isDirectory() && info.uid === process.getuid?.() && (info.mode & 0o022) === 0) return canonical;
  } catch {
    // An unavailable directory cannot be used for resume.
  }
}

export async function validateResumeCwd(value: unknown, home: string): Promise<string | undefined> {
  const cwd = recordCwd(value);
  if (!cwd) return;
  return await checkResumeDirectory(cwd, home) ??
    (relative('/Volumes', cwd) ? await checkResumeDirectory(cwd, '/Volumes') : undefined);
}

export function shellQuote(value: string): string {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

export const SCREEN = '/usr/bin/screen';

export function buildResumeCommand(
  kind: SessionKind, cliPath: string, cwd: string, sessionId: string, screen = SCREEN,
): string {
  if (!SESSION_ID.test(sessionId)) throw new Error('Session ID 格式不符');
  if (!isAbsolute(cliPath)) throw new Error('執行檔路徑格式不符');
  if (kind === 'claude') {
    // Foreground `claude --resume` dies with the Terminal window (SIGHUP). Resume it as a background
    // session instead and only attach the Terminal as a viewer, so closing the window keeps it running.
    if (sessionId.startsWith('-')) throw new Error('Session ID 格式不符');
    const script = [
      `cd ${shellQuote(cwd)} || exit 1`,
      `cli=${shellQuote(cliPath)}`,
      `sid=${shellQuote(sessionId)}`,
      // `--bg --resume` may start the job under a NEW id, so state.json cannot always be matched back to the
      // conversation. Remember sid -> job after starting it; otherwise every click would create another agent.
      'map="${XDG_STATE_HOME:-$HOME/.local/state}/ai-office/resume-jobs"',
      'find_job() {',
      '  local f j',
      '  if [ -f "$map" ]; then',
      '    j=$(awk -v s="$sid" \'$1==s {j=$2} END {print j}\' "$map")',
      '    if [[ "$j" =~ ^[0-9a-f]{8}$ ]] && [ -f "$HOME/.claude/jobs/$j/state.json" ]; then print -r -- "$j"; return; fi',
      '  fi',
      // Jobs stay attachable after they finish, so reuse the newest one that names this conversation.
      '  for f in "$HOME"/.claude/jobs/*/state.json(N.om); do',
      '    if grep -qE "\\"(sessionId|resumeSessionId)\\": *\\"$sid\\"" "$f"; then print -r -- "${${f:h}:t}"; return; fi',
      '  done',
      '}',
      'job=$(find_job)',
      'if [ -z "$job" ]; then',
      // If the background start fails (e.g. untrusted workspace) stop here and keep the message visible.
      '  out=$("$cli" --bg --resume "$sid" 2>&1) || { print -r -- "$out"; echo "背景接續失敗，請在此資料夾先用 claude 開啟一次並信任工作區。"; read -k 1; exit 1; }',
      '  print -r -- "$out"',
      '  job=$(print -r -- "$out" | sed -n \'s/^[[:space:]]*claude attach \\([0-9a-f]\\{8\\}\\).*/\\1/p\' | head -1)',
      '  [[ "$job" =~ ^[0-9a-f]{8}$ ]] || job=$(find_job)',
      '  if [[ "$job" =~ ^[0-9a-f]{8}$ ]]; then mkdir -p "${map:h}" && print -r -- "$sid $job" >> "$map"; fi',
      'fi',
      '[[ "$job" =~ ^[0-9a-f]{8}$ ]] || { echo "找不到對應的背景工作。"; read -k 1; exit 1; }',
      '"$cli" attach "$job"',
    ].join('\n');
    return `/bin/zsh -f -c ${shellQuote(script)}`;
  }
  // Codex has no background mode, so keep it in a detached `screen` (built into macOS) that Terminal attaches to;
  // closing the window then only detaches. A session that is already running is attached again, not duplicated.
  const script = [
    'cd -- "$1" || exit 1',
    'name="ai-office-codex-$(print -r -- "$3" | cut -c1-8)"',
    'if ! "$4" -ls 2>/dev/null | grep -q "[.]${name}[[:space:]]"; then',
    `  "$4" -dmS "$name" "$2" resume ${sessionId.startsWith('-') ? '-- ' : ''}"$3" || { echo "無法啟動 Codex。"; read -k 1; exit 1; }`,
    'fi',
    'echo "（關閉此視窗不會中止；之後可用 screen -x $name 回來）"',
    '"$4" -x "$name" || { echo "Codex 已結束或無法開啟。"; read -k 1; }',
  ].join('\n');
  return `/bin/zsh -f -c ${[script, 'ai-office', cwd, cliPath, sessionId, screen].map(shellQuote).join(' ')}`;
}

const invalidLaunchPath = /[\p{Cc}\u2028\u2029]/u;

export function buildForkArgv(kind: SessionKind, cliPath: string, sessionId: string): string[] {
  if (!SESSION_ID.test(sessionId) || sessionId.startsWith('-')) throw new Error('Session ID 格式不符');
  if (!isAbsolute(cliPath) || invalidLaunchPath.test(cliPath)) throw new Error('執行檔路徑格式不符');
  return kind === 'claude'
    ? [cliPath, '--resume', sessionId, '--fork-session']
    : [cliPath, 'fork', sessionId];
}

export function buildForkCommand(kind: SessionKind, cliPath: string, cwd: string, sessionId: string): string {
  if (!isAbsolute(cwd) || invalidLaunchPath.test(cwd)) throw new Error('工作目錄格式不符');
  const script = 'cd -- "$1" && shift && exec "$@"';
  return ['/bin/zsh', '-f', '-c', script, 'ai-office', cwd, ...buildForkArgv(kind, cliPath, sessionId)]
    .map(shellQuote).join(' ');
}

export function buildOsascript(command: string): string {
  const expression = command.split(/([\r\n])/).map((part) => {
    if (part === '\n') return 'linefeed';
    if (part === '\r') return 'return';
    return '"' + part.replaceAll('\\', '\\\\').replaceAll('"', '\\"') + '"';
  }).join(' & ');
  // A cold start opens Terminal's default window first; reuse it instead of opening a second one.
  return [
    'tell application "Terminal"',
    '  set wasRunning to (application "Terminal" is running)',
    '  if wasRunning then',
    `    do script (${expression})`,
    '  else',
    '    activate',
    '    repeat 50 times',
    '      if (count of windows) > 0 then exit repeat',
    '      delay 0.1',
    '    end repeat',
    '    if (count of windows) > 0 then',
    `      do script (${expression}) in window 1`,
    '    else',
    `      do script (${expression})`,
    '    end if',
    '  end if',
    '  activate',
    'end tell',
  ].join('\n');
}

const RESUME_DEDUPE_MS = 8000;

/** Share pending and recent successful launches. Failed launches can be retried immediately. */
export function createResumeDeduper<Result = ResumeResult>(clock: () => number = Date.now) {
  const recent = new Map<string, { result: Promise<Result>; until: number }>();
  return (key: string, launch: () => Promise<Result>): Promise<Result> => {
    const now = clock();
    for (const [id, entry] of recent) if (now >= entry.until) recent.delete(id);
    const existing = recent.get(key);
    if (existing) return existing.result;
    const entry = {
      until: Infinity,
      result: Promise.resolve().then(launch).then((result) => {
        entry.until = now + RESUME_DEDUPE_MS;
        return result;
      }, (error: unknown) => {
        recent.delete(key);
        throw error;
      }),
    };
    recent.set(key, entry);
    return entry.result;
  };
}

function findLaunchSession(
  roster: RosterFile,
  sessions: readonly Session[],
  employeeId: unknown,
  sessionId: unknown,
) {
  const employee = typeof employeeId === 'string' && roster.員工.find((seat) => seat.id === employeeId);
  if (!employee) throw new Error('找不到名冊中的員工');
  if (typeof sessionId !== 'string' || !SESSION_ID.test(sessionId)) throw new Error('Session ID 格式不符');
  const session = sessions.find((item) => item.employeeId === employeeId && item.sessionId === sessionId);
  const kind = sessionKind(employee);
  if (!session || !kind) throw new Error('找不到最近列出的 Session');
  return { session, kind, sessionId };
}

interface LaunchOptions {
  smoke?: boolean;
  home?: string;
  execute?: (script: string) => Promise<void>;
}

async function sendToTerminal(script: string): Promise<void> {
  await execFileAsync('/usr/bin/osascript', ['-e', script]);
}

export async function resumeSession(
  roster: RosterFile,
  sessions: readonly Session[],
  employeeId: unknown,
  sessionId: unknown,
  options: LaunchOptions = {},
): Promise<ResumeResult> {
  const launch = findLaunchSession(roster, sessions, employeeId, sessionId);
  if (process.env.AI_OFFICE_SMOKE === '1' || options.smoke) {
    console.info('已略過');
    return '已略過';
  }

  const home = options.home ?? homedir();
  const cliPath = await resolveCliPath(launch.kind, { home, stat, access });
  const directory = await validateResumeCwd(launch.session.cwd, home);
  const target = directory ?? await checkResumeDirectory(home, home);
  if (!target) throw new Error('無法使用家目錄接續');
  try {
    const script = buildOsascript(buildResumeCommand(launch.kind, cliPath, target, launch.sessionId));
    await (options.execute ?? sendToTerminal)(script);
  } catch {
    throw new Error('無法在終端機接續工作階段');
  }
  return directory ? '已在終端機開啟' : '已在終端機開啟（已改用家目錄）';
}

export async function forkSession(
  roster: RosterFile,
  sessions: readonly Session[],
  employeeId: unknown,
  sessionId: unknown,
  options: LaunchOptions & { authorize?: () => void; record?: (project: string) => void } = {},
): Promise<ForkResult> {
  const launch = findLaunchSession(roster, sessions, employeeId, sessionId);
  if (launch.sessionId.startsWith('-')) throw new Error('Session ID 格式不符');
  if (process.env.AI_OFFICE_SMOKE === '1' || options.smoke) return '已略過';

  const home = options.home ?? homedir();
  const cliPath = await resolveCliPath(launch.kind, { home, stat, access });
  // Refuse a supplied cwd that is no longer trusted. An unknown cwd can use the validated home.
  const cwd = await validateResumeCwd(launch.session.cwd ?? home, home);
  if (!cwd || invalidLaunchPath.test(cwd)) throw new Error('無法使用分支的工作目錄');
  const script = buildOsascript(buildForkCommand(launch.kind, cliPath, cwd, launch.sessionId));
  options.authorize?.();
  try {
    await (options.execute ?? sendToTerminal)(script);
  } catch {
    throw new Error('無法在終端機開啟分支');
  }
  options.record?.(launch.session.cwd ? basename(cwd) : '家目錄');
  return '已在終端機開啟分支';
}

export function createSessionAuthorization(clock = Date.now) {
  let listed: { sessions: readonly Session[]; expiresAt: number } | undefined;
  return {
    clear() { listed = undefined; },
    publish(sessions: readonly Session[]): Omit<Session, 'cwd'>[] {
      listed = { sessions, expiresAt: clock() + 10 * 60_000 };
      return sessions.map(({ cwd: _cwd, ...session }) => session);
    },
    get(): readonly Session[] {
      if (!listed || clock() >= listed.expiresAt) throw new Error('請重新整理工作階段清單後再接續');
      return listed.sessions;
    },
  };
}
