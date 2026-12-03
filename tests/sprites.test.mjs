import { readFileSync } from 'node:fs';
import { PNG } from 'pngjs';
import { expect, test } from 'vitest';
import { palette } from '../scripts/art/palette.mjs';
import { sprites as bundledSprites } from '../scripts/dist-files.mjs';

const assets = new URL('../public/sprites/', import.meta.url);
const layout = JSON.parse(readFileSync(new URL('layout.json', assets), 'utf8'));

const sheets = [...Object.values(layout.sprites), ...Object.values(layout.meetingSprites)];
const swatches = new Set(Object.values(palette).map((rgba) => Buffer.from(rgba).readUInt32BE()));

test('sprite sheets match their declared frames and use hard alpha', () => {
  for (const { file, frameWidth, frameHeight, actions } of sheets) {
    const png = PNG.sync.read(readFileSync(new URL(file, assets)));
    const frames = Object.values(actions).flatMap((action) => action.frames);
    expect(png.width, file).toBe((Math.max(...frames) + 1) * frameWidth);
    expect(png.height, file).toBe(frameHeight);
    const occupiedFrames = new Set();
    for (let offset = 3; offset < png.data.length; offset += 4) {
      const alpha = png.data[offset];
      if (alpha !== 0 && alpha !== 255) throw new Error(`Partial alpha in ${file}`);
      if (alpha === 255) {
        occupiedFrames.add(Math.floor(((offset - 3) / 4 % png.width) / frameWidth));
        if (!swatches.has(png.data.readUInt32BE(offset - 3))) throw new Error(`Off-palette pixel in ${file}`);
      }
      if (alpha !== 255 && file === layout.sprites.room.file) throw new Error('Transparent room pixel');
    }
    expect(occupiedFrames, file).toEqual(new Set(frames));
  }
});

test('whiteboard text area is a single opaque color', () => {
  const room = PNG.sync.read(readFileSync(new URL(layout.sprites.room.file, assets)));
  const { x, y, w, h } = layout.whiteboardText;
  const colors = new Set();
  for (let row = y; row < y + h; row++) {
    for (let col = x; col < x + w; col++) {
      colors.add(room.data.readUInt32BE((row * room.width + col) * 4));
    }
  }
  expect(colors.size).toBe(1);
});

const inside = (outer, inner) =>
  inner.x >= outer.x && inner.y >= outer.y &&
  inner.x + inner.w <= outer.x + outer.w && inner.y + inner.h <= outer.y + outer.h;

function expectDisjoint(rects) {
  for (const [i, a] of rects.entries()) {
    expect([a.x, a.y, a.w, a.h].every(Number.isInteger)).toBe(true);
    expect(a.w).toBeGreaterThan(0);
    expect(a.h).toBeGreaterThan(0);
    for (const b of rects.slice(i + 1)) {
      expect(a.x + a.w <= b.x || b.x + b.w <= a.x ||
        a.y + a.h <= b.y || b.y + b.h <= a.y).toBe(true);
    }
  }
}

test('office and meeting-room hotspots are disjoint and fit the 624×290 canvas', () => {
  const { width, height, whiteboardText, bookshelf, locker, badge, desks, meetingRooms } = layout;
  expect([width, height]).toEqual([624, 290]);
  expect([layout.sprites.room.frameWidth, layout.sprites.room.frameHeight]).toEqual([width, height]);
  const rects = [whiteboardText, bookshelf, locker, badge, ...desks, ...meetingRooms];
  expectDisjoint(rects);
  for (const rect of rects) expect(inside({ x: 0, y: 0, w: width, h: height }, rect)).toBe(true);
  expectDisjoint(locker.cells);
  for (const cell of locker.cells) expect(inside(locker, cell)).toBe(true);
  for (const seats of [desks, locker.cells]) expect(seats.map(({ id }) => id)).toEqual([1, 2, 3, 4, 5, 6]);
  const { desk, deskMonitorOn, charOrange, charTeal, charGray, props } = layout.sprites;
  for (const { w, h } of desks) {
    expect([w, h]).toEqual([desk.frameWidth, desk.frameHeight]);
    expect([w, h]).toEqual([deskMonitorOn.frameWidth, deskMonitorOn.frameHeight]);
  }
  for (const sprite of [charOrange, charTeal, charGray]) {
    expect([sprite.frameWidth, sprite.frameHeight]).toEqual([24, 32]);
    expect(layout.characterOffset.x).toBe((desk.frameWidth - sprite.frameWidth) / 2);
    expect(inside({ x: 0, y: 0, w: desk.frameWidth, h: desk.frameHeight }, {
      ...layout.characterOffset, w: sprite.frameWidth, h: sprite.frameHeight,
    })).toBe(true);
  }
  expect([props.frameWidth, props.frameHeight]).toEqual([8, 8]);
  expect(Object.keys(props.actions)).toEqual(['mug', 'penHolder', 'deskLamp', 'plant',
    'workingLight', 'idleLight', 'offlineLight']);
});

test('stacked meeting rooms each hold eight distinct 20×28 character frames', () => {
  const { meetingRooms, meetingSprites } = layout;
  expect(meetingRooms.map(({ employee }) => employee)).toEqual(['claude', 'codex']);
  expect(Object.keys(meetingSprites)).toEqual(['orange', 'teal']);
  for (const { frameWidth, frameHeight, actions } of Object.values(meetingSprites)) {
    expect([frameWidth, frameHeight]).toEqual([20, 28]);
    expect(actions).toEqual({ idle: { frames: [0, 1], fps: 2 } });
  }
  const { frameWidth: w, frameHeight: h } = meetingSprites.orange;
  const [claude, codex] = meetingRooms;
  expect(codex.x).toBe(claude.x);
  expect(codex.w).toBe(claude.w);
  expect(claude.y + claude.h).toBeLessThan(codex.y);
  expect(layout).not.toHaveProperty('otherMeetingArea');
  for (const area of meetingRooms) {
    expect(area.seats).toHaveLength(8);
    const backRow = area.seats.slice(0, 4);
    const frontRow = area.seats.slice(4);
    expect(backRow.every(({ y }) => y === backRow[0].y)).toBe(true);
    expect(frontRow.every(({ y }) => y === frontRow[0].y)).toBe(true);
    expect(backRow[0].y).toBeLessThan(frontRow[0].y);
    expect(backRow.map(({ x }) => x)).toEqual(frontRow.map(({ x }) => x).reverse());
    const frames = area.seats.map(({ x, y }) => ({ x: x - w / 2, y: y - h, w, h }));
    expectDisjoint(frames);
    for (const frame of frames) expect(inside(area, frame)).toBe(true);

    const center = area.seats.reduce((sum, { x, y }) => ({
      x: sum.x + x / area.seats.length, y: sum.y + y / area.seats.length,
    }), { x: 0, y: 0 });
    for (const [i, a] of area.seats.entries()) {
      const b = area.seats[(i + 1) % area.seats.length];
      expect((a.x - center.x) * (b.y - center.y) - (a.y - center.y) * (b.x - center.x)).toBeGreaterThan(0);
    }
  }
});

test('build allowlist includes every declared sheet', () => {
  expect(new Set(bundledSprites)).toEqual(new Set(['layout.json', ...sheets.map(({ file }) => file)]));
});

test('animated sheets declare distinct frames at a positive frame rate', () => {
  const animated = sheets.filter(({ actions }) => Object.values(actions).some(({ fps }) => fps > 0));
  expect(animated).toHaveLength(9);
  for (const { file, frameWidth, frameHeight, actions } of animated) {
    const png = PNG.sync.read(readFileSync(new URL(file, assets)));
    const seen = new Set();
    for (const [action, { frames, fps }] of Object.entries(actions)) {
      expect(fps).toBeGreaterThan(0);
      expect(frames).toHaveLength(action === 'working' || action === 'walk' ? 4 : 2);
      for (const frame of frames) {
        const pixels = Buffer.alloc(frameWidth * frameHeight * 4);
        for (let row = 0; row < frameHeight; row++) {
          const start = (row * png.width + frame * frameWidth) * 4;
          png.data.copy(pixels, row * frameWidth * 4, start, start + frameWidth * 4);
        }
        const signature = pixels.toString('base64');
        expect(seen.has(signature), `${file} frame ${frame}`).toBe(false);
        seen.add(signature);
      }
    }
  }
});

test('lobby regions fit full sprites and avoid desks, storage and the meeting room', () => {
  const { width, height, lobby, lobbyWalk, desks, meetingRooms, locker, bookshelf } = layout;
  expect(lobby).toHaveLength(4);
  expectDisjoint([...lobby, lobbyWalk.overflow, ...desks, ...meetingRooms, locker, bookshelf]);
  for (const region of lobby) {
    expect(inside({ x: 0, y: 0, w: width, h: height }, region)).toBe(true);
    expect(region.w).toBeGreaterThanOrEqual(24);
    expect(region.h).toBeGreaterThanOrEqual(35);
  }
});

test('standing and slumped sprites cover each palette at desk-compatible dimensions', () => {
  for (const hair of ['Orange', 'Teal', 'Gray']) {
    const walk = layout.sprites['walk' + hair];
    const slump = layout.sprites['slump' + hair];
    expect([walk.frameWidth, walk.frameHeight]).toEqual([24, 32]);
    expect(walk.actions.walk.frames).toEqual([0, 1, 2, 3]);
    expect(walk.actions.idle.frames).toEqual([4, 5]);
    expect([slump.frameWidth, slump.frameHeight]).toEqual([24, 32]);
    expect(slump.actions.idle.frames).toEqual([0]);
  }
});
