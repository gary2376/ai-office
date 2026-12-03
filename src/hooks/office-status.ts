import { homedir } from 'node:os';
import { join } from 'node:path';
import { isClaudeQuota, quotaAction } from '../shared/quota';
import type { WaitingReason } from '../shared/types';
import { parseObject, summarizeToolUse } from '../shared/tool-summary';
import { readFilePart, readInput, reportStatus, savedTitle, SESSION_ID, TITLE_TAIL_BYTES, transcriptFile } from './status-writer';

function claudeTranscript(path: unknown, session: string): string | undefined {
  const config = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
  return transcriptFile(path, [join(config, 'projects')], session + '.jsonl');
}

function sessionTitle(path: unknown, session: string): string | undefined {
  try {
    const file = claudeTranscript(path, session);
    if (!file) return;
    const deadline = performance.now() + 50;
    const lines = readFilePart(file, TITLE_TAIL_BYTES, true).split('\n');
    for (let i = lines.length - 1; i >= 0 && performance.now() < deadline; i--) {
      const line = lines[i].trim();
      if (!line.startsWith('{')) continue;
      // JSON may escape the field names or type value.
      if (!line.includes('custom-title') && !line.includes('\\')) continue;
      const entry = parseObject(line);
      if (entry?.type === 'custom-title' && entry.sessionId === session && typeof entry.customTitle === 'string') {
        return entry.customTitle;
      }
    }
  } catch {
    // Transcripts can be missing when a session starts.
  }
}

function latestAssistantId(path: unknown, session: string): string | undefined {
  try {
    const file = claudeTranscript(path, session);
    if (!file) return;
    const deadline = performance.now() + 50;
    const lines = readFilePart(file, TITLE_TAIL_BYTES, true).split('\n');
    for (let i = lines.length - 1; i >= 0 && performance.now() < deadline; i--) {
      const row = parseObject(lines[i]);
      if (row?.sessionId !== session) continue;
      if (row.type === 'user') return;
      if (row.type === 'assistant') {
        return typeof row.uuid === 'string' && SESSION_ID.test(row.uuid) ? row.uuid : undefined;
      }
    }
  } catch {
    // The transcript may be unavailable when the Stop hook runs.
  }
}

function notificationReason(type: unknown): WaitingReason | undefined {
  if (type === 'permission_prompt') return 'permission';
  if (type === 'elicitation_dialog') return 'question';
}

async function main() {
  try {
    const input = await readInput();
    const session = input?.session_id;
    if (typeof session !== 'string' || !SESSION_ID.test(session)) return;

    const event = input?.hook_event_name;
    const startsWork = event === 'SessionStart' || event === 'UserPromptSubmit';
    const reason = event === 'Notification' ? notificationReason(input?.notification_type)
      : event === 'PreToolUse' && input?.tool_name === 'AskUserQuestion' ? 'question' : undefined;
    const details = {
      cwd: input?.cwd,
      title: (file: string) => startsWork ? sessionTitle(input?.transcript_path, session) : savedTitle(file),
    };
    if (reason) {
      reportStatus('claude', session, { ...details, state: 'waiting', reason }, 'wait');
      return;
    }
    if (event === 'StopFailure') {
      if (isClaudeQuota(input?.error)) {
        reportStatus('claude', session, { ...details, state: 'overloaded', action: quotaAction });
      }
      return;
    }
    let action: string;
    if (startsWork) action = '開始處理任務';
    else if (event === 'PostToolUse') action = summarizeToolUse(input?.tool_name, input?.tool_input) ?? '執行工具';
    else if (event === 'Stop') action = '完成了，等你下一步';
    else if (event === 'SessionEnd') {
      reportStatus('claude', session, { state: 'ended' });
      return;
    } else return;

    reportStatus('claude', session, {
      state: event === 'Stop' ? 'done' : 'working',
      action,
      turnId: event === 'Stop' ? latestAssistantId(input?.transcript_path, session) : undefined,
      ...details,
    }, event === 'Stop' ? 'stop' : undefined);
  } catch {
    // Status reporting is best-effort and must stay silent.
  }
}

void main();
