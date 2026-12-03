import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { latestCodexTurn, quotaAction } from '../shared/quota';
import { parseObject, record, summarizeToolUse } from '../shared/tool-summary';
import { readFilePart, readInput, reportStatus, savedTitle, SESSION_ID, statusRoot, TITLE_TAIL_BYTES, transcriptFile } from './status-writer';

const home = process.env.CODEX_HOME || join(homedir(), '.codex');

function threadTitle(session: string): string | undefined {
  try {
    const deadline = performance.now() + 50;
    const directory = statusRoot(home);
    if (!directory) return;
    const lines = readFilePart(join(directory, 'session_index.jsonl'), TITLE_TAIL_BYTES, true).split('\n');
    for (let i = lines.length - 1; i >= 0 && performance.now() < deadline; i--) {
      const row = parseObject(lines[i]);
      if (row?.id === session && typeof row.thread_name === 'string') return row.thread_name;
    }
  } catch {
    // The index may not exist yet or may be unavailable.
  }
}

function rolloutTurn(path: unknown, session: string) {
  if (typeof path !== 'string') return;
  const filename = basename(path);
  const id = /^rollout-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-(.+)\.jsonl$/.exec(filename)?.[1];
  if (id !== session) return;
  try {
    const file = transcriptFile(path, [join(home, 'sessions'), join(home, 'archived_sessions')], filename);
    if (!file) return;
    const rows = readFilePart(file, TITLE_TAIL_BYTES, true, (row) =>
      row?.type === 'session_meta' && record(row.payload)?.id === session,
    ).split('\n')
      .map(parseObject).filter((row) => row != null);
    return latestCodexTurn(rows, Date.now());
  } catch {
    // A rollout can be unavailable or its completion row may still be pending.
  }
}

async function main() {
  try {
    // Codex command hooks send one JSON document on stdin.
    if (process.argv.length !== 2) return;
    const input = await readInput();
    if (!input) return;
    const session = input.session_id;
    if (typeof session !== 'string' || !SESSION_ID.test(session)) return;

    const event = input.hook_event_name;
    const modelFailure = event === 'PostModelRequest';
    if (modelFailure && (input.status !== 'failed' || typeof input.error !== 'string' || !input.error ||
        typeof input.turn_id !== 'string' || !SESSION_ID.test(input.turn_id))) return;
    const startsWork = event === 'SessionStart' || event === 'UserPromptSubmit';
    const stops = event === 'Stop';
    const interrupted = event === 'Interrupt';
    const rollout = stops || modelFailure ? rolloutTurn(input.transcript_path, session) : undefined;
    const candidate = input.turn_id ?? rollout?.id;
    const turnId = (stops || modelFailure) && typeof candidate === 'string' && SESSION_ID.test(candidate) ? candidate : undefined;
    const quotaAt = turnId === undefined || rollout?.id === turnId ? rollout?.quotaAt : undefined;
    if (modelFailure && quotaAt === undefined) return;
    if (event === 'SessionEnd') {
      reportStatus('codex', session, { state: 'ended' });
      return;
    }
    if (event === 'PermissionRequest') {
      reportStatus('codex', session, {
        state: 'waiting', reason: 'permission', cwd: input.cwd,
        title: (file) => savedTitle(file) ?? threadTitle(session),
      }, 'wait');
      return;
    }
    let action: string;
    if (startsWork) action = '開始處理任務';
    else if (event === 'PreToolUse' || event === 'PostToolUse') {
      action = summarizeToolUse(input.tool_name, input.tool_input) ?? '執行工具';
    } else if (interrupted) action = '已中斷';
    else if (quotaAt !== undefined) action = quotaAction;
    else if (stops) action = '完成了，等你下一步';
    else return;

    reportStatus('codex', session, {
      state: quotaAt !== undefined ? 'overloaded' : interrupted ? 'idle' : stops ? 'done' : 'working',
      at: quotaAt,
      turnId,
      action,
      cwd: input.cwd,
      title: (file) => {
        const saved = savedTitle(file);
        return startsWork || stops || saved === undefined ? threadTitle(session) ?? saved : saved;
      },
    }, quotaAt !== undefined ? undefined : stops ? 'stop' : event === 'PreToolUse' ? 'pre-tool' : undefined);
  } catch {
    // Status reporting is best-effort and must stay silent.
  }
}

void main();
