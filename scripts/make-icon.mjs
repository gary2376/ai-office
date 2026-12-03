import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import { blit, canvas } from './art/pixels.mjs';

const sprites = new URL('../public/sprites/', import.meta.url);
const iconset = new URL('../build/icon.iconset', import.meta.url);
const icns = new URL('../build/icon.icns', import.meta.url);
const { sprites: layout } = JSON.parse(await readFile(new URL('layout.json', sprites), 'utf8'));

async function readSprite(sprite) {
  return PNG.sync.read(await readFile(new URL(sprite.file, sprites)));
}

const [room, orange, teal] = await Promise.all([layout.room, layout.charOrange, layout.charTeal].map(readSprite));
const scene = canvas(64, 64);
blit(room, scene, 0, 0, { sx: 208, sy: 56, width: scene.width, height: scene.height });
blit(orange, scene, 9, 25, { width: layout.charOrange.frameWidth });
blit(teal, scene, 31, 25, { width: layout.charTeal.frameWidth });

function iconPng(size) {
  const icon = canvas(size, size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const sourceX = Math.floor((x + 0.5) * scene.width / size);
      const sourceY = Math.floor((y + 0.5) * scene.height / size);
      const source = (sourceY * scene.width + sourceX) * 4;
      scene.data.copy(icon.data, (y * size + x) * 4, source, source + 4);
    }
  }
  return PNG.sync.write(icon);
}

// ICNS element types for each standard iconset slot, including Retina variants.
const slots = [
  [16, 1, 'icp4'], [16, 2, 'ic11'],
  [32, 1, 'icp5'], [32, 2, 'ic12'],
  [128, 1, 'ic07'], [128, 2, 'ic13'],
  [256, 1, 'ic08'], [256, 2, 'ic14'],
  [512, 1, 'ic09'], [512, 2, 'ic10'],
];

function icnsHeader(type, size) {
  const header = Buffer.alloc(8);
  header.write(type, 'ascii');
  header.writeUInt32BE(size, 4);
  return header;
}

const iconsetPath = fileURLToPath(iconset);
await mkdir(iconset, { recursive: true });
const elements = [];
for (const [size, scale, type] of slots) {
  const suffix = scale === 2 ? '@2x' : '';
  const png = iconPng(size * scale);
  await writeFile(`${iconsetPath}/icon_${size}x${size}${suffix}.png`, png);
  elements.push(icnsHeader(type, 8 + png.length), png);
}

try {
  execFileSync('iconutil', ['-c', 'icns', '-o', fileURLToPath(icns), iconsetPath]);
} catch (error) {
  if (error.status !== 1 || !error.stderr?.toString().includes('Invalid Iconset')) throw error;
  // Some macOS environments cannot encode an iconset. Store the same PNGs directly.
  console.warn('iconutil 回報 Invalid Iconset，改用內嵌 PNG 的 ICNS 格式。');
  const size = elements.reduce((total, element) => total + element.length, 8);
  await writeFile(icns, Buffer.concat([icnsHeader('icns', size), ...elements], size));
}
