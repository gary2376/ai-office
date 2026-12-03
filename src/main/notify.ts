import type { EmployeeStatus, Session, Settings } from '../shared/types';
import type { UsageProvider, UsageSnapshot } from '../shared/usage';

export function shouldNotify(
  prev: EmployeeStatus['state'] | undefined,
  next: EmployeeStatus['state'],
  workedMs: number,
  lastNotifiedAt: number | undefined,
  now: number,
  settings: Settings,
): boolean {
  return settings.通知 && prev === 'working' && next === 'idle' &&
    workedMs >= 30_000 && (lastNotifiedAt === undefined || now - lastNotifiedAt >= 60_000);
}

export function createCompletionTracker(clock: () => number = Date.now) {
  const workingSince = new Map<string, number>();
  const lastNotified = new Map<string, number>();

  return {
    update(statuses: EmployeeStatus[], settings: Settings): EmployeeStatus[] {
      const now = clock();
      const observed = new Map<string, EmployeeStatus>();
      const completed: EmployeeStatus[] = [];
      for (const [id, time] of lastNotified) {
        if (now - time >= 60_000) lastNotified.delete(id);
      }
      for (const status of statuses) {
        const { id, state } = status;
        if (id === null) continue;
        // A timeout uses idle for display, but establishes no transition for notifications.
        if (status.detail === '偵測逾時') continue;
        // An employee still working at another seat has not finished.
        if (!observed.has(id) || state === 'working') observed.set(id, status);
      }
      for (const [id, status] of observed) {
        const { state } = status;
        const since = workingSince.get(id);
        if (state === 'working') {
          if (since === undefined) workingSince.set(id, now);
        } else if (since !== undefined &&
                   shouldNotify('working', state, now - since, lastNotified.get(id), now, settings)) {
          lastNotified.set(id, now);
          completed.push(status);
        }
      }
      for (const id of workingSince.keys()) {
        if (observed.get(id)?.state !== 'working') workingSince.delete(id);
      }
      return completed;
    },
  };
}

export function trayTitle(working: number, waiting: number, done = 0, overloaded = 0, lowLimit = false): string {
  return `${working}/6${waiting ? ' !' : ''}${done ? ` ✓${done}` : ''}${overloaded ? ` ⚠${overloaded}` : ''}${lowLimit ? ' ⛽' : ''}`;
}

// Remaining-percent steps that raise an alert; the lowest step reached wins.
const LIMIT_STEPS = { weekly: [20, 10], fiveHour: [10] } as const;
const LOW_WEEKLY = 20;

export interface LimitAlert {
  provider: UsageProvider;
  window: 'weekly' | 'fiveHour';
  remaining: number;
  resetsAt: number;
}

/** True when any provider's weekly allowance is nearly used up (shown in the tray). */
export function hasLowLimit(limits: UsageSnapshot['limits'] | undefined): boolean {
  return Object.values(limits ?? {}).some((value) => value?.weekly && 100 - value.weekly.usedPercent <= LOW_WEEKLY);
}

export function createLimitTracker() {
  const notified = new Set<string>();
  return {
    update(limits: UsageSnapshot['limits'], settings: Settings): LimitAlert[] {
      const alerts: LimitAlert[] = [];
      for (const provider of ['claude', 'codex'] as const) {
        for (const window of ['weekly', 'fiveHour'] as const) {
          const entry = limits[provider]?.[window];
          if (!entry) continue;
          const remaining = Math.max(0, Math.round(100 - entry.usedPercent));
          const step = Math.min(...LIMIT_STEPS[window].filter((value) => remaining <= value), Infinity);
          if (step === Infinity) continue;
          // One alert per provider window, reset and step; turning notifications on later still alerts.
          const key = JSON.stringify([provider, window, entry.resetsAt, step]);
          if (!settings.通知 || notified.has(key)) continue;
          notified.add(key);
          alerts.push({ provider, window, remaining, resetsAt: entry.resetsAt });
        }
      }
      return alerts;
    },
  };
}

export function limitAlertTitle(alert: LimitAlert): string {
  const name = alert.provider === 'claude' ? 'Claude' : 'Codex';
  const reset = new Intl.DateTimeFormat('zh-TW', {
    month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(alert.resetsAt);
  return `${name} ${alert.window === 'weekly' ? '每週' : '5 小時'}額度只剩 ${alert.remaining}%（${reset} 重置）`;
}

const WAITING_REMINDER_MS = 30 * 60_000;

export function createWaitingTracker(clock: () => number = Date.now) {
  let previous = new Map<string, { eventTime: number; reminderFrom: number }>();
  return {
    update(sessions: readonly Session[], settings: Settings): { session: Session; reminder: boolean }[] {
      const now = clock();
      const current = new Map<string, { eventTime: number; reminderFrom: number }>();
      const notifications: { session: Session; reminder: boolean }[] = [];
      for (const session of sessions) {
        if (session.state !== 'waiting') continue;
        const id = JSON.stringify([session.employeeId, session.sessionId]);
        if (current.has(id)) continue;
        const last = previous.get(id);
        const sameEvent = last?.eventTime === session.lastActivityMs;
        const tracked = sameEvent ? last : { eventTime: session.lastActivityMs, reminderFrom: now };
        current.set(id, tracked);
        if (!settings.通知 || (sameEvent && now - tracked.reminderFrom < WAITING_REMINDER_MS)) continue;
        tracked.reminderFrom = now;
        notifications.push({ session, reminder: sameEvent });
      }
      previous = current;
      return notifications;
    },
  };
}

export function createSessionOutcomeTracker(clock: () => number = Date.now) {
  const lastNotification = new Map<string, number>();
  let previous = new Map<string, number>();
  return {
    update(sessions: readonly Session[], settings: Settings): Session[] {
      const now = clock();
      const current = new Map<string, number>();
      const notifications: Session[] = [];
      for (const [key, time] of lastNotification) {
        if (now - time >= 60_000) lastNotification.delete(key);
      }
      for (const session of sessions) {
        if (session.state !== 'done' && session.state !== 'overloaded') continue;
        const key = JSON.stringify([session.employeeId, session.sessionId, session.state]);
        if (current.has(key)) continue;
        current.set(key, session.lastActivityMs);
        if (!settings.通知 || lastNotification.has(key) || previous.get(key) === session.lastActivityMs) continue;
        lastNotification.set(key, now);
        notifications.push(session);
      }
      previous = current;
      return notifications;
    },
  };
}

const CONTEXT_WARN = 300_000;

/** Title of the "session finished or hit its limit" notification; a very large conversation gets a hint to start a new one. */
export function outcomeTitle(session: Pick<Session, 'name' | 'state' | 'contextTokens'>): string {
  if (session.state !== 'done') return `${session.name} 撞到用量上限，我要過勞了`;
  const size = session.contextTokens ?? 0;
  return size >= CONTEXT_WARN
    ? `${session.name} 完成了（上下文約 ${Math.round(size / 1000)}k，建議下次開新對話）`
    : `${session.name} 完成了`;
}
