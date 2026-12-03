import { describe, expect, it } from 'vitest';
import type { EmployeeStatus, Session } from '../src/shared/types';
import {
  createCompletionTracker, createLimitTracker, createSessionOutcomeTracker, createWaitingTracker, hasLowLimit,
  limitAlertTitle, outcomeTitle, shouldNotify, trayTitle,
} from '../src/main/notify';

const enabled = { 通知: true, 提示音: false };
const disabled = { 通知: false, 提示音: true };

describe('shouldNotify', () => {
  it('requires a working-to-idle transition and at least 30 seconds of work', () => {
    expect(shouldNotify('working', 'idle', 29_999, undefined, 30_000, enabled)).toBe(false);
    expect(shouldNotify('working', 'idle', 30_000, undefined, 30_000, enabled)).toBe(true);
    expect(shouldNotify('offline', 'idle', 30_000, undefined, 30_000, enabled)).toBe(false);
    expect(shouldNotify('working', 'offline', 30_000, undefined, 30_000, enabled)).toBe(false);
  });

  it('allows notifications at the 60-second boundary only when enabled', () => {
    expect(shouldNotify('working', 'idle', 30_000, 0, 59_999, enabled)).toBe(false);
    expect(shouldNotify('working', 'idle', 30_000, 0, 60_000, enabled)).toBe(true);
    expect(shouldNotify('working', 'idle', 30_000, undefined, 60_000, disabled)).toBe(false);
  });
});

function employee(id: string, state: EmployeeStatus['state'], detail = ''): EmployeeStatus {
  return { id, 名稱: id, 座位: id === 'A' ? 1 : 2, state, lastActivityMs: null, doingSource: null, detail };
}

describe('completion tracker', () => {
  it('keeps continuous work and cooldown independent for each employee', () => {
    let now = 0;
    const tracker = createCompletionTracker(() => now);
    const aWorking = employee('A', 'working');
    const aIdle = employee('A', 'idle');
    const bWorking = employee('B', 'working');
    const bIdle = employee('B', 'idle');

    expect(tracker.update([aWorking, bIdle], enabled)).toEqual([]);
    now = 15_000;
    expect(tracker.update([aWorking, bWorking], enabled)).toEqual([]);
    now = 30_000;
    expect(tracker.update([aIdle, bWorking], enabled)).toEqual([aIdle]);
    now = 31_000;
    tracker.update([aWorking, bWorking], enabled);
    now = 61_000;
    expect(tracker.update([aIdle, bIdle], enabled)).toEqual([bIdle]);
    now = 62_000;
    tracker.update([aWorking, bIdle], enabled);
    now = 92_000;
    expect(tracker.update([aIdle, bIdle], enabled)).toEqual([aIdle]);
    expect(tracker.update([aIdle, bIdle], enabled)).toEqual([]);
  });

  it('resets continuity across timeouts and unavailable snapshots', () => {
    let now = 0;
    const tracker = createCompletionTracker(() => now);
    const working = employee('A', 'working');
    const idle = employee('A', 'idle');
    tracker.update([working], enabled);
    now = 30_000;
    expect(tracker.update([employee('A', 'idle', '偵測逾時')], enabled)).toEqual([]);
    now = 31_000;
    tracker.update([working], enabled);
    now = 58_000;
    expect(tracker.update([idle], enabled)).toEqual([]);
    tracker.update([working], enabled);
    now = 88_000;
    tracker.update([], enabled);
    expect(tracker.update([idle], enabled)).toEqual([]);
  });
});

describe('waiting tracker', () => {
  const waiting: Session = {
    employeeId: 'claude', sessionId: 'a', name: '專案確認', project: '',
    state: 'waiting', waitingReason: 'idle', lastActivityMs: 100,
  };

  it('每次進入等待通知一次，持續等待每 30 分鐘最多提醒一次', () => {
    let now = 0;
    const tracker = createWaitingTracker(() => now);
    expect(tracker.update([waiting, waiting], enabled)).toEqual([{ session: waiting, reminder: false }]);
    now = 29 * 60_000 + 59_999;
    expect(tracker.update([waiting], enabled)).toEqual([]);
    now++;
    expect(tracker.update([waiting], enabled)).toEqual([{ session: waiting, reminder: true }]);
    now += 30 * 60_000 - 1;
    expect(tracker.update([waiting], enabled)).toEqual([]);
    now++;
    expect(tracker.update([waiting], enabled)).toEqual([{ session: waiting, reminder: true }]);
  });

  it('尊重通知開關，結束等待後停止提醒，新等待事件可重新通知', () => {
    let now = 0;
    const tracker = createWaitingTracker(() => now);
    expect(tracker.update([waiting], disabled)).toEqual([]);
    now += 30 * 60_000;
    expect(tracker.update([waiting], disabled)).toEqual([]);
    expect(tracker.update([waiting], enabled)).toEqual([{ session: waiting, reminder: true }]);
    const next = { ...waiting, lastActivityMs: 200 };
    expect(tracker.update([next], enabled)).toEqual([{ session: next, reminder: false }]);
    now += 30 * 60_000;
    expect(tracker.update([{ ...next, state: 'idle' }], enabled)).toEqual([]);
    expect(tracker.update([next], enabled)).toEqual([{ session: next, reminder: false }]);
  });
});

it('選單列並列等待、完成與限額，通知依事件與設定節流', () => {
  let now = 0;
  const tracker = createSessionOutcomeTracker(() => now);
  const done: Session = { employeeId: 'claude', sessionId: 'thread', name: '示範對話', project: '', state: 'done', lastActivityMs: 1 };
  const overloaded = { ...done, state: 'overloaded' as const };
  expect(trayTitle(2, 1, 1, 1)).toBe('2/6 ! ✓1 ⚠1');
  expect(tracker.update([done, overloaded], enabled)).toEqual([done, overloaded]);
  expect(tracker.update([done], enabled)).toEqual([]);
  expect(tracker.update([{ ...done, lastActivityMs: 2 }], enabled)).toEqual([]);
  now = 60_000;
  expect(tracker.update([{ ...done, lastActivityMs: 3 }], disabled)).toEqual([]);
  expect(tracker.update([{ ...done, lastActivityMs: 3 }], enabled)).toEqual([]);
  expect(tracker.update([{ ...done, lastActivityMs: 4 }], enabled)).toHaveLength(1);
});

const win = (usedPercent: number, resetsAt = 5_000_000) => ({ usedPercent, resetsAt });
const on = { 通知: true, 提示音: true };

it('額度警示：每個視窗、重置時間與門檻只通知一次，越過更低門檻再通知，重置後重新計算', () => {
  const tracker = createLimitTracker();
  expect(tracker.update({ codex: { observedAt: 1, weekly: win(70) } }, on)).toEqual([]);
  expect(tracker.update({ codex: { observedAt: 1, weekly: win(81) } }, on))
    .toEqual([{ provider: 'codex', window: 'weekly', remaining: 19, resetsAt: 5_000_000 }]);
  expect(tracker.update({ codex: { observedAt: 2, weekly: win(85) } }, on)).toEqual([]);
  expect(tracker.update({ codex: { observedAt: 3, weekly: win(95) } }, on))
    .toEqual([expect.objectContaining({ remaining: 5 })]);
  expect(tracker.update({ codex: { observedAt: 4, weekly: win(96) } }, on)).toEqual([]);
  // A new weekly window (different reset time) alerts again.
  expect(tracker.update({ codex: { observedAt: 5, weekly: win(95, 9_000_000) } }, on)).toHaveLength(1);
});

it('額度警示：5 小時只在剩 10% 以下，關閉通知不發也不記錄，之後開啟仍會通知', () => {
  const tracker = createLimitTracker();
  expect(tracker.update({ claude: { observedAt: 1, fiveHour: win(85) } }, on)).toEqual([]);
  expect(tracker.update({ claude: { observedAt: 1, fiveHour: win(92) } }, { 通知: false, 提示音: true })).toEqual([]);
  expect(tracker.update({ claude: { observedAt: 1, fiveHour: win(92) } }, on))
    .toEqual([expect.objectContaining({ provider: 'claude', window: 'fiveHour', remaining: 8 })]);
});

it('托盤額度標記與通知標題', () => {
  expect(hasLowLimit({ codex: { observedAt: 1, weekly: win(81) } })).toBe(true);
  expect(hasLowLimit({ codex: { observedAt: 1, weekly: win(79) }, claude: { observedAt: 1, fiveHour: win(99) } })).toBe(false);
  expect(hasLowLimit(undefined)).toBe(false);
  expect(trayTitle(1, 0, 0, 0, true)).toBe('1/6 ⛽');
  expect(limitAlertTitle({ provider: 'codex', window: 'weekly', remaining: 1, resetsAt: new Date(2026, 11, 1, 18, 41).getTime() }))
    .toMatch(/^Codex 每週額度只剩 1%（12\/1\s18:41 重置）$/);
});

it('完成通知：上下文很大時提醒下次開新對話，過勞通知不變', () => {
  expect(outcomeTitle({ name: '甲', state: 'done' })).toBe('甲 完成了');
  expect(outcomeTitle({ name: '甲', state: 'done', contextTokens: 299_999 })).toBe('甲 完成了');
  expect(outcomeTitle({ name: '甲', state: 'done', contextTokens: 480_400 })).toBe('甲 完成了（上下文約 480k，建議下次開新對話）');
  expect(outcomeTitle({ name: '甲', state: 'overloaded', contextTokens: 900_000 })).toBe('甲 撞到用量上限，我要過勞了');
});
