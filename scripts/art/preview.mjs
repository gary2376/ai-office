import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { PNG } from 'pngjs';
import { blit, brush, canvas } from './pixels.mjs';

const sprites = new URL('../../public/sprites/', import.meta.url);
const local = new URL('../../local/', import.meta.url);
const layout = JSON.parse(readFileSync(new URL('layout.json', sprites), 'utf8'));
const scene = canvas(layout.width, layout.height);
const sheets = new Map();

function draw({ file, frameWidth, frameHeight, actions }, action, x, y, pose = 0, flipX = false) {
  if (!sheets.has(file)) sheets.set(file, PNG.sync.read(readFileSync(new URL(file, sprites))));
  blit(sheets.get(file), scene, x, y, {
    sx: actions[action].frames[pose] * frameWidth,
    width: frameWidth,
    height: frameHeight,
    flipX,
  });
}

const { sprites: office, meetingRooms, meetingSprites } = layout;
draw(office.room, 'background', 0, 0);
for (const { id, x, y } of layout.desks) {
  draw(office.desk, 'empty', x, y);
  if (id > 3) continue;
  draw(office.deskMonitorOn, 'on', x, y);
  const { x: dx, y: dy } = layout.characterOffset;
  if (id === 3) {
    draw(office.slumpGray, 'idle', x + dx, y + dy);
    continue;
  }
  draw(id === 1 ? office.charOrange : office.charTeal, id === 1 ? 'working' : 'idle', x + dx, y + dy);
}

for (const [room, hair] of [
  [meetingRooms[0], 'orange'], [meetingRooms[1], 'teal'],
]) {
  const sprite = meetingSprites[hair];
  for (const [index, { x, y }] of room.seats.entries()) {
    draw(sprite, 'idle', x - sprite.frameWidth / 2, y - sprite.frameHeight, index % 2, x > room.x + room.w / 2);
  }
}

for (const [sprite, x, y, pose, flip] of [
  [office.walkOrange, 202, 176, 0, false], [office.walkTeal, 314, 226, 1, true],
  [office.walkGray, 255, 262, 2, false],
]) {
  draw(sprite, 'walk', x - 12, y - 32, pose, flip);
  const { rect } = brush(scene);
  rect(x - 6, y - 35, 12, 7, 'ink');
  [[-4, 2], [-3, 3], [-2, 4], [-1, 3], [0, 2], [1, 1], [2, 0]]
    .forEach(([dx, dy]) => rect(x + dx, y - 34 + dy, 2, 2, 'workGreen'));
}

mkdirSync(local, { recursive: true });
writeFileSync(new URL('preview-scene.png', local), PNG.sync.write(scene));
const enlarged = canvas(scene.width * 3, scene.height * 3);
blit(scene, enlarged, 0, 0, { scale: 3 });
writeFileSync(new URL('preview-scene-x3.png', local), PNG.sync.write(enlarged));
