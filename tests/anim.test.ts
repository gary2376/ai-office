import { describe, expect, it } from 'vitest';
import { animationFrame } from '../src/renderer/anim';

describe('animationFrame', () => {
  it('holds the specified first frame for a static sprite', () => {
    expect(animationFrame({ frames: [4], fps: 0 }, 100000)).toBe(4);
  });

  it('uses the actual sheet indices and wraps working poses at 8 fps', () => {
    const working = { frames: [2, 3, 4, 5], fps: 8 };
    expect([0, 124, 125, 250, 375, 499, 500].map((time) => animationFrame(working, time)))
      .toEqual([2, 2, 3, 4, 5, 5, 2]);
  });

  it('alternates the two idle poses at 2 fps', () => {
    const idle = { frames: [0, 1], fps: 2 };
    expect([-1, 499, 500, 999, 1000].map((time) => animationFrame(idle, time)))
      .toEqual([0, 0, 1, 1, 0]);
  });
});
