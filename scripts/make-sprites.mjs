import { mkdirSync, writeFileSync } from 'node:fs';
import { PNG } from 'pngjs';
import { blit, brush, canvas } from './art/pixels.mjs';
import { drawCharacter, drawMeetingCharacter, drawSlumpedCharacter, drawWalkingCharacter } from './art/characters.mjs';
import { drawRoom } from './art/room.mjs';
import { drawDesk, drawMonitor, drawProp } from './art/workstation.mjs';

const output = new URL('../public/sprites/', import.meta.url);
mkdirSync(output, { recursive: true });

const still = (frame = 0) => ({ frames: [frame], fps: 0 });
const sheet = (file, frameWidth, frameHeight, actions) => ({
  file, frameWidth, frameHeight, actions,
});
const character = (hair) => sheet(`char-${hair}.png`, 24, 32, {
  idle: { frames: [0, 1], fps: 2 },
  working: { frames: [2, 3, 4, 5], fps: 8 },
});

const walk = (hair) => sheet(`walk-${hair}.png`, 24, 32, {
  walk: { frames: [0, 1, 2, 3], fps: 5 },
  idle: { frames: [4, 5], fps: 2 },
});
const slump = (hair) => sheet(`slump-${hair}.png`, 24, 32, { idle: still() });

const width = 624;
const height = 290;
const hairColors = ['orange', 'teal', 'gray'];
const meetingSprites = Object.fromEntries(['orange', 'teal'].map((hair) => [
  hair, sheet(`meeting-${hair}.png`, 20, 28, { idle: { frames: [0, 1], fps: 2 } }),
]));

function meetingRoom(employee, y) {
  const x = 451;
  const columns = [28, 65, 102, 139];
  const seats = [
    ...columns.map((dx) => ({ x: x + dx, y: y + 43 })),
    ...columns.slice().reverse().map((dx) => ({ x: x + dx, y: y + 97 })),
  ];
  return { employee, x, y, w: 167, h: 122, seats };
}

const layout = {
  width,
  height,
  whiteboardText: { x: 173, y: 14, w: 150, h: 94 },
  bookshelf: { x: 12, y: 35, w: 75, h: 92 },
  locker: {
    x: 12, y: 144, w: 75, h: 123,
    cells: Array.from({ length: 6 }, (_, i) => ({
      id: i + 1, x: 16 + (i % 2) * 35, y: 150 + Math.floor(i / 2) * 38, w: 32, h: 34,
    })),
  },
  badge: { x: 390, y: 6, w: 54, h: 18 },
  desks: [123, 199].flatMap((y) => [111, 223, 335].map((x) => ({ x, y, w: 72, h: 48 })))
    .map((rect, i) => ({ id: i + 1, ...rect })),
  lobby: [
    { x: 185, y: 116, w: 36, h: 131 },
    { x: 297, y: 116, w: 36, h: 131 },
    { x: 410, y: 118, w: 36, h: 129 },
    { x: 226, y: 247, w: 179, h: 35 },
  ],
  lobbyWalk: {
    speed: 12, minDistance: 10, minTargetMs: 2000, maxTargetMs: 5000,
    overflow: { x: 420, y: 266, w: 25, h: 12 },
  },
  characterOffset: { x: 24, y: 7 },
  meetingRooms: [meetingRoom('claude', 14), meetingRoom('codex', 152)],
  meetingSprites,
  sprites: {
    room: sheet('room.png', width, height, { background: still() }),
    desk: sheet('desk.png', 72, 48, { empty: still() }),
    deskMonitorOn: sheet('desk-monitor-on.png', 72, 48, { on: { frames: [0, 1], fps: 2 } }),
    charOrange: character('orange'),
    charTeal: character('teal'),
    charGray: character('gray'),
    walkOrange: walk('orange'),
    walkTeal: walk('teal'),
    walkGray: walk('gray'),
    slumpOrange: slump('orange'),
    slumpTeal: slump('teal'),
    slumpGray: slump('gray'),
    props: sheet('props.png', 8, 8, {
      mug: still(0), penHolder: still(1), deskLamp: still(2), plant: still(3),
      workingLight: still(4), idleLight: still(5), offlineLight: still(6),
    }),
  },
};

function render({ file, frameWidth, frameHeight, actions }, paint) {
  const count = Math.max(...Object.values(actions).flatMap(({ frames }) => frames)) + 1;
  const png = canvas(frameWidth * count, frameHeight);
  for (let frame = 0; frame < count; frame++) {
    const tile = canvas(frameWidth, frameHeight);
    paint(brush(tile), frame);
    blit(tile, png, frame * frameWidth, 0);
  }
  writeFileSync(new URL(file, output), PNG.sync.write(png));
}

const { sprites } = layout;
render(sprites.room, (draw) => drawRoom(draw, layout));
render(sprites.desk, drawDesk);
render(sprites.deskMonitorOn, drawMonitor);
render(sprites.charOrange, (draw, frame) => drawCharacter(draw, 'orange', frame));
render(sprites.charTeal, (draw, frame) => drawCharacter(draw, 'teal', frame));
render(sprites.charGray, (draw, frame) => drawCharacter(draw, 'gray', frame));
render(sprites.props, drawProp);
for (const hair of hairColors) {
  const suffix = hair[0].toUpperCase() + hair.slice(1);
  render(sprites['walk' + suffix], (draw, frame) => drawWalkingCharacter(draw, hair, frame));
  render(sprites['slump' + suffix], (draw) => drawSlumpedCharacter(draw, hair));
}
for (const [hair, sprite] of Object.entries(meetingSprites)) {
  render(sprite, (draw, frame) => drawMeetingCharacter(draw, hair, frame));
}
writeFileSync(new URL('layout.json', output), JSON.stringify(layout, null, 2) + '\n');
await import('./art/preview.mjs');
