export function startPolling(
  run: () => Promise<void>,
  schedule: (callback: () => void, delay: number) => void,
  delay: number,
): Promise<void> {
  async function round(): Promise<void> {
    try {
      await run();
    } finally {
      schedule(() => { void round(); }, delay);
    }
  }
  return round();
}
