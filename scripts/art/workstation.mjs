export function drawProp({ rect, poly, line, ellipse }, frame) {
  switch (frame) {
    case 0:
      rect(4, 2, 4, 4, 'ink');
      rect(5, 3, 2, 2, 'edge');
      poly([[0, 1], [5, 1], [5, 6], [4, 7], [1, 7], [0, 6]], 'ink');
      rect(1, 2, 4, 4, 'steelLight');
      rect(1, 2, 4, 1, 'ice');
      rect(2, 4, 2, 1, 'cyanDim');
      break;
    case 1:
      rect(2, 0, 1, 5, 'amber');
      rect(4, 1, 1, 4, 'cyan');
      rect(5, 0, 1, 5, 'edge');
      rect(1, 3, 6, 5, 'ink');
      rect(2, 4, 4, 3, 'steel');
      rect(2, 4, 4, 1, 'steelLight');
      rect(3, 5, 1, 1, 'amber');
      break;
    case 2:
      rect(1, 7, 6, 1, 'ink');
      line(2, 6, 4, 2, 'steelLight');
      poly([[2, 1], [6, 0], [7, 2], [3, 3]], 'ink');
      line(3, 2, 6, 1, 'warm');
      rect(2, 6, 4, 1, 'steel');
      break;
    case 3:
      poly([[1, 4], [6, 4], [5, 7], [2, 7]], 'ink');
      rect(2, 5, 4, 2, 'steelLight');
      rect(2, 6, 3, 1, 'cyanDim');
      ellipse(0, 1, 4, 3, 'teal');
      ellipse(3, 0, 5, 4, 'leaf');
      rect(3, 2, 1, 3, 'teal');
      break;
    default:
      ellipse(0, 0, 8, 8, 'ink');
      ellipse(1, 1, 6, 6, 'steel');
      ellipse(2, 2, 4, 4, ['workGreen', 'lampGold', 'offlineGray'][frame - 4]);
      rect(3, 2, 2, 1, 'ice');
  }
}

const screens = [16, 37];

export function drawDesk({ rect, poly, line, ellipse }) {
  poly([[5, 23], [65, 23], [70, 28], [70, 43], [66, 47], [5, 47],
    [1, 43], [1, 28]], 'ink');
  poly([[6, 24], [64, 24], [68, 28], [68, 42], [65, 45], [6, 45],
    [3, 42], [3, 28]], 'steel');
  poly([[6, 26], [64, 26], [67, 29], [67, 41], [64, 44], [7, 44],
    [4, 41], [4, 29]], 'steelDark');
  line(4, 40, 8, 44, 'amber');
  line(8, 44, 17, 44, 'amber');
  line(56, 44, 64, 44, 'amber');
  line(64, 44, 67, 41, 'amber');
  line(19, 44, 53, 44, 'cyanDim');
  ellipse(9, 32, 55, 12, 'shadow');

  rect(7, 25, 16, 15, 'ink');
  rect(8, 26, 13, 13, 'steel');
  rect(8, 28, 2, 11, 'steelLight');
  rect(18, 28, 3, 11, 'steelDark');
  rect(49, 24, 16, 17, 'ink');
  for (const y of [27, 33]) {
    rect(50, y, 13, 5, 'steel');
    rect(50, y, 13, 1, 'steelLight');
    rect(54, y + 2, 5, 1, 'amber');
    rect(61, y + 2, 1, 1, 'cyanDim');
  }

  poly([[8, 13], [63, 13], [68, 18], [68, 27], [3, 27], [3, 18]], 'ink');
  poly([[8, 14], [63, 14], [67, 18], [67, 23], [4, 23], [4, 18]], 'steel');
  line(8, 14, 62, 14, 'steelLight');
  line(4, 18, 8, 14, 'edge');
  line(63, 14, 67, 18, 'edge');
  rect(5, 21, 62, 1, 'steelDark');
  rect(4, 23, 63, 1, 'edge');
  rect(4, 24, 63, 2, 'steelDark');
  for (const x of [7, 51]) {
    rect(x, 24, 13, 2, 'amberDim');
    rect(x + 1, 24, 11, 1, 'amber');
    rect(x + 2, 24, 6, 1, 'warm');
  }

  ellipse(6, 18, 10, 3, 'ink');
  line(10, 19, 7, 12, 'ink');
  line(7, 12, 10, 7, 'ink');
  line(11, 19, 8, 12, 'steelLight');
  line(8, 12, 11, 7, 'edge');
  poly([[8, 7], [14, 4], [16, 5], [15, 8], [10, 10]], 'ink');
  line(10, 7, 14, 5, 'steelLight');
  line(10, 8, 14, 6, 'warm');
  for (const [frame, x, y] of [[0, 14, 14], [1, 55, 14], [3, 60, 7]]) {
    const at = {
      rect: (a, b, w, h, color) => rect(x + a, y + b, w, h, color),
      line: (a, b, c, d, color) => line(x + a, y + b, x + c, y + d, color),
      poly: (points, color) => poly(points.map(([a, b]) => [x + a, y + b]), color),
      ellipse: (a, b, w, h, color) => ellipse(x + a, y + b, w, h, color),
    };
    drawProp(at, frame);
  }

  for (const x of screens) {
    rect(x + 8, 12, 3, 5, 'ink');
    rect(x + 9, 13, 1, 3, 'edge');
    rect(x + 5, 16, 10, 2, 'ink');
    rect(x + 6, 16, 8, 1, 'steelLight');
    poly([[x + 1, 1], [x + 18, 1], [x + 19, 2], [x + 19, 13],
      [x, 13], [x, 2]], 'ink');
    rect(x + 1, 2, 18, 11, 'steelLight');
    rect(x + 2, 3, 16, 8, 'screenOff');
    rect(x + 2, 3, 16, 1, 'screenGlass');
    rect(x + 2, 11, 16, 1, 'steelDark');
    rect(x + 15, 12, 2, 1, 'offlineGray');
  }

  rect(25, 19, 22, 4, 'ink');
  for (let x = 26; x < 46; x += 2) rect(x, 20, 1, 1, 'edge');
  rect(30, 21, 12, 1, 'steelLight');

  rect(34, 37, 4, 8, 'ink');
  rect(35, 39, 2, 5, 'steelLight');
  line(29, 45, 35, 43, 'ink');
  line(37, 43, 43, 45, 'ink');
  rect(28, 45, 3, 2, 'ink');
  rect(42, 45, 3, 2, 'ink');
  rect(35, 45, 2, 2, 'ink');
  rect(24, 32, 24, 5, 'ink');
  rect(25, 33, 3, 2, 'steelLight');
  rect(44, 33, 3, 2, 'steelLight');
  poly([[30, 30], [42, 30], [45, 33], [45, 38], [42, 41],
    [30, 41], [27, 38], [27, 33]], 'ink');
  poly([[30, 31], [42, 31], [44, 33], [44, 38], [42, 40],
    [30, 40], [28, 38], [28, 33]], 'edge');
  rect(30, 33, 12, 6, 'steelDark');
  rect(31, 33, 10, 1, 'steelLight');
  rect(31, 37, 10, 1, 'cyanDim');
}

export function drawMonitor({ rect }, frame) {
  const [left, right] = screens;
  for (const x of screens) {
    rect(x + 2, 3, 16, 8, 'screenOn');
    rect(x + 2, 3, 16, 1, 'cyanDim');
    rect(x + 3, 4, 1, 6, 'screenHeader');
    rect(x + 15, 12, 2, 1, 'workGreen');
  }
  rect(left + 5, 5, 9, 1, 'cyan');
  rect(left + 7, 7, 8, 1, 'codeBlue');
  rect(left + 6, 9, 4, 1, 'codeLilac');
  rect(left + 11, 9, 2 + frame, 1, 'codeGreen');
  for (const [index, height] of [2, 4, 3, 2 + frame, 5].entries()) {
    rect(right + 5 + index * 2, 10 - height, 1, height, 'codeBlue');
  }
}
