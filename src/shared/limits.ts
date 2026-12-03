import { record } from './tool-summary';

/** One rate-limit window as reported by the provider; `resetsAt` is epoch milliseconds. */
export interface LimitWindow { usedPercent: number; resetsAt: number }
export interface ProviderLimits { observedAt: number; fiveHour?: LimitWindow; weekly?: LimitWindow }

function window(percent: unknown, resets: unknown): LimitWindow | undefined {
  if (typeof percent !== 'number' || !Number.isFinite(percent) || percent < 0 || percent > 1000) return;
  if (typeof resets !== 'number' || !Number.isFinite(resets) || resets <= 0) return;
  // Providers report epoch seconds; tolerate milliseconds.
  return { usedPercent: Math.min(100, percent), resetsAt: resets > 1e12 ? resets : resets * 1000 };
}

function limits(observedAt: number, fiveHour?: LimitWindow, weekly?: LimitWindow): ProviderLimits | undefined {
  return fiveHour || weekly ? { observedAt, ...(fiveHour && { fiveHour }), ...(weekly && { weekly }) } : undefined;
}

/** Claude Code passes `rate_limits.five_hour|seven_day.{used_percentage,resets_at}` to the status line command. */
export function parseClaudeRateLimits(input: unknown, observedAt: number): ProviderLimits | undefined {
  const rates = record(record(input)?.rate_limits);
  const five = record(rates?.five_hour);
  const seven = record(rates?.seven_day);
  return limits(observedAt, window(five?.used_percentage, five?.resets_at), window(seven?.used_percentage, seven?.resets_at));
}

/** Codex writes `rate_limits.primary|secondary.{used_percent,window_minutes,resets_at}` into token_count events. */
export function parseCodexRateLimits(value: unknown, observedAt: number): ProviderLimits | undefined {
  const rates = record(value);
  let fiveHour: LimitWindow | undefined;
  let weekly: LimitWindow | undefined;
  for (const key of ['primary', 'secondary']) {
    const entry = record(rates?.[key]);
    const minutes = entry?.window_minutes;
    const parsed = window(entry?.used_percent, entry?.resets_at);
    if (!parsed || typeof minutes !== 'number') continue;
    if (minutes <= 360) fiveHour = parsed;
    else if (minutes >= 10_000) weekly = parsed;
  }
  return limits(observedAt, fiveHour, weekly);
}

/** The bridge file stores already-normalised windows. */
export function parseLimitsFile(value: unknown): ProviderLimits | undefined {
  const data = record(value);
  const at = data?.observedAt;
  if (typeof at !== 'number' || !Number.isFinite(at) || at <= 0) return;
  const read = (entry: unknown) => {
    const item = record(entry);
    return window(item?.usedPercent, item?.resetsAt);
  };
  return limits(at, read(data?.fiveHour), read(data?.weekly));
}

/** A window past its reset time no longer describes current usage. */
export function currentLimits(value: ProviderLimits | undefined, now: number): ProviderLimits | undefined {
  if (!value) return;
  const live = (entry?: LimitWindow) => (entry && entry.resetsAt > now ? entry : undefined);
  return limits(value.observedAt, live(value.fiveHour), live(value.weekly));
}
