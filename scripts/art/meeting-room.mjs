function drawTable({ rect, line, poly }, glow, glowDim, columns) {
  const top = [[23, 45], [143, 45], [151, 51], [151, 62], [143, 68],
    [23, 68], [15, 62], [15, 51]];
  poly(top.map(([x, y]) => [x, y + 3]), 'shadow');
  poly(top.map(([x, y]) => [x, y + 2]), 'steelDark');
  poly(top, 'steelLight');
  poly([[24, 47], [142, 47], [149, 52], [149, 61], [142, 66],
    [24, 66], [17, 61], [17, 52]], 'steel');
  line(24, 46, 142, 46, glow);
  line(24, 67, 142, 67, glowDim);

  rect(34, 53, 99, 8, 'steelDark');
  rect(37, 54, 93, 6, 'panel');
  for (const x of columns) {
    for (const y of [49, 62]) {
      rect(x - 5, y, 11, 3, 'shadow');
      rect(x - 3, y + 1, 4, 1, glowDim);
      rect(x + 3, y + 1, 1, 1, glow);
    }
  }
  for (const [x, h] of [[54, 2], [58, 3], [62, 4], [66, 2], [70, 3]]) {
    rect(x, 59 - h, 2, h, glow);
  }
  line(77, 57, 120, 57, glowDim);
  for (const x of [84, 100, 114]) rect(x, 56, 3, 3, glow);
}

function drawChair({ rect, line, poly, ellipse }, x, y, facesRight) {
  const mirror = facesRight ? 1 : -1;
  const points = (shape) => shape.map(([dx, dy]) => [x + dx * mirror, y + dy]);
  ellipse(x - 11, y - 4, 23, 7, 'shadow');
  rect(x - 1, y - 7, 3, 7, 'ink');
  line(x, y - 4, x - 8, y, 'ink');
  line(x, y - 4, x + 8, y, 'ink');
  line(x, y - 4, x - 6, y - 1, 'steelLight');
  line(x, y - 4, x + 6, y - 1, 'steelLight');
  rect(x - 9, y, 3, 2, 'ink');
  rect(x + 7, y, 3, 2, 'ink');

  poly(points([[-13, -21], [-9, -23], [-6, -21], [-3, -13],
    [6, -13], [10, -10], [10, -7], [5, -4], [-6, -4],
    [-9, -7], [-10, -11], [-14, -18]]), 'ink');
  poly(points([[-12, -20], [-9, -21], [-7, -19], [-4, -11],
    [-6, -8], [-9, -10], [-13, -18]]), 'steelLight');
  poly(points([[-11, -19], [-9, -20], [-7, -17], [-5, -12],
    [-6, -10], [-8, -11], [-12, -17]]), 'steelDark');
  poly(points([[-4, -12], [6, -12], [9, -10], [8, -7],
    [4, -6], [-6, -6], [-8, -8]]), 'steel');
  line(...points([[-5, -7], [6, -8]]).flat(), 'edge');
  line(...points([[-2, -5], [4, -5]]).flat(), 'cyanDim');
}

// Hand-drawn glyphs keep the room signs independent of installed fonts.
const signGlyphs = {
  C: ['01110', '10001', '10000', '10000', '10000', '10001', '01110'],
  l: ['11000', '01000', '01000', '01000', '01000', '01000', '00110'],
  a: ['00000', '00000', '01110', '00001', '01111', '10001', '01111'],
  u: ['00000', '00000', '10001', '10001', '10001', '10011', '01101'],
  d: ['00001', '00001', '01111', '10001', '10001', '10001', '01111'],
  e: ['00000', '00000', '01110', '10001', '11111', '10000', '01111'],
  o: ['00000', '00000', '01110', '10001', '10001', '10001', '01110'],
  x: ['00000', '00000', '10001', '01010', '00100', '01010', '10001'],
  ' ': Array(7).fill('00'),
  '室': ['000100000', '111111111', '100000001', '001111100', '000101000', '001111100', '011111110',
    '000010000', '011111110', '000010000', '111111111'],
};

function drawSign({ rect, line }, width, y, label, glow, ink) {
  const bitmaps = Array.from(label, (letter) => signGlyphs[letter]);
  const lengths = bitmaps.map((bitmap) => bitmap[0].length * (bitmap.length === 7 ? 2 : 1));
  const textWidth = lengths.reduce((total, glyphWidth) => total + glyphWidth + 2, -2);
  let cursor = Math.floor((width - textWidth) / 2);
  rect(cursor - 6, y, textWidth + 12, 20, 'ink');
  rect(cursor - 5, y + 1, textWidth + 10, 18, 'steelLight');
  rect(cursor - 4, y + 2, textWidth + 8, 16, 'panel');
  line(cursor - 5, y + 2, cursor - 5, y + 17, glow);
  line(cursor + textWidth + 4, y + 2, cursor + textWidth + 4, y + 17, glow);
  for (const [index, bitmap] of bitmaps.entries()) {
    const scale = bitmap.length === 7 ? 2 : 1;
    const top = y + Math.floor((20 - bitmap.length * scale) / 2);
    for (const [row, bits] of bitmap.entries()) {
      for (let col = 0; col < bits.length; col++) {
        if (bits[col] === '1') rect(cursor + col * scale, top + row * scale, scale, scale, ink);
      }
    }
    cursor += lengths[index] + 2;
  }
}

function roomBrush(draw, { x, y }) {
  return {
    rect: (dx, dy, w, h, color) => draw.rect(x + dx, y + dy, w, h, color),
    line: (ax, ay, bx, by, color) => draw.line(x + ax, y + ay, x + bx, y + by, color),
    ellipse: (dx, dy, w, h, color) => draw.ellipse(x + dx, y + dy, w, h, color),
    poly: (points, color) => draw.poly(points.map(([dx, dy]) => [x + dx, y + dy]), color),
  };
}

export function drawMeetingRoom(draw, room) {
  const { employee, x, y, w, h, seats } = room;
  const local = roomBrush(draw, room);
  const { rect, line, poly } = local;
  const warmRoom = employee === 'claude';
  const glow = warmRoom ? 'amber' : 'cyan';
  const glowDim = warmRoom ? 'amberDim' : 'cyanDim';
  const frame = (inset) => {
    const right = w - 1 - inset;
    const bottom = h - 1 - inset;
    return [[inset + 9, inset], [right - 9, inset], [right, inset + 9],
      [right, bottom - 9], [right - 9, bottom], [inset + 9, bottom],
      [inset, bottom - 9], [inset, inset + 9]];
  };
  poly(frame(0), 'ink');
  poly(frame(2), 'steelLight');
  poly(frame(4), 'steelDark');
  poly(frame(6), 'floor');
  for (const dx of [47, 83, 119]) line(dx, 19, dx, 100, 'steelDark');
  for (const dy of [19, 41, 75, 99]) line(8, dy, w - 9, dy, 'steelDark');

  rect(10, 7, w - 20, 7, 'shadow');
  rect(13, 9, w - 26, 2, 'steel');
  for (const dx of [19, 72, 125]) {
    rect(dx, 9, 22, 2, glowDim);
    rect(dx + 2, 9, 18, 1, glow);
  }
  for (const dx of [7, w - 8]) {
    line(dx, 18, dx, 98, 'edge');
    line(dx, 31, dx, 89, 'cyanDim');
  }

  drawTable(local, glow, glowDim, seats.slice(0, 4).map((seat) => seat.x - x));
  for (const seat of seats) drawChair(local, seat.x - x, seat.y - y, seat.x - x < w / 2);

  // The threshold and door lights mark the entrance below the front row.
  rect(14, h - 22, w - 28, 2, 'steelLight');
  for (const dx of [19, w - 22]) {
    rect(dx, h - 19, 3, 12, 'shadow');
    rect(dx + 1, h - 17, 1, 8, glowDim);
    rect(dx + 1, h - 15, 1, 4, glow);
  }
  drawSign(local, w, h - 21, warmRoom ? 'Claude 室' : 'Codex 室', glow, warmRoom ? 'warm' : 'ice');
}
