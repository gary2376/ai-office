import { drawMeetingRoom } from './meeting-room.mjs';

function clipped(x, y, w, h, cut) {
  const right = x + w - 1;
  const bottom = y + h - 1;
  return [[x + cut, y], [right - cut, y], [right, y + cut],
    [right, bottom - cut], [right - cut, bottom], [x + cut, bottom],
    [x, bottom - cut], [x, y + cut]];
}

function frame({ poly, line }, x, y, w, h, fill, light, cut = 5) {
  poly(clipped(x, y, w, h, cut), 'ink');
  poly(clipped(x + 1, y + 1, w - 2, h - 2, cut), 'steelLight');
  poly(clipped(x + 2, y + 2, w - 4, h - 4, cut - 1), 'steelDark');
  poly(clipped(x + 4, y + 4, w - 8, h - 8, cut - 1), 'shadow');
  poly(clipped(x + 5, y + 5, w - 10, h - 10, cut - 1), fill);
  line(x + cut + 1, y + 1, x + cut + 10, y + 1, light);
  line(x + w - cut - 11, y + h - 2, x + w - cut - 2, y + h - 2, light);
}

function vent({ rect }, x, y, w, h, rim = 'steel') {
  rect(x, y, w, h, 'ink');
  rect(x + 1, y + 1, w - 2, 1, rim);
  rect(x + 1, y + h - 2, w - 2, 1, rim);
  for (let step = 2; step < w - 2; step += 3) rect(x + step, y + 2, 1, h - 4, 'steelDark');
}

const D = 20; // extra wall height so the whiteboard can hold more todos

function shifted(draw, dy) {
  return {
    rect: (x, y, ...a) => draw.rect(x, y + dy, ...a),
    line: (x, y, ex, ey, c) => draw.line(x, y + dy, ex, ey + dy, c),
    poly: (pts, c) => draw.poly(pts.map(([x, y]) => [x, y + dy]), c),
    ellipse: (x, y, ...a) => draw.ellipse(x, y + dy, ...a),
  };
}

function drawShell({ rect, poly, line }, { width, height }) {
  rect(0, 0, width, height, 'ink');
  poly(clipped(3, 3, width - 6, height - 6, 12), 'steel');
  poly(clipped(5, 5, width - 10, height - 10, 12), 'steelDark');
  poly(clipped(7, 7, width - 14, height - 14, 11), 'panel');

  for (const x of [9, 91, 160, 332, 364, 447]) {
    rect(x, 15, 4, 72 + D, 'shadow');
    rect(x + 1, 15, 1, 69 + D, 'steel');
    rect(x + 2, 36, 1, 12, 'cyanDim');
    rect(x + 2, 36, 1, 4, 'cyan');
  }
  rect(9, 82 + D, 439, 7, 'shadow');
  rect(9, 83 + D, 439, 1, 'steel');
  rect(9, 88 + D, 439, 1, 'steelLight');

  // A bank of inset panels gives the room a shallow perspective.
  poly([[8, 90 + D], [width - 9, 90 + D], [width - 9, height - 16],
    [width - 18, height - 8], [17, height - 8], [8, height - 17]], 'floor');
  for (const y of [91, 109, 132, 160, 193, 227, 260].map((v) => v + D)) {
    line(10, y, width - 11, y, 'shadow');
    line(11, y + 1, width - 12, y + 1, 'steelDark');
  }
  for (const x of [45, 92, 144, 196, 248, 300, 352, 404, 448, 491, 544, 581]) {
    const bottomX = Math.round(width / 2 + (x - width / 2) * 1.11);
    line(x, 90 + D, Math.max(9, Math.min(width - 10, bottomX)), 260 + D, 'shadow');
    line(x + 1, 91 + D, Math.max(10, Math.min(width - 9, bottomX + 1)), 259 + D, 'steelDark');
  }

  for (const [x, y, w] of [[11, 108, 19], [91, 156, 22], [195, 159, 19],
    [303, 160, 17], [416, 126, 25], [408, 229, 28], [104, 248, 37], [345, 248, 32]]) {
    vent({ rect }, x, y + D, w, 6, y < 150 ? 'amberDim' : 'steel');
  }
  for (const [x, y] of [[74, 98], [109, 164], [197, 235], [242, 157], [318, 102], [407, 196]]) {
    rect(x, y + D, 2, 1, 'steelLight');
    rect(x + 4, y + D, 1, 1, 'steelLight');
  }
  for (const [x, y, length] of [
    [99, 93, 30], [249, 93, 17], [384, 93, 21],
    [137, 134, 16], [219, 134, 25], [365, 134, 15],
    [123, 162, 29], [245, 162, 18], [369, 162, 18], [423, 162, 11],
    [105, 195, 21], [209, 195, 38], [312, 195, 24], [420, 195, 18],
    [163, 229, 21], [275, 229, 20], [366, 229, 34],
    [117, 252, 17], [205, 252, 31], [349, 254, 21],
  ]) {
    rect(x, y + D, length, 1, 'steel');
    rect(x, y + D, 5, 1, 'steelLight');
    rect(x - 1, y + 1 + D, 1, 2, 'steel');
  }

  for (const [x, w] of [[27, 35], [171, 31], [322, 30], [405, 24]]) {
    rect(x, 4, w, 1, 'cyan');
    rect(x + 2, 5, w - 4, 1, 'cyanDim');
  }
  for (const [x, w] of [[41, 41], [174, 20], [391, 32], [566, 22]]) {
    rect(x, height - 6, w, 1, 'cyan');
    rect(x + 2, height - 7, w - 4, 1, 'cyanDim');
  }
}

function windowView(draw, x, y, w, h, variant) {
  const { rect, poly, line, ellipse } = draw;
  frame(draw, x, y, w, h, 'night', 'cyanDim');
  const left = x + 6;
  const top = y + 6;
  const bottom = y + h - 6;
  const innerWidth = w - 12;

  for (let i = 0; i < 26; i++) {
    const sx = 3 + (i * 23 + variant * 13) % (innerWidth - 6);
    const sy = 2 + (i * i * 3 + i) % 29;
    rect(left + sx, top + sy, 1, 1, i % 6 === 0 ? 'edge' : 'skylineLight');
  }
  poly([[left, bottom - 21], [left + 12, bottom - 24], [left + 21, bottom - 21],
    [left + 36, bottom - 27], [left + innerWidth - 1, bottom - 19],
    [left + innerWidth - 1, bottom - 1], [left, bottom - 1]], 'skyline');

  for (let i = 0; i < 11; i++) {
    const bx = left + 1 + Math.floor(i * (innerWidth - 7) / 11);
    const bh = 7 + (i * 19 + variant * 3) % 24;
    const by = bottom - bh;
    const bw = 3 + (i % 3);
    rect(bx, by, bw, bh, i % 2 ? 'night' : 'skylineLight');
    rect(bx, by, 1, bh, 'skyline');
    if (i % 3 === 1) {
      line(bx + 1, by - 5, bx + 1, by, 'skylineLight');
      rect(bx + 1, by - 6, 1, 1, 'amber');
    }
    for (let wy = by + 3; wy < bottom - 1; wy += 4) {
      rect(bx + 1, wy, bw - 2, 1, (wy + i) % 3 ? 'cyanDim' : 'amberDim');
    }
  }
  for (const i of [13, 35]) {
    const bx = left + i + variant * 3;
    rect(bx, bottom - 12, 6, 12, 'ink');
    rect(bx + 1, bottom - 10, 3, 1, 'amberDim');
    rect(bx + 1, bottom - 5, 4, 1, 'cyan');
  }

  const ufoX = left + 11 + variant * 18;
  const ufoY = top + 13 - variant * 4;
  ellipse(ufoX, ufoY + 1, 17, 7, 'ink');
  ellipse(ufoX + 5, ufoY, 7, 4, 'skylineLight');
  ellipse(ufoX, ufoY + 3, 17, 3, 'edge');
  rect(ufoX + 4, ufoY + 5, 9, 1, 'cyan');
  rect(ufoX + 7, ufoY + 6, 3, 1, 'amber');

  const center = x + Math.floor(w / 2);
  rect(center, top, 2, h - 12, 'shadow');
  rect(center + 2, top, 1, h - 12, 'steel');
  line(left, bottom, left + innerWidth - 1, bottom, 'steelLight');
  line(left + 2, bottom - 1, left + 12, bottom - 1, 'cyanDim');
}

function setupWhiteboard(draw, { x, y, w, h }) {
  const { rect, line, poly } = draw;
  frame(draw, x - 8, y - 8, w + 16, h + 16, 'glass', 'cyan');
  rect(x, y, w, h, 'glass');
  line(x, y - 2, x + w - 1, y - 2, 'cyanDim');
  line(x, y + h + 1, x + w - 1, y + h + 1, 'cyanDim');
  line(x - 3, y + 2, x - 3, y + h - 3, 'cyanDim');
  line(x + w + 2, y + 2, x + w + 2, y + h - 3, 'cyanDim');
  line(x + 13, y - 2, x + w - 14, y - 2, 'cyan');
  line(x + 13, y + h + 1, x + w - 14, y + h + 1, 'cyan');
  line(x - 3, y + 9, x - 3, y + 23, 'cyan');
  line(x + w + 2, y + h - 24, x + w + 2, y + h - 10, 'cyan');
  for (const offset of [3, w - 27]) {
    poly([[x + offset - 2, y + h + 6], [x + offset + 24, y + h + 6],
      [x + offset + 20, y + h + 10], [x + offset + 1, y + h + 10]], 'shadow');
    rect(x + offset, y + h + 6, 22, 1, 'amberDim');
    rect(x + offset + 2, y + h + 7, 17, 1, 'amber');
  }
  for (const [a, b] of [[-6, -2], [w + 5, -2], [-6, h + 1], [w + 5, h + 1]]) {
    rect(x + a, y + b, 1, 1, 'ice');
  }
}

const glyphs = {
  '0': [7, 5, 5, 5, 7], '1': [2, 6, 2, 2, 7], '2': [7, 1, 7, 4, 7],
  '3': [7, 1, 7, 1, 7], '4': [5, 5, 7, 1, 1], '5': [7, 4, 7, 1, 7],
  '6': [7, 4, 7, 5, 7], A: [2, 5, 7, 5, 5], G: [7, 4, 5, 5, 7],
  E: [7, 4, 6, 4, 7], N: [5, 7, 7, 7, 5], T: [7, 2, 2, 2, 2],
  I: [7, 2, 2, 2, 7],
};

function pixelText(rect, word, x, y, color) {
  Array.from(word).forEach((letter, i) => {
    glyphs[letter].forEach((bits, row) => {
      for (let col = 0; col < 3; col++) {
        if (bits & (4 >> col)) rect(x + i * 4 + col, y + row, 1, 1, color);
      }
    });
  });
}

function manual({ rect, poly }, x, y, w, h, color, emblem) {
  poly(clipped(x, y, w, h, 2), 'ink');
  poly(clipped(x + 1, y + 1, w - 2, h - 2, 2), 'steelDark');
  rect(x + 1, y + 3, 2, h - 6, color);
  rect(x + 3, y + h - 3, w - 5, 1, 'steel');
  const center = x + Math.floor(w / 2);
  if (emblem === 'chip') {
    rect(center - 3, y + 6, 7, 7, 'cyanDim');
    rect(center - 2, y + 7, 5, 5, 'shadow');
    for (const pin of [-2, 0, 2]) {
      rect(center + pin, y + 5, 1, 1, 'cyan');
      rect(center + pin, y + 13, 1, 1, 'cyan');
      rect(center - 4, y + 9 + pin, 1, 1, 'cyan');
      rect(center + 4, y + 9 + pin, 1, 1, 'cyan');
    }
    rect(center - 1, y + 8, 3, 3, 'cyan');
  } else if (emblem === 'gear') {
    rect(center - 4, y + 8, 9, 3, 'edge');
    rect(center - 1, y + 5, 3, 9, 'edge');
    rect(center - 3, y + 6, 7, 7, 'edge');
    rect(center - 1, y + 8, 3, 3, 'steelDark');
  } else {
    pixelText(rect, emblem, center - Math.floor((emblem.length * 4 - 1) / 2), y + 6, 'ice');
  }
}

function spines({ rect }, x, y, count) {
  for (let i = 0; i < count; i++) {
    const h = 12 + i % 3 * 2;
    const bx = x + i * 5;
    rect(bx, y - h, 4, h, 'steel');
    rect(bx, y - h + 1, 1, h - 2, i % 2 ? 'cyanDim' : 'amberDim');
    rect(bx + 1, y - h + 3, 2, 1, 'edge');
    rect(bx + 1, y - 4, 2, 1, 'steelLight');
  }
}

function drawShelf(draw, { x, y, w, h }) {
  const { rect, line } = draw;
  frame(draw, x, y, w, h, 'shadow', 'cyan');
  for (const offset of [26, 54, 82]) {
    rect(x + 6, y + offset, w - 12, 4, 'ink');
    rect(x + 6, y + offset, w - 12, 1, 'steelLight');
    rect(x + 11, y + offset + 1, w - 22, 1, 'amberDim');
    rect(x + 19, y + offset + 1, w - 38, 1, 'amber');
  }
  for (const [dx, dy, width, shade, emblem] of [
    [25, 7, 17, 'cyanDim', 'AI'], [10, 35, 26, 'amberDim', 'AGENT'],
    [39, 35, 18, 'cyanDim', 'gear'], [23, 63, 19, 'cyanDim', 'chip'],
    [45, 63, 15, 'amberDim', 'AI'],
  ]) {
    manual(draw, x + dx, y + dy, width, 19, shade, emblem);
  }
  spines(draw, x + 9, y + 26, 3);
  spines(draw, x + 47, y + 26, 3);
  spines(draw, x + 61, y + 54, 1);
  spines(draw, x + 9, y + 82, 2);
  spines(draw, x + 62, y + 82, 1);
  line(x + 2, y + 13, x + 2, y + h - 13, 'cyanDim');
  line(x + w - 3, y + 15, x + w - 3, y + 23, 'cyan');
}

function drawLocker(draw, { x, y, w, h, cells }) {
  const { rect, line, poly } = draw;
  frame(draw, x, y, w, h, 'shadow', 'cyan');
  for (const { id, x: cellX, y: cellY, w: cellWidth, h: cellHeight } of cells) {
    poly(clipped(cellX, cellY, cellWidth, cellHeight, 3), 'ink');
    poly(clipped(cellX + 1, cellY + 1, cellWidth - 2, cellHeight - 2, 3), 'steelLight');
    poly(clipped(cellX + 2, cellY + 2, cellWidth - 4, cellHeight - 4, 2), 'steel');
    rect(cellX + 6, cellY + 5, 17, 9, 'steelDark');
    rect(cellX + 7, cellY + 6, 15, 7, 'edge');
    pixelText(rect, '0' + id, cellX + 11, cellY + 7, 'ink');
    rect(cellX + 5, cellY + 16, 4, 9, 'shadow');
    rect(cellX + 5, cellY + 17, 1, 6, 'edge');
    rect(cellX + 20, cellY + 16, 8, 12, 'ink');
    rect(cellX + 21, cellY + 17, 6, 2, 'cyan');
    for (let keyRow = 20; keyRow < 27; keyRow += 2) {
      for (const keyCol of [21, 23, 25]) rect(cellX + keyCol, cellY + keyRow, 1, 1, 'steelLight');
    }
    line(cellX + 10, cellY + 29, cellX + 18, cellY + 29, 'steelDark');
    line(cellX + 10, cellY + 30, cellX + 18, cellY + 30, 'steelLight');
    rect(cellX + 3, cellY + 3, 1, 1, 'edge');
    rect(cellX + 28, cellY + 30, 1, 1, 'edge');
  }
}

function drawPlant({ rect, line, ellipse, poly }, x, y) {
  ellipse(x - 9, y + 7, 20, 5, 'shadow');
  poly([[x - 7, y], [x + 7, y], [x + 5, y + 8], [x + 3, y + 10],
    [x - 4, y + 10], [x - 6, y + 7]], 'ink');
  rect(x - 5, y + 1, 10, 5, 'steel');
  rect(x - 3, y + 2, 2, 6, 'steelLight');
  ellipse(x - 7, y - 2, 14, 4, 'edge');
  ellipse(x - 5, y - 1, 10, 2, 'shadow');
  rect(x + 3, y + 7, 1, 1, 'amber');
  for (const [dx, dy, tipX, tipY] of [[-6, -9, -13, -10], [5, -10, 12, -13],
    [-5, -16, -12, -19], [3, -17, 6, -23], [2, -13, 13, -18], [-1, -14, -2, -24]]) {
    line(x, y - 1, x + dx, y + dy, 'teal');
    poly([[x + dx - 3, y + dy - 3], [x + tipX, y + tipY],
      [x + dx + 3, y + dy + 2], [x + dx + 1, y + dy + 3]], 'foliageDark');
    line(x + dx, y + dy, x + tipX, y + tipY, 'leaf');
    rect(x + tipX, y + tipY, 1, 1, 'foliageLight');
  }
}

function wallDisplay(draw) {
  const { rect, line, ellipse } = draw;
  frame(draw, 335, 23, 28, 24, 'glass', 'cyanDim', 3);
  const points = [[343, 34], [347, 29], [354, 30], [357, 36], [350, 40], [349, 33]];
  for (const [a, b] of [[0, 1], [1, 2], [2, 3], [3, 4], [4, 0], [0, 5], [1, 5], [2, 5], [3, 5], [4, 5]]) {
    line(...points[a], ...points[b], 'cyanDim');
  }
  for (const [x, y] of points) rect(x, y, 1, 1, 'ice');
  rect(338, 50, 23, 30, 'shadow');
  rect(336, 67, 27, 3, 'steelLight');
  rect(338, 70, 23, 12, 'steel');
  rect(341, 72, 17, 1, 'steelDark');
  rect(347, 74, 5, 1, 'amber');
  ellipse(343, 52, 14, 13, 'ink');
  ellipse(344, 53, 11, 10, 'skylineLight');
  rect(348, 54, 3, 2, 'leaf');
  rect(349, 57, 4, 2, 'cyanDim');
  line(341, 60, 358, 56, 'amber');
  line(344, 63, 356, 61, 'amberDim');
  rect(349, 63, 2, 3, 'amberDim');
  rect(345, 66, 10, 1, 'amber');
}

export function drawRoom(draw, layout) {
  drawShell(draw, layout);
  const wall = shifted(draw, D / 2);
  windowView(wall, 94, 19, 65, 62, 0);
  windowView(wall, 368, 25, 72, 56, 1);
  setupWhiteboard(draw, layout.whiteboardText);
  drawShelf(draw, layout.bookshelf);
  drawLocker(draw, layout.locker);
  wallDisplay(wall);
  drawPlant(draw, 107, 85 + D);
  drawPlant(draw, 430, 86 + D);
  for (const room of layout.meetingRooms) drawMeetingRoom(draw, room);
}
