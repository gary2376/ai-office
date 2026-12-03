import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { validateDistEntry } from '../scripts/dist-files.mjs';

import { ignorePackagePath, withVerifiedElectronZip } from '../scripts/pack.mjs';

it('只交給打包器已驗證的 ZIP，內容不符、雜湊缺項或缺檔時中止', async () => {
  const fixture = mkdtempSync(fileURLToPath(new URL('.pack-', import.meta.url)));
  const cache = join(fixture, 'cache');
  const electron = join(fixture, 'electron');
  const zip = 'electron-v1.2.3-darwin-arm64.zip';
  const checksums = join(electron, 'checksums.json');
  const original = 'fixture ZIP bytes';
  const hash = createHash('sha256').update(original).digest('hex');
  const useZip = vi.fn();
  try {
    mkdirSync(join(cache, 'nested'), { recursive: true });
    mkdirSync(electron);
    const cachedZip = join(cache, 'nested', zip);
    writeFileSync(cachedZip, original);
    writeFileSync(checksums, JSON.stringify({ [zip]: hash }));
    const staging = await withVerifiedElectronZip('1.2.3', cache, electron, (directory) => {
      writeFileSync(cachedZip, 'modified cache');
      expect(readFileSync(join(directory, zip), 'utf8')).toBe(original);
      return directory;
    });
    expect(existsSync(staging)).toBe(false);
    await expect(withVerifiedElectronZip('1.2.3', cache, electron, useZip)).rejects.toThrow('SHA-256 不符');
    writeFileSync(checksums, '{}');
    await expect(withVerifiedElectronZip('1.2.3', cache, electron, useZip)).rejects.toThrow('有效 SHA-256');
    rmSync(checksums);
    await expect(withVerifiedElectronZip('1.2.3', cache, electron, useZip)).rejects.toThrow('缺少 checksums.json');
    expect(useZip).not.toHaveBeenCalled();
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});


describe('macOS app payload', () => {
  it.each(['', '/package.json', '/dist', '/dist/main.cjs', '/dist/sprites/room.png'])(
    'keeps %j',
    (path) => expect(ignorePackagePath(path)).toBe(false),
  );

  it.each([
    '/src', '/src/main/index.ts', '/tests', '/local', '/docs', '/scripts',
    '/node_modules', '/public', '/build', '/out', '/.git', '/.env',
    '/dist-backup', '/package.json.backup',
  ])('excludes %j', (path) => expect(ignorePackagePath(path)).toBe(true));
});

describe('dist 驗證', () => {
  const info = (kind) => ({
    isFile: () => kind === 'file',
    isDirectory: () => kind === 'directory',
    isSymbolicLink: () => kind === 'symlink',
  });

  it.each([['', 'directory'], ['sprites', 'directory'], ['main.cjs', 'file'], ['sprites/room.png', 'file']])(
    '允許 %s 的預期類型 %s',
    (path, kind) => expect(() => validateDistEntry(path, info(kind))).not.toThrow(),
  );

  it.each([
    ['', 'symlink', /符號連結/], ['sprites', 'symlink', /符號連結/],
    ['sprites/room.png', 'symlink', /符號連結/], ['main.cjs', 'fifo', /特殊檔案/],
    ['settings.json', 'file', /未允許/], ['sprites/private.png', 'file', /未允許/],
    ['renderer.js', 'directory', /未允許/], ['sprites', 'file', /未允許/],
  ])('拒絕 %s 的 %s', (path, kind, error) => {
    expect(() => validateDistEntry(path, info(kind))).toThrow(error);
  });
});
