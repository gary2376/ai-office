const poses = [
  { headX: 0, headY: 0, left: [4, 17], right: [19, 17] },
  { headX: 0, headY: 1, left: [4, 17], right: [19, 17] },
  { headX: 0, headY: 0, left: [5, 15], right: [18, 17] },
  { headX: -1, headY: 0, left: [6, 16], right: [19, 15] },
  { headX: 0, headY: 0, left: [4, 17], right: [18, 15] },
  { headX: 1, headY: 0, left: [5, 16], right: [17, 17] },
];

export function drawCharacter(draw, hair, frame) {
  const { rect, poly, line } = draw;
  const { headX, headY, left, right } = poses[frame];
  const outline = 'personOutline';
  const coat = `${hair}Coat`;
  const coatDark = `${hair}CoatDark`;
  const coatLight = `${hair}CoatLight`;

  // The forearms lead from the wider shoulder line toward the keyboard.
  function arm([handX, handY], side) {
    const elbowX = side === 1 ? 1 : 22;
    poly([
      [handX, handY - 1], [handX + side, handY],
      [handX + side, handY + 4], [elbowX + side * 2, 23],
      [elbowX, 22], [elbowX - side, 19], [handX - side, handY],
    ], outline);
    line(elbowX + side, 21, handX, handY + 2, coat);
    line(elbowX, 20, handX - side, handY + 1, coatLight);
    rect(handX - 1, handY, 3, 2, 'personSkin');
    rect(handX, handY, 1, 1, 'personSkinLight');
  }

  arm(left, 1);
  arm(right, -1);
  poly([[8, 17], [15, 17], [20, 20], [21, 23], [18, 25],
    [5, 25], [2, 23], [3, 20]], outline);
  poly([[8, 18], [15, 18], [19, 20], [20, 23], [17, 24],
    [6, 24], [3, 23], [4, 20]], coat);
  line(6, 24, 17, 24, coatDark);
  line(4, 21, 8, 19, coatLight);
  line(15, 19, 19, 21, coatLight);
  rect(9, 16, 6, 3, 'personSkinDark');
  rect(10, 17, 4, 2, 'personSkin');
  rect(8, 19, 8, 1, coatLight);
  rect(10, 20, 4, 1, coatLight);
  line(5, 22, 8, 20, coatDark);
  line(15, 20, 18, 22, coatDark);
  rect(10, 22, 4, 2, outline);
  rect(11, 22, 2, 1, 'cyan');

  // The ears frame the occiput. All head layers share the same pose offset.
  function headRect(x, y, w, h, color) {
    rect(x + headX, y + headY, w, h, color);
  }
  function headPoly(points, color) {
    poly(points.map(([x, y]) => [x + headX, y + headY]), color);
  }

  headRect(4, 12, 3, 4, outline);
  headRect(17, 12, 3, 4, outline);
  headRect(5, 12, 2, 3, 'personSkin');
  headRect(17, 12, 2, 3, 'personSkin');
  headPoly([[9, 3], [11, 3], [12, 1], [14, 2], [14, 3], [17, 4],
    [19, 6], [20, 7], [21, 7], [19, 9], [19, 13], [17, 16],
    [15, 17], [14, 18], [10, 18], [7, 16], [5, 13], [5, 9],
    [3, 8], [4, 7], [6, 6], [6, 5]], outline);
  headPoly([[9, 4], [12, 4], [13, 2], [13, 4], [16, 5], [18, 7],
    [19, 8], [18, 10], [18, 13], [16, 16], [13, 17], [10, 17],
    [7, 15], [6, 12], [6, 9], [5, 8], [7, 6]], `${hair}HairDark`);
  headPoly([[9, 4], [12, 4], [13, 3], [13, 4], [16, 5], [18, 7],
    [18, 9], [17, 11], [17, 13], [15, 12], [14, 15], [12, 13],
    [11, 15], [9, 13], [8, 14], [7, 11], [6, 9], [7, 6]], `${hair}Hair`);
  headPoly([[9, 5], [13, 4], [13, 5], [16, 6], [17, 8], [14, 7],
    [13, 8], [12, 7], [10, 9], [9, 8], [7, 9], [7, 7]], `${hair}HairLight`);
  headRect(9, 6, 2, 1, `${hair}HairShine`);
  headRect(13, 5, 1, 1, `${hair}HairShine`);
  headRect(15, 8, 1, 1, `${hair}HairLight`);
  for (const x of [4, 17]) {
    headRect(x, 12, 3, 3, 'steelDark');
    headRect(x + 1, 13, 1, 2, 'cyan');
  }
}

export function drawMeetingCharacter({ rect, poly, line }, hair, frame) {
  const coat = `${hair}Coat`;
  const coatDark = `${hair}CoatDark`;
  const coatLight = `${hair}CoatLight`;
  const outline = 'personOutline';

  // The shoes share the bottom-center seat anchor across both frames.
  poly([[5, 17], [11, 17], [15, 20], [15, 25], [12, 26], [9, 24],
    [6, 24], [4, 21]], outline);
  rect(7, 21, 5, 3, coatDark);
  rect(11, 23, 3, 3, 'steel');
  rect(8, 25, 4, 3, outline);
  rect(11, 26, 5, 2, outline);
  rect(12, 26, 3, 1, 'edge');

  poly([[5, 12], [11, 12], [14, 15], [16, 16], [18, 16], [18, 19],
    [13, 20], [11, 18], [10, 22], [5, 21], [3, 18], [3, 15]], outline);
  poly([[5, 13], [11, 13], [13, 15], [12, 17], [10, 17], [9, 21],
    [5, 20], [4, 18], [4, 15]], coat);
  line(5, 14, 9, 14, coatLight);
  line(5, 17, 8, 18, coatDark);
  rect(6, 19, 3, 1, 'cyanDim');
  rect(13, 17, 4, 2, coatDark);
  rect(16, 17, 2, 1, 'personSkinLight');

  const head = (points, color) => poly(points.map(([x, y]) => [x, y + frame]), color);
  head([[6, 3], [8, 2], [10, 2], [11, 1], [12, 3], [14, 4],
    [15, 7], [14, 9], [15, 10], [13, 11], [13, 13], [10, 14],
    [7, 13], [4, 10], [4, 6]], outline);
  head([[6, 5], [10, 3], [13, 5], [14, 8], [13, 9], [14, 10],
    [12, 10], [12, 12], [10, 13], [7, 12], [5, 9], [5, 6]], 'personSkin');
  head([[6, 4], [10, 3], [11, 2], [12, 4], [14, 5], [14, 7],
    [12, 7], [10, 10], [8, 12], [6, 11], [5, 9], [5, 6]], `${hair}HairDark`);
  head([[6, 5], [9, 4], [11, 3], [12, 5], [13, 5], [13, 6],
    [10, 7], [9, 10], [7, 10], [6, 8]], `${hair}Hair`);
  line(7, 5 + frame, 10, 4 + frame, `${hair}HairLight`);
  rect(12, 8 + frame, 2, 1, 'ink');
  rect(7, 8 + frame, 2, 2, 'steelDark');
  rect(7, 8 + frame, 1, 1, 'cyan');
}

export function drawWalkingCharacter({ rect, poly, line, ellipse }, hair, frame) {
  const outline = 'personOutline';
  const coat = `${hair}Coat`;
  const coatDark = `${hair}CoatDark`;
  const coatLight = `${hair}CoatLight`;
  const [front, back, lift] = [[5, -4, 0], [2, -1, 2], [-4, 5, 1], [-1, 2, 2],
    [1, -2, 0], [1, -2, 0]][frame];
  const bob = [0, 1, 0, 1, 0, 1][frame];
  ellipse(3, 28, 19, 4, 'shadow');

  function leg(delta, raised, color) {
    const heel = 10 + delta;
    const foot = 29 - raised;
    poly([[9, 19], [14, 19], [heel + 3, foot], [heel + 5, foot],
      [heel + 5, foot + 2], [heel, foot + 2], [heel - 1, foot], [8, 23]], outline);
    line(11, 22, heel + 1, foot - 1, color);
    rect(heel + 1, foot, 4, 1, 'steelLight');
  }

  leg(back, frame < 4 && frame !== 2 ? lift : 0, 'steelDark');
  leg(front, frame === 2 ? lift : 0, 'steel');
  poly([[8, 12 + bob], [13, 12 + bob], [16, 15], [15, 21],
    [10, 23], [6, 20], [6, 15]], outline);
  poly([[8, 13 + bob], [13, 13 + bob], [15, 15], [14, 20],
    [10, 22], [7, 20], [7, 15]], coat);
  line(8, 15, 12, 14 + bob, coatLight);
  rect(7, 18, 2, 3, coatDark);
  const handX = 12 - Math.round(front / 2);
  line(11, 16, handX, 21, outline);
  line(12, 16, handX + 1, 20, coatLight);
  rect(handX, 20, 2, 2, 'personSkin');
  rect(8, 19, 2, 1, 'cyanDim');

  const head = (points, color) => poly(points.map(([x, y]) => [x, y + bob]), color);
  head([[6, 4], [9, 2], [11, 3], [12, 1], [14, 3], [17, 4], [18, 7],
    [17, 9], [19, 10], [17, 11], [16, 13], [12, 15], [8, 13], [5, 10], [5, 6]], outline);
  head([[10, 5], [15, 5], [17, 7], [16, 9], [18, 10],
    [16, 10], [15, 13], [12, 14], [9, 12]], 'personSkin');
  head([[6, 6], [9, 3], [12, 4], [13, 3], [16, 5], [17, 6], [14, 7],
    [13, 9], [11, 8], [10, 12], [8, 12], [6, 10]], `${hair}HairDark`);
  head([[7, 6], [9, 4], [12, 5], [13, 4], [16, 6], [13, 6], [10, 8], [8, 10], [7, 9]], `${hair}Hair`);
  line(8, 6 + bob, 10, 5 + bob, `${hair}HairLight`);
  rect(8, 9 + bob, 3, 2, 'steelDark');
  rect(9, 9 + bob, 1, 2, 'cyan');
  rect(15, 8 + bob, 2, 1, 'ink');
}

export function drawSlumpedCharacter({ rect, poly, line }, hair) {
  const outline = 'personOutline';
  // The head rests on crossed sleeves at the keyboard, with shoulders lower against the seat.
  poly([[2, 13], [4, 10], [7, 9], [17, 9], [21, 11], [23, 14], [21, 18],
    [18, 19], [16, 25], [6, 25], [3, 22], [3, 18], [1, 16]], outline);
  poly([[3, 13], [5, 11], [8, 11], [17, 10], [21, 12], [22, 14], [21, 16],
    [17, 17], [16, 23], [6, 24], [4, 21], [5, 17], [2, 15]], `${hair}Coat`);
  line(5, 19, 8, 22, `${hair}CoatLight`);
  line(12, 22, 16, 21, `${hair}CoatDark`);
  rect(17, 11, 4, 2, 'personSkinDark');
  rect(4, 13, 4, 2, 'personSkin');
  poly([[8, 9], [10, 6], [13, 5], [16, 6], [19, 8], [19, 11],
    [17, 14], [14, 15], [9, 14], [7, 12]], outline);
  poly([[8, 10], [10, 7], [13, 6], [16, 7], [18, 9], [17, 12], [14, 14], [10, 13]], `${hair}HairDark`);
  poly([[9, 10], [11, 7], [14, 7], [17, 9], [17, 10], [14, 12], [10, 12]], `${hair}Hair`);
  line(10, 10, 13, 8, `${hair}HairLight`);
  rect(15, 12, 3, 2, 'steelDark');
  rect(16, 12, 1, 1, 'cyan');
}
