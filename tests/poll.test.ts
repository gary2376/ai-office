import { expect, it, vi } from 'vitest';
import { startPolling } from '../src/renderer/poll';

it('等待慢速結果顯示後才安排下一輪，即使讀取超過 3 秒', async () => {
  vi.useFakeTimers();
  try {
    const shown: string[] = [];
    const run = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5000));
      shown.push('已顯示');
    });
    const first = startPolling(run, setTimeout, 3000);

    await vi.advanceTimersByTimeAsync(4999);
    expect(run).toHaveBeenCalledTimes(1);
    expect(shown).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    await first;
    expect(shown).toEqual(['已顯示']);

    await vi.advanceTimersByTimeAsync(2999);
    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});
