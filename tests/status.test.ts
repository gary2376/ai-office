import { expect, it, vi } from 'vitest';
import type { Session } from '../src/shared/types';
import { buildSnapshot } from '../src/main/snapshot';
import { detectStatus } from '../src/main/status';
import type { SeatConfig } from '../src/shared/types';

const seat: SeatConfig = {
  座位: 1, id: 'claude', 名稱: 'Claude',
  偵測: { 行程: ['claude'], 活動紀錄: ['/logs/claude/*.jsonl'] },
};
const now = 100_000;
const running = { pid: process.pid + 1, command: '/bin/claude', args: 'node session.js' };

it('空位不查行程或活動紀錄', async () => {
  const deps = { listProcesses: vi.fn(), newestMtime: vi.fn() };
  expect(await detectStatus({ 座位: 3, id: null }, () => now, 60, deps)).toEqual({
    座位: 3, id: null, 名稱: '空位', state: 'empty', doingSource: null, lastActivityMs: null, detail: '此座位目前空著',
  });
  expect(deps.listProcesses).not.toHaveBeenCalled();
  expect(deps.newestMtime).not.toHaveBeenCalled();
});

it('不把相近名稱、後續參數或本身行程視為在線', async () => {
  const deps = {
    listProcesses: async () => [
      { ...running, command: '/bin/claudette', args: '/bin/claudette' },
      { ...running, command: '/bin/grep', args: '/bin/grep claude' },
      { ...running, command: '/bin/ps', args: 'ps claude' },
      { ...running, pid: process.pid },
    ],
    newestMtime: vi.fn(),
  };
  expect(await detectStatus(seat, () => now, 60, deps)).toMatchObject({
    state: 'offline', lastActivityMs: null, detail: '找不到 claude 行程',
  });
  expect(deps.newestMtime).not.toHaveBeenCalled();
});

it.each([
  [88_000, 'working', '行程存在，12 秒前有活動'],
  [40_000, 'working', '行程存在，60 秒前有活動'],
  [39_999, 'idle', '行程存在，60 秒前有活動'],
  [105_000, 'working', '行程存在，0 秒前有活動'],
  [105_001, 'idle', '活動時間異常（時鐘偏差？）'],
  [null, 'idle', '行程存在，目前沒有活動紀錄'],
])('依活動時間 %s 判定狀態', async (mtime, state, detail) => {
  const newestMtime = vi.fn(async () => mtime);
  expect(await detectStatus(seat, () => now, 60, {
    listProcesses: async () => [running],
    newestMtime,
  })).toMatchObject({ state, lastActivityMs: mtime, detail });
  expect(newestMtime).toHaveBeenCalledWith(['/logs/claude/*.jsonl']);
});

it('快照依座位排序、共用行程查詢，且工作中的 session 計數可超過桌數', async () => {
  const listProcesses = vi.fn(async () => [
    running,
    { pid: process.pid + 2, command: 'node', args: '/bin/codex --session' },
  ]);
  const sessions = Array.from({ length: 8 }, (_, index): Session => ({
    employeeId: 'claude',
    sessionId: String(index),
    name: '測試',
    project: '',
    lastActivityMs: now,
    state: index === 7 ? 'idle' : 'working',
  }));
  const snapshot = await buildSnapshot({
    共用: { 書架: '', 白板: '' },
    活動門檻秒數: 30,
    員工: [
      { 座位: 6, id: null }, { 座位: 4, id: null },
      { ...seat, 座位: 2, id: 'codex', 偵測: { 行程: ['codex'], 活動紀錄: ['codex'] } },
      { 座位: 5, id: null }, seat, { 座位: 3, id: null },
    ],
  }, () => now, { listProcesses, newestMtime: async () => 70_000 }, undefined, '', Promise.resolve(sessions));
  expect(snapshot).toMatchObject({ workingCount: 7, workingSessionCount: 7, sessionCount: 8, seatCount: 6 });
  expect(snapshot.statuses.map((status) => [status.座位, status.state])).toEqual([
    [1, 'working'], [2, 'working'], [3, 'empty'], [4, 'empty'], [5, 'empty'], [6, 'empty'],
  ]);
  expect(listProcesses).toHaveBeenCalledTimes(1);
});


it('單一座位的活動紀錄讀取失敗時，仍回傳其他座位的狀態與完整快照', async () => {
  const snapshot = await buildSnapshot({
    共用: { 書架: '/shelf', 白板: '/board.md' },
    活動門檻秒數: 60,
    員工: [
      seat,
      { ...seat, 座位: 2, 偵測: { 行程: ['claude'], 活動紀錄: ['other.log'] } },
      ...[3, 4, 5, 6].map((座位) => ({ 座位, id: null })),
    ],
  }, () => now, {
    listProcesses: async () => [running],
    newestMtime: async ([pattern]) => {
      if (pattern !== 'other.log') throw new Error('EACCES: permission denied\nextra details');
      return now;
    },
  });
  expect(snapshot).toMatchObject({ seatCount: 6, workingCount: 0, workingSessionCount: 0, sessionCount: 0 });
  expect(snapshot.statuses).toHaveLength(6);
  expect(snapshot.statuses[0]).toMatchObject({ state: 'idle', detail: '偵測失敗：EACCES: permission denied' });
  expect(snapshot.statuses[1]).toMatchObject({ state: 'working' });
});

it('一個座位的偵測未結束時，到達注入的期限仍回傳完整快照', async () => {
  vi.useFakeTimers();
  try {
    const result = buildSnapshot({
      共用: { 書架: '/shelf', 白板: '/board.md' },
      活動門檻秒數: 60,
      員工: [
        seat,
        { 座位: 2, id: 'worker', 偵測: { 行程: ['worker'], 活動紀錄: ['other.log'] } },
        ...[3, 4, 5, 6].map((座位) => ({ 座位, id: null })),
      ],
    }, () => now, {
      listProcesses: async () => [running, { pid: running.pid + 1, command: 'worker', args: 'worker' }],
      newestMtime: async ([pattern]) => pattern === 'other.log' ? now : new Promise(() => {}),
    }, 25, '', Promise.resolve([]));
    const finished = vi.fn();
    void result.then(finished);
    await vi.advanceTimersByTimeAsync(24);
    expect(finished).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(finished).toHaveBeenCalledOnce();
    expect(await result).toMatchObject({ seatCount: 6, workingCount: 0, workingSessionCount: 0, sessionCount: 0 });
    expect((await result).statuses.map(({ state }) => state))
      .toEqual(['idle', 'working', 'empty', 'empty', 'empty', 'empty']);
    expect((await result).statuses[0]).toMatchObject({ detail: '偵測逾時', lastActivityMs: null });
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

it('以取得活動時間之後的現在判定，避免慢掃描把新活動判成時鐘偏差', async () => {
  let currentTime = now;
  const lastActivityMs = now + 6000;
  const result = await detectStatus(seat, () => currentTime, 60, {
    listProcesses: async () => [running],
    newestMtime: async () => {
      currentTime = now + 8000;
      return lastActivityMs;
    },
  });
  expect(result).toMatchObject({ state: 'working', lastActivityMs, detail: '行程存在，2 秒前有活動' });
});
