import { expect, it } from 'vitest';
import type { ActivityEvent } from '../src/shared/types';
import { finishSettings, formatActivityTime, recentActivity, settingsView } from '../src/renderer/preferences';

it('依座位篩選，再排序並取最近 30 筆，同時保留相同時間的原始順序', () => {
  const events: ActivityEvent[] = Array.from({ length: 64 }, (_, index) => ({
    時間: index,
    座位: index % 2 + 1,
    員工: index % 2 ? '乙' : '甲',
    摘要: String(index),
  }));
  const tie = { ...events[63], 摘要: '同一時間的下一筆' };
  events.push(tie);
  const all = recentActivity(events);
  expect(all).toHaveLength(30);
  expect(all.slice(0, 2)).toEqual([events[63], tie]);
  expect(all[29].時間).toBe(35);
  const filtered = recentActivity(events, 1);
  expect(filtered).toHaveLength(30);
  expect(filtered.every((event) => event.座位 === 1)).toBe(true);
  expect(filtered.map((event) => event.時間)).toEqual(Array.from({ length: 30 }, (_, index) => 62 - 2 * index));
  expect(recentActivity(events, 3)).toEqual([]);
  expect(events[0].時間).toBe(0);
});

it('活動時間使用本地 24 小時制並補零', () => {
  expect(formatActivityTime(new Date(2026, 10, 29, 0, 4, 9).getTime())).toBe('00:04:09');
  expect(formatActivityTime(new Date(2026, 10, 29, 23, 59, 59).getTime())).toBe('23:59:59');
});

it('儲存中預覽開關，成功採用回傳設定，失敗還原已儲存的值', () => {
  const saved = { 通知: true, 提示音: false };
  const pending = settingsView(saved, { 通知: false });
  expect(pending).toEqual({ saved, displayed: { 通知: false, 提示音: false }, saving: true });
  expect(finishSettings(pending)).toEqual({ saved, displayed: saved, saving: false });
  const response = { 通知: false, 提示音: true };
  expect(finishSettings(pending, response)).toEqual({ saved: response, displayed: response, saving: false });
  expect(saved.通知).toBe(true);
});
