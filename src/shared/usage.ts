import type { ProviderLimits } from './limits';

export type UsageProvider = 'claude' | 'codex';
export type UsageWindow = 'today' | 'fiveHours' | 'sevenDays';

export interface UsageTokens {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  total: number;
}

export interface UsageSnapshot {
  updatedAt: number;
  partial: boolean;
  providers: Record<UsageProvider, Record<UsageWindow, UsageTokens>>;
  /** Provider-reported 5-hour and weekly windows; absent until the provider has reported them. */
  limits: Partial<Record<UsageProvider, ProviderLimits>>;
  topSessions: { name: string; project: string; total: number }[];
}
