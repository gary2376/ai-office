import { open } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { basename, dirname } from 'node:path';
import type { HistoryHit } from '../shared/types';
import { parseObject, redact, singleLine } from '../shared/tool-summary';
import { checkLocalFile, noFollowRead } from './local-file';
import { isSubagentTranscript, rosterFiles, typedPrompt } from './sessions';

const DAY = 24 * 60 * 60 * 1000;
const WINDOW_MS = 14 * DAY;
const MAX_FILES = 300;
const MAX_FILE_BYTES = 64 * 1024 * 1024;
const MAX_RESULTS = 50;
const EMPTY_QUERY_RESULTS = 30;
const PROMPT_CHARS = 300;
const SESSION_FILE = /^[A-Za-z0-9_-]{1,80}$/;

interface Prompt { at: number; text: string; cwd?: string }
interface FileHistory { sessionId: string; prompts: Prompt[] }

type Labels = ReadonlyMap<string, { name: string; project: string }>;

async function readPrompts(root: string, file: string, size: number, mtimeMs: number): Promise<FileHistory | undefined> {
  const checked = await checkLocalFile(root, file);
  if (!checked) return;
  const handle = await open(file, noFollowRead);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.ino !== checked.ino || stat.dev !== checked.dev ||
        stat.size !== size || stat.mtimeMs !== mtimeMs) return;
    const prompts: Prompt[] = [];
    let sessionId = basename(file, '.jsonl');
    let cwd: string | undefined;
    const lines = createInterface({ input: handle.createReadStream({ autoClose: false, end: size - 1 }), crlfDelay: Infinity });
    for await (const line of lines) {
      // Only user rows matter; skip the JSON parse of everything else (tool results are huge).
      if (!line.includes('"type":"user"')) continue;
      const row = parseObject(line);
      if (!row) continue;
      if (typeof row.cwd === 'string') cwd = row.cwd;
      if (typeof row.sessionId === 'string' && SESSION_FILE.test(row.sessionId)) sessionId = row.sessionId;
      const text = typedPrompt(row, PROMPT_CHARS);
      const at = typeof row.timestamp === 'string' ? Date.parse(row.timestamp) : NaN;
      if (text && Number.isFinite(at)) prompts.push({ at, text, ...(cwd ? { cwd } : {}) });
    }
    return { sessionId: SESSION_FILE.test(sessionId) ? sessionId : '', prompts };
  } finally {
    await handle.close();
  }
}

/** Searches what the user typed into Claude sessions over the last 14 days; local files only. */
export function createHistoryReader(clock: () => number = Date.now) {
  const cache = new Map<string, { size: number; mtimeMs: number; history: FileHistory }>();

  return async function search(
    patterns: readonly string[], query: string, labels: Labels, employeeId: string,
  ): Promise<HistoryHit[]> {
    const now = clock();
    const candidates: { file: string; root: string; size: number; mtimeMs: number }[] = [];
    for await (const { file, root } of rosterFiles([...patterns])) {
      if (isSubagentTranscript(file)) continue;
      const stat = await checkLocalFile(root, file).catch(() => null);
      if (!stat || stat.mtimeMs < now - WINDOW_MS || stat.size > MAX_FILE_BYTES || !stat.size) continue;
      candidates.push({ file, root, size: stat.size, mtimeMs: stat.mtimeMs });
    }
    candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);

    const kept = new Set<string>();
    const seen = new Set<string>();
    const hits: HistoryHit[] = [];
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
    for (const { file, root, size, mtimeMs } of candidates.slice(0, MAX_FILES)) {
      const cached = cache.get(file);
      const history = cached?.size === size && cached.mtimeMs === mtimeMs
        ? cached.history : await readPrompts(root, file, size, mtimeMs).catch(() => undefined);
      if (!history) continue;
      cache.set(file, { size, mtimeMs, history });
      kept.add(file);
      const label = labels.get(history.sessionId);
      for (const { at, text, cwd } of history.prompts) {
        if (at < now - WINDOW_MS || at > now + 60_000) continue;
        // A resumed conversation copies earlier prompts into a new transcript; show each once.
        const key = `${at}\0${text}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const project = redact(singleLine(label?.project || (cwd ? basename(cwd.replaceAll('\\', '/')) : basename(dirname(file)))));
        const name = redact(singleLine(label?.name || ''));
        const haystack = `${text} ${project} ${name}`.toLowerCase();
        if (terms.every((term) => haystack.includes(term))) {
          hits.push({ employeeId, sessionId: history.sessionId, name, project, at, text });
        }
      }
    }
    for (const file of cache.keys()) if (!kept.has(file)) cache.delete(file);
    hits.sort((a, b) => b.at - a.at);
    return hits.slice(0, terms.length ? MAX_RESULTS : EMPTY_QUERY_RESULTS);
  };
}
