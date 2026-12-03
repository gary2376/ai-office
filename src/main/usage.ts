import { lstat, open, opendir } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { parseObject, record } from '../shared/tool-summary';
import { currentLimits, parseCodexRateLimits, parseLimitsFile, type ProviderLimits } from '../shared/limits';
import type { UsageProvider, UsageSnapshot, UsageTokens } from '../shared/usage';
import { checkLocalDirectory, checkLocalFile, noFollowRead } from './local-file';

const HOUR = 60 * 60 * 1000;
const WEEK = 7 * 24 * HOUR;
const MiB = 1024 * 1024;
const MAX_LINE_BYTES = 4 * MiB;
const providers = ['claude', 'codex'] as const;
const sessionIdPattern = /^[A-Za-z0-9_-]{1,80}$/;
const codexFilePattern = /^rollout-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-(.+)\.jsonl$/;
const tokenKeys = ['input', 'output', 'cacheRead', 'cacheWrite', 'total'] as const;

type UsageLabel = { sessionId: string; name: string; project: string; cwd?: string };
type UsageLabels = Partial<Record<UsageProvider, readonly UsageLabel[]>>;
type UsageRoots = Partial<Record<UsageProvider, string>>;

interface UsageEvent {
  key: string;
  at: number;
  tokens: UsageTokens;
}

interface CodexUsageEvent {
  at: number;
  last?: UsageTokens;
  cumulative?: UsageTokens;
}

interface FileUsage {
  sessionId: string;
  project: string;
  events: UsageEvent[];
  partial: boolean;
  limits?: ProviderLimits;
}

interface Candidate {
  file: string;
  root: string;
  provider: UsageProvider;
  size: number;
  mtimeMs: number;
}

function emptyTokens(): UsageTokens {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
}

function newBuckets() {
  return { today: emptyTokens(), fiveHours: emptyTokens(), sevenDays: emptyTokens() };
}

function count(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function parsedTokens(value: unknown, provider: UsageProvider): UsageTokens | undefined {
  const stats = record(value);
  if (!stats || !Object.values(stats).some((field) => count(field) !== undefined)) return;
  const cachedRead = count(stats[provider === 'claude' ? 'cache_read_input_tokens' : 'cached_input_tokens']) ?? 0;
  // Codex reports cached tokens inside input_tokens; split them out so the columns do not double count.
  const input = Math.max(0, (count(stats.input_tokens) ?? 0) - (provider === 'codex' ? cachedRead : 0));
  const output = count(stats.output_tokens) ?? 0;
  const cacheRead = cachedRead;
  const cacheWrite = count(stats[provider === 'claude' ? 'cache_creation_input_tokens' : 'cache_write_input_tokens']) ?? 0;
  const total = provider === 'claude' ? input + output + cacheRead + cacheWrite :
    count(stats.total_tokens) ?? (count(stats.input_tokens) ?? 0) + output;
  return { input, output, cacheRead, cacheWrite, total };
}

function difference(current: UsageTokens, previous: UsageTokens | undefined): UsageTokens {
  if (!previous || current.total < previous.total) return current;
  const result = emptyTokens();
  for (const key of tokenKeys) result[key] = Math.max(0, current[key] - previous[key]);
  return result;
}

function add(target: UsageTokens, source: UsageTokens): void {
  for (const key of tokenKeys) target[key] += source[key];
}

function projectFolder(value: unknown): string {
  return typeof value === 'string'
    ? basename(value.replaceAll('\\', '/')).replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, '').slice(0, 80)
    : '';
}

async function collectCandidates(
  root: string, provider: UsageProvider, cutoff: number, candidates: Candidate[],
): Promise<boolean> {
  let partial = false;
  async function walk(path: string): Promise<void> {
    try {
      if (!await checkLocalDirectory(path)) {
        partial = true;
        return;
      }
      for await (const entry of await opendir(path)) {
        const file = join(path, entry.name);
        if (entry.isSymbolicLink()) {
          // Symlinks are never followed; skipping one is a security choice, not a data gap worth a warning.
          continue;
        } else if (entry.isDirectory()) {
          await walk(file);
        } else if (entry.name.endsWith('.jsonl')) {
          const stat = await lstat(file).catch(() => undefined);
          if (!stat?.isFile()) partial = true;
          else if (stat.size && stat.mtimeMs >= cutoff) {
            candidates.push({ file, root, provider, size: stat.size, mtimeMs: stat.mtimeMs });
          }
        }
      }
    } catch (error) {
      // A provider that has never been used may not have created its transcript directory.
      if (path !== root || (error as NodeJS.ErrnoException).code !== 'ENOENT') partial = true;
    }
  }
  await walk(root);
  return partial;
}

async function readUsageFile(candidate: Candidate): Promise<FileUsage | undefined> {
  const { file, root, provider } = candidate;
  const checked = await checkLocalFile(root, file);
  if (!checked) return;
  const handle = await open(file, noFollowRead);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.ino !== checked.ino || stat.dev !== checked.dev ||
        stat.size !== candidate.size || stat.mtimeMs !== candidate.mtimeMs) return;

    let sessionId = (provider === 'claude' ? basename(file, '.jsonl') :
      codexFilePattern.exec(basename(file))?.[1]) ?? '';
    let project = '';
    const events = new Map<string, UsageEvent>();
    const codexEvents = new Map<string, CodexUsageEvent>();
    let ordinal = 0;
    let partial = false;
    let limits: ProviderLimits | undefined;

    function parseLine(line: Buffer): void {
      const row = parseObject(line.toString('utf8'));
      if (!row) return;
      const payload = record(row.payload);
      if (provider === 'codex' && row.type === 'session_meta' && payload) {
        if (typeof payload.id === 'string' && sessionIdPattern.test(payload.id)) sessionId = payload.id;
        project = projectFolder(payload.cwd) || project;
        return;
      }
      if (provider === 'claude') {
        if (typeof row.sessionId === 'string' && sessionIdPattern.test(row.sessionId)) sessionId = row.sessionId;
        project = projectFolder(row.cwd) || project;
      }
      const at = typeof row.timestamp === 'string' ? Date.parse(row.timestamp) : NaN;
      if (!Number.isFinite(at)) return;
      let key: string;
      let tokens: UsageTokens | undefined;
      if (provider === 'claude' && row.type === 'assistant') {
        const message = record(row.message);
        tokens = parsedTokens(message?.usage, provider);
        const request = typeof row.requestId === 'string' ? row.requestId : '';
        key = typeof message?.id === 'string' && message.id.length <= 160 && request.length <= 160
          ? JSON.stringify([message.id, request]) : `line:${++ordinal}`;
      } else if (provider === 'codex' && row.type === 'event_msg' && payload?.type === 'token_count') {
        const reported = parseCodexRateLimits(payload.rate_limits, at);
        if (reported && (!limits || reported.observedAt >= limits.observedAt)) limits = reported;
        const info = record(payload.info);
        const sequence = count(row.ordinal) ?? count(payload.ordinal);
        const cumulative = parsedTokens(info?.total_token_usage, provider);
        const last = parsedTokens(info?.last_token_usage, provider);
        if (!cumulative && !last) return;
        key = sequence === undefined ? JSON.stringify([at, cumulative, last]) : `event:${sequence}`;
        if (!codexEvents.has(key)) codexEvents.set(key, { at, cumulative, last });
        return;
      } else {
        return;
      }
      if (!tokens) return;
      events.set(key, { key, at: Math.min(events.get(key)?.at ?? at, at), tokens });
    }

    // Cap a single record independently of the file budget. Discard the rest of
    // an oversized line up to its newline so subsequent events stay readable.
    let chunks: Buffer[] = [];
    let bytes = 0;
    let lines = 0;
    let discarding = false;
    for await (const chunk of handle.createReadStream({ autoClose: false, end: candidate.size - 1 })) {
      let start = 0;
      while (start < chunk.length) {
        const newline = chunk.indexOf(10, start);
        const end = newline === -1 ? chunk.length : newline;
        const piece = chunk.subarray(start, end);
        if (!discarding) {
          bytes += piece.length;
          if (bytes > MAX_LINE_BYTES) {
            discarding = partial = true;
            chunks = [];
          } else {
            chunks.push(piece);
          }
        }
        if (newline === -1) break;
        if (!discarding) parseLine(chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, bytes));
        chunks = [];
        bytes = 0;
        discarding = false;
        start = newline + 1;
        if (++lines % 256 === 0) await setImmediate();
      }
    }
    if (!discarding && bytes) parseLine(Buffer.concat(chunks, bytes));
    let previous: UsageTokens | undefined;
    // Ordering before differencing prevents an out-of-order event from changing earlier totals.
    const ordered = [...codexEvents].sort((a, b) => a[1].at - b[1].at);
    for (const [key, { at, last, cumulative }] of ordered) {
      if (cumulative) {
        const delta = difference(cumulative, previous);
        previous = cumulative;
        // Repeated cumulative reports can carry the previous response's last usage.
        const tokens = tokenKeys.some((field) => delta[field] > 0) ? last ?? delta : delta;
        events.set(key, { key, at, tokens });
      } else if (last) {
        events.set(key, { key, at, tokens: last });
      }
    }
    return { sessionId: sessionIdPattern.test(sessionId) ? sessionId : '', project, events: [...events.values()], partial, limits };
  } finally {
    await handle.close();
  }
}

async function readLimitsFile(file: string): Promise<ProviderLimits | undefined> {
  try {
    const handle = await open(file, noFollowRead);
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > 4096) return;
      return parseLimitsFile(JSON.parse(await handle.readFile('utf8')));
    } finally {
      await handle.close();
    }
  } catch {
    // Missing until a Claude Code status line has run once.
  }
}

export function createUsageReader(
  roots: UsageRoots,
  { clock = Date.now, maxFileBytes = 64 * MiB, maxTotalBytes = 512 * MiB, claudeLimitsFile }:
    { clock?: () => number; maxFileBytes?: number; maxTotalBytes?: number; claudeLimitsFile?: string } = {},
) {
  const cache = new Map<string, { size: number; mtimeMs: number; usage: FileUsage }>();

  return async function getUsage(labels: UsageLabels = {}): Promise<UsageSnapshot> {
    const now = clock();
    const midnight = new Date(now).setHours(0, 0, 0, 0);
    const ranges = { today: midnight, fiveHours: now - 5 * HOUR, sevenDays: now - WEEK };
    const candidates: Candidate[] = [];
    const result: UsageSnapshot = {
      updatedAt: now, partial: false, providers: { claude: newBuckets(), codex: newBuckets() }, limits: {}, topSessions: [],
    };
    for (const provider of providers) {
      const root = roots[provider];
      if (root && await collectCandidates(root, provider, ranges.sevenDays, candidates)) result.partial = true;
    }
    candidates.sort((a, b) => b.mtimeMs - a.mtimeMs || a.file.localeCompare(b.file));

    let budget = maxTotalBytes;
    let codexLimits: ProviderLimits | undefined;
    let counted = 0;
    const kept = new Set<string>();
    const seen = new Set<string>();
    const top = new Map<string, UsageSnapshot['topSessions'][number]>();
    const labelByProvider = {
      claude: new Map(labels.claude?.map((item) => [item.sessionId, item])),
      codex: new Map(labels.codex?.map((item) => [item.sessionId, item])),
    };

    for (const candidate of candidates) {
      const { file, mtimeMs, provider, size } = candidate;
      if (size > maxFileBytes || size > budget) {
        result.partial = true;
        continue;
      }
      budget -= size;
      const cached = cache.get(file);
      const usage = cached?.size === size && cached.mtimeMs === mtimeMs
        ? cached.usage : await readUsageFile(candidate).catch(() => undefined);
      if (!usage) {
        result.partial = true;
        continue;
      }
      if (usage.partial) result.partial = true;
      if (usage.limits && provider === 'codex' && usage.limits.observedAt <= now &&
          usage.limits.observedAt > (codexLimits?.observedAt ?? 0)) codexLimits = usage.limits;
      cache.set(file, { size, mtimeMs, usage });
      kept.add(file);
      const identity = usage.sessionId || file;
      const sessionKey = JSON.stringify([provider, identity]);
      const label = labelByProvider[provider].get(usage.sessionId);
      for (const event of usage.events) {
        if (++counted % 1024 === 0) await setImmediate();
        const { at, tokens } = event;
        if (at < ranges.sevenDays || at > now) continue;
        const scope = provider === 'codex' ? ['codex-session', identity] :
          event.key.startsWith('line:') ? ['claude-file', file] : ['claude-message'];
        const key = JSON.stringify([...scope, event.key]);
        if (seen.has(key)) continue;
        seen.add(key);
        const buckets = result.providers[provider];
        add(buckets.sevenDays, tokens);
        if (at >= ranges.fiveHours) add(buckets.fiveHours, tokens);
        if (at >= ranges.today) {
          add(buckets.today, tokens);
          if (tokens.total > 0) {
            let item = top.get(sessionKey);
            if (!item) {
              item = {
                name: label?.name && !/[\\/]/.test(label.name) ? label.name :
                  usage.sessionId ? `未命名 ${usage.sessionId.slice(0, 6)}` : '未命名 session',
                project: projectFolder(label?.cwd || label?.project) || usage.project || '未指定專案',
                total: 0,
              };
              top.set(sessionKey, item);
            }
            item.total += tokens.total;
          }
        }
      }
    }

    for (const file of cache.keys()) if (!kept.has(file)) cache.delete(file);
    const claudeLimits = claudeLimitsFile ? await readLimitsFile(claudeLimitsFile) : undefined;
    for (const [provider, value] of [['claude', claudeLimits], ['codex', codexLimits]] as const) {
      const live = currentLimits(value && value.observedAt <= now ? value : undefined, now);
      if (live) result.limits[provider] = live;
    }
    result.topSessions = [...top.values()].sort((a, b) => b.total - a.total).slice(0, 5);
    return result;
  };
}
