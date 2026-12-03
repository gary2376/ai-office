import type { Session, WaitingReason } from './types';

export const waitingAction: Record<WaitingReason, string> = {
  permission: '等你允許',
  question: '等你回覆',
  idle: '等你下一步',
};

export function parseWaitingReason(value: unknown): WaitingReason | undefined {
  return value === 'permission' || value === 'question' || value === 'idle' ? value : undefined;
}

export const STATUS_HARD_LIMIT_MS = 24 * 60 * 60_000;

export function statusLifetimeMs(state: Session['state']): number {
  return isPersistentStatus(state) ? STATUS_HARD_LIMIT_MS : 60_000;
}

export function isPersistentStatus(state: unknown): state is 'waiting' | 'done' | 'overloaded' {
  return state === 'waiting' || state === 'done' || state === 'overloaded';
}

// A hook and the transcript can record the same interaction a few seconds apart.
export function hasResumedWaiting(waitingSince: number, activity: number): boolean {
  return activity - waitingSince > 5000;
}
