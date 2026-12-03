import { build } from 'esbuild';
import { cp, mkdir, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { rendererFiles, sprites, validateDist } from './dist-files.mjs';

const root = new URL('../', import.meta.url);
const dist = new URL('dist/', root);

const shared = { absWorkingDir: fileURLToPath(root), bundle: true, target: 'es2022' };
const node = { ...shared, platform: 'node', format: 'cjs', external: ['electron'] };

await build({
  ...shared, platform: 'node', format: 'cjs', target: 'node22',
  entryPoints: ['src/hooks/office-status.ts', 'src/hooks/office-status-codex.ts', 'src/hooks/office-statusline.ts'],
  outdir: 'hooks', outExtension: { '.js': '.cjs' },
});

if (process.argv.includes('--hook-only')) process.exit(0);

await rm(fileURLToPath(dist).replace(/\/$/, ''), { recursive: true, force: true });
await mkdir(new URL('sprites/', dist), { recursive: true });
await Promise.all([
  build({ ...node, entryPoints: ['src/main/index.ts'], outfile: 'dist/main.cjs' }),
  build({ ...node, entryPoints: ['src/main/preload.ts'], outfile: 'dist/preload.cjs' }),
  build({ ...shared, format: 'iife', entryPoints: ['src/renderer/main.ts'], outfile: 'dist/renderer.js' }),
  ...sprites.map((file) => cp(new URL(`public/sprites/${file}`, root), new URL(`sprites/${file}`, dist))),
  ...rendererFiles.map((file) => cp(new URL(`src/renderer/${file}`, root), new URL(file, dist))),
]);

validateDist(fileURLToPath(dist));
