import { expect, it } from 'vitest';
import { createActivityLog } from '../src/main/activity';
import type { EmployeeStatus, OfficeSnapshot } from '../src/shared/types';

const employee: EmployeeStatus = {
  座位: 1,
  id: 'claude',
  名稱: 'Claude',
  state: 'idle',
  doingSource: null,
  lastActivityMs: null,
  detail: '內部偵測資訊',
};

function snapshot(...statuses: EmployeeStatus[]): OfficeSnapshot {
  return {
    workingCount: 0,
    workingSessionCount: 0,
    waitingSessionCount: 0,
    doneSessionCount: 0,
    overloadedSessionCount: 0,
    sessionCount: 0,
    seatCount: 6,
    statuses,
  };
}

it('以首份快照為基準，依座位比對，沿用遮蔽摘要且忽略重複動作', () => {
  let now = 1_700_000_000_000;
  const log = createActivityLog(() => now);
  const second = { ...employee, 座位: 2, id: 'codex', 名稱: 'Codex' };
  const baseline = snapshot(employee, second);
  log.record(undefined, baseline);
  expect(log.getActivity()).toEqual([]);

  const working: EmployeeStatus = { ...employee, state: 'working', doing: '執行指令：token***' };
  const started = snapshot(second, working);
  log.record(baseline, started);
  expect(log.getActivity()).toEqual([
    { 時間: now, 座位: 1, 員工: 'Claude', 摘要: '閒置 → 工作中 · 執行指令：token***' },
  ]);

  now++;
  const repeated = snapshot({ ...working, doingSource: 'transcript', detail: '其他資訊' }, second);
  log.record(started, repeated);
  expect(log.getActivity()).toHaveLength(1);

  now++;
  const changed = snapshot({ ...working, doing: '讀取' }, { ...second, state: 'offline' });
  log.record(repeated, changed);
  expect(log.getActivity(1)[0]).toEqual({ 時間: now, 座位: 1, 員工: 'Claude', 摘要: '讀取' });
  expect(log.getActivity(2)).toEqual([{ 時間: now, 座位: 2, 員工: 'Codex', 摘要: '閒置 → 離線' }]);

  now++;
  const finished = snapshot({ ...changed.statuses[0], state: 'idle' }, changed.statuses[1]);
  log.record(changed, finished);
  expect(log.getActivity(1)[0].摘要).toBe('工作中 → 閒置');
  log.record(finished, snapshot(employee, changed.statuses[1]));
  expect(log.getActivity(1)[0].摘要).toBe('目前無動作摘要');
});

it('環形緩衝淘汰最舊資料，依寫入順序由新到舊回傳最多 200 筆', () => {
  let now = 0;
  const log = createActivityLog(() => now);
  let previous = snapshot(employee);
  for (now = 1; now <= 205; now++) {
    const next = snapshot({ ...employee, doing: `動作 ${now}` });
    log.record(previous, next);
    previous = next;
  }

  const events = log.getActivity();
  expect(events.map((event) => event.時間)).toEqual(Array.from({ length: 200 }, (_, index) => 205 - index));
  expect(events[0].摘要).toBe('動作 205');
  expect(events.at(-1)?.摘要).toBe('動作 6');
  expect(log.getActivity(2)).toEqual([]);

  events[0].摘要 = '呼叫端修改';
  expect(log.getActivity(1)[0].摘要).toBe('動作 205');
});

it('分支活動只顯示動作及專案資料夾名稱', () => {
  const log = createActivityLog(() => 123);
  log.recordFork('範例專案');
  expect(log.getActivity()).toEqual([{ 時間: 123, 座位: 0, 員工: '', 摘要: '分支 · 範例專案' }]);
});
