import { record } from './tool-summary';
import { statusLifetimeMs } from './waiting';

export const quotaAction = '我要過勞了';

export function isClaudeQuota(error: unknown) {
  return error === 'rate_limit' || error === 'rate_limit_error' || error === 'usage_limit_reached';
}

export function latestCodexTurn(rows: readonly Record<string, unknown>[], now: number): {
  id?: string;
  quotaAt?: number;
} {
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i];
    const payload = record(row.payload);
    const id = typeof payload?.turn_id === 'string' ? payload.turn_id : undefined;
    if (row.type === 'turn_context' || (row.type === 'event_msg' && payload?.type === 'task_started')) {
      return { id };
    }
    if ((row.type === 'event_msg' && payload?.type === 'user_message') ||
        (row.type === 'response_item' && payload?.type === 'message' && payload.role === 'user')) return {};
    if (row.type !== 'event_msg' || payload?.type !== 'task_complete') continue;
    const code = record(payload.error)?.codex_error_info;
    const at = typeof row.timestamp === 'string' ? Date.parse(row.timestamp) : NaN;
    if ((code === 'usage_limit_exceeded' || code === 'rate_limit_exceeded') &&
        at <= now && now - at <= statusLifetimeMs('overloaded')) return { id, quotaAt: at };
    return { id };
  }
  return {};
}

export function codexQuotaAt(rows: readonly Record<string, unknown>[], now: number, turnId?: string) {
  const latest = latestCodexTurn(rows, now);
  return turnId === undefined || latest.id === turnId ? latest.quotaAt : undefined;
}
