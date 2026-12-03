export interface Animation {
  frames: readonly number[];
  fps: number;
}

export function animationFrame({ frames, fps }: Animation, elapsedMs: number): number {
  if (fps <= 0 || elapsedMs <= 0) return frames[0];
  return frames[Math.floor(elapsedMs * fps / 1000) % frames.length];
}

export function waitingPulse(elapsedMs: number, reducedMotion: boolean): number {
  return reducedMotion ? 1 : 0.9 + 0.1 * Math.cos(2 * Math.PI * elapsedMs / 1000);
}
