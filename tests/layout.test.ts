import { describe, expect, it } from 'vitest';
import layout from '../public/sprites/layout.json';
import { bubbleTailHeight, bubbleText, deskBubbleRect, deskLabelRect, fitOffice, fitScene, mapSceneRect } from '../src/renderer/layout';

describe('fitScene', () => {
  it('scales the 624×290 scene to a quarter step that fits a 1872×810 window', () => {
    expect(fitScene(1872, 810, layout.width, layout.height)).toEqual({ scale: 2.75, x: 78, y: 6 });
  });

  it('uses quarter-step scales and centers the scene when either dimension limits the fit', () => {
    expect(fitScene(1873, 809, layout.width, layout.height)).toEqual({ scale: 2.75, x: 78, y: 5 });
    expect(fitScene(1440, 810, layout.width, layout.height)).toEqual({ scale: 2, x: 96, y: 115 });
    expect(fitScene(1599, 810, layout.width, layout.height)).toEqual({ scale: 2.5, x: 19, y: 42 });
  });

  it('keeps quarter steps at smaller sizes', () => {
    expect(fitScene(800, 540, layout.width, layout.height)).toEqual({ scale: 1.25, x: 10, y: 88 });
  });

  it('keeps a minimum scale of one when the client area is temporarily too small', () => {
    expect(fitScene(400, 250, layout.width, layout.height)).toEqual({ scale: 1, x: -112, y: -20 });
  });
});

describe.each([
  { width: 1440, height: 810, scale: 2 },
  { width: 1920, height: 1080, scale: 3 },
  { width: 960, height: 540, scale: 1.5 },
])('$width×$height 辦公室配置', ({ width, height, scale }) => {
  it.each([undefined, 'standard', 'wide'] as const)('面板 %s 保留主要物件與場景位置', (panelSize) => {
    const fit = fitOffice(width, height, layout, panelSize);
    expect(fit.scene.scale).toBe(scale);
    expect(fit.scene.scale * 4).toBe(Math.round(fit.scene.scale * 4));
    expect(fit.scene).toEqual(fitOffice(width, height, layout).scene);
    const visibleRight = width - fit.panelWidth;
    for (const rect of [layout.bookshelf, layout.locker, layout.whiteboardText, layout.badge, ...layout.desks]) {
      const mapped = mapSceneRect(rect, fit.scene);
      expect(mapped.x).toBeGreaterThanOrEqual(0);
      expect(mapped.y).toBeGreaterThanOrEqual(0);
      expect(mapped.x + mapped.w).toBeLessThanOrEqual(visibleRight);
      expect(mapped.y + mapped.h).toBeLessThanOrEqual(height);
    }
    if (panelSize) {
      expect(fit.panelWidth).toBeGreaterThanOrEqual(width === 960 ? 220 : 300);
      expect(visibleRight).toBeGreaterThan(mapSceneRect(layout.meetingRooms[0], fit.scene).x);
    } else {
      expect(fit.panelWidth).toBe(0);
    }
  });
});

describe('scene coordinates', () => {
  it('maps locker 06 using the new rectangle and the letterbox offsets', () => {
    const fit = fitScene(1800, 600, layout.width, layout.height);
    expect(mapSceneRect(layout.locker.cells[5], fit)).toEqual({
      x: 378, y: 462, w: 64, h: 68,
    });
  });

  it.each(layout.desks)('centers the label over desk $id with a seven-pixel gap', (desk) => {
    expect(deskLabelRect(desk)).toEqual({ x: desk.x, y: desk.id <= 3 ? 109 : 185, w: 72, h: 7 });
  });
});

describe('動作泡泡', () => {
  it.each(layout.desks)('座位 $id 的泡泡包含尾巴並避開設備、白板和上一排書桌', (desk) => {
    const bubble = deskBubbleRect(desk, layout.width);
    const bottom = bubble.y + bubble.h + bubbleTailHeight;
    expect(bottom).toBeLessThanOrEqual(desk.y);
    expect(bottom).toBeLessThan(desk.y + layout.characterOffset.y);
    expect(bubble.y).toBeGreaterThanOrEqual(layout.whiteboardText.y + layout.whiteboardText.h);
    if (desk.id > 3) {
      const previousDesk = layout.desks[desk.id - 4];
      expect(bubble.y).toBeGreaterThan(previousDesk.y + previousDesk.h + 8);
    }
    expect(bubble.x).toBeGreaterThanOrEqual(0);
    expect(bubble.x + bubble.w).toBeLessThanOrEqual(layout.width);
    expect(bubble.y).toBe(desk.id <= 3 ? 110 : 186);
    expect(mapSceneRect(bubble, fitScene(960, 580, layout.width, layout.height)).h).toBe(15);
    expect(mapSceneRect(bubble, fitScene(1600, 580, layout.width, layout.height)).h).toBe(20);
  });

  it('保留 18 字，截斷時保留完整字素且將省略號計入 18 字', () => {
    expect(bubbleText('測'.repeat(18))).toBe('測'.repeat(18));
    expect(bubbleText('👩🏽‍💻'.repeat(19))).toBe('👩🏽‍💻'.repeat(17) + '…');
    expect(bubbleText('<b>')).toBe('<b>');
  });
});
