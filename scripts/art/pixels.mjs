import { PNG } from 'pngjs';
import { palette } from './palette.mjs';

export function canvas(width, height) {
  return new PNG({ width, height });
}

export function brush(png) {
  function dot(x, y, color) {
    if (x < 0 || y < 0 || x >= png.width || y >= png.height) return;
    const rgba = palette[color];
    if (!rgba) throw new Error(`Unknown palette color: ${color}`);
    png.data.set(rgba, (y * png.width + x) * 4);
  }

  function rect(x, y, width, height, color) {
    for (let row = y; row < y + height; row++)
      for (let col = x; col < x + width; col++) dot(col, row, color);
  }

  function line(x, y, endX, endY, color) {
    const dx = Math.abs(endX - x);
    const dy = -Math.abs(endY - y);
    const stepX = Math.sign(endX - x);
    const stepY = Math.sign(endY - y);
    let error = dx + dy;
    while (true) {
      dot(x, y, color);
      if (x === endX && y === endY) break;
      const twice = 2 * error;
      if (twice >= dy) {
        error += dy;
        x += stepX;
      }
      if (twice <= dx) {
        error += dx;
        y += stepY;
      }
    }
  }

  function poly(points, color) {
    const ys = points.map((point) => point[1]);
    for (let y = Math.min(...ys); y <= Math.max(...ys); y++) {
      const intersections = [];
      for (let i = 0; i < points.length; i++) {
        const [ax, ay] = points[i];
        const [bx, by] = points[(i + 1) % points.length];
        if ((ay > y) !== (by > y)) intersections.push(ax + (y - ay) * (bx - ax) / (by - ay));
      }
      intersections.sort((a, b) => a - b);
      for (let i = 0; i < intersections.length; i += 2)
        rect(Math.ceil(intersections[i]), y, Math.floor(intersections[i + 1]) - Math.ceil(intersections[i]) + 1, 1, color);
    }
    points.forEach(([x, y], i) => line(x, y, ...points[(i + 1) % points.length], color));
  }

  function ellipse(x, y, width, height, color) {
    for (let row = 0; row < height; row++)
      for (let col = 0; col < width; col++)
        if (((col + 0.5) * 2 / width - 1) ** 2 + ((row + 0.5) * 2 / height - 1) ** 2 <= 1)
          dot(x + col, y + row, color);
  }

  return { rect, line, poly, ellipse };
}

export function blit(source, target, x, y, { sx = 0, sy = 0, width = source.width, height = source.height, scale = 1, flipX = false } = {}) {
  for (let row = 0; row < height; row++) {
    for (let col = 0; col < width; col++) {
      const sourceCol = flipX ? width - 1 - col : col;
      const offset = ((sy + row) * source.width + sx + sourceCol) * 4;
      if (!source.data[offset + 3]) continue;
      for (let dy = 0; dy < scale; dy++)
        for (let dx = 0; dx < scale; dx++)
          source.data.copy(target.data, ((y + row * scale + dy) * target.width + x + col * scale + dx) * 4, offset, offset + 4);
    }
  }
}
