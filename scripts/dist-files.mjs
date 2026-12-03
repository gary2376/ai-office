import { lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

export const rendererFiles = ['index.html', 'style.css'];
const bundles = ['main.cjs', 'preload.cjs', 'renderer.js'];
export const sprites = [
  'char-gray.png', 'char-orange.png', 'char-teal.png', 'desk-monitor-on.png',
  'desk.png', 'layout.json', 'meeting-orange.png',
  'meeting-teal.png', 'props.png', 'room.png',
  'slump-gray.png', 'slump-orange.png', 'slump-teal.png', 'walk-gray.png', 'walk-orange.png', 'walk-teal.png',
];
const distFiles = new Set([...bundles, ...rendererFiles, ...sprites.map((name) => 'sprites/' + name)]);

export function validateDistEntry(path, stats) {
  if (stats.isSymbolicLink()) throw new Error(`dist 含有符號連結：${path || '.'}`);
  if (!stats.isFile() && !stats.isDirectory()) throw new Error(`dist 含有特殊檔案：${path || '.'}`);
  if (stats.isDirectory() ? path !== '' && path !== 'sprites' : !distFiles.has(path)) {
    throw new Error(`dist 含有未允許的項目：${path || '.'}`);
  }
}

export function validateDist(directory, path = '') {
  const entry = join(directory, path);
  const stats = lstatSync(entry);
  validateDistEntry(path, stats);
  if (stats.isDirectory()) {
    for (const name of readdirSync(entry)) validateDist(directory, path ? `${path}/${name}` : name);
  }
}
