import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, createReadStream, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { packager } from '@electron/packager';
import { validateDist } from './dist-files.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const platform = 'darwin';
const arch = 'arm64';

export function ignorePackagePath(path) {
  return path !== '' && path !== '/package.json' && path !== '/dist' && !path.startsWith('/dist/');
}

export async function withVerifiedElectronZip(version, cache, electronPackage, useZip) {
  const zip = `electron-v${version}-${platform}-${arch}.zip`;
  const checksumFile = join(electronPackage, 'checksums.json');
  if (!existsSync(checksumFile)) throw new Error('Electron 缺少 checksums.json，無法驗證快取 ZIP。');
  const expected = JSON.parse(readFileSync(checksumFile, 'utf8'))?.[zip];
  if (typeof expected !== 'string' || !/^[a-f0-9]{64}$/i.test(expected)) {
    throw new Error(`Electron checksums.json 缺少 ${zip} 的有效 SHA-256。`);
  }
  const directories = readdirSync(cache, { withFileTypes: true, throwIfNoEntry: false }) ?? [];
  const candidates = [cache, ...directories.filter((entry) => entry.isDirectory()).map((entry) => join(cache, entry.name))];
  const directory = candidates.find((candidate) => existsSync(join(candidate, zip)));
  if (!directory) throw new Error(`在 ${cache} 找不到 ${zip}，請用 ELECTRON_CACHE 指定含有該 ZIP 的快取目錄。`);
  // Package the same private copy that was hashed, even if the cache gets replaced.
  const staging = mkdtempSync(resolve(electronPackage, '..', '.ai-office-electron-'));
  try {
    const stagedZip = join(staging, zip);
    copyFileSync(join(directory, zip), stagedZip);
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(stagedZip)) hash.update(chunk);
    if (hash.digest('hex') !== expected.toLowerCase()) throw new Error(`${zip} 的 SHA-256 不符，已中止打包。`);
    return await useZip(staging);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

async function pack() {
  const options = { cwd: root, stdio: 'inherit' };
  execFileSync('npm', ['run', 'build'], options);
  validateDist(join(root, 'dist'));

  const electronPackage = join(root, 'node_modules/electron');
  const { version: electronVersion } = JSON.parse(readFileSync(join(electronPackage, 'package.json'), 'utf8'));
  const cache = resolve(process.env.ELECTRON_CACHE || join(homedir(), 'Library', 'Caches', 'electron'));
  const [output] = await withVerifiedElectronZip(electronVersion, cache, electronPackage, (electronZipDir) => {
    execFileSync(process.execPath, ['scripts/make-icon.mjs'], options);
    return packager({
      dir: root,
      out: join(root, 'out'),
      name: 'AI 辦公室',
      appBundleId: 'local.ai-office',
      platform,
      arch,
      electronVersion,
      electronZipDir,
      icon: join(root, 'build', 'icon.icns'),
      ignore: ignorePackagePath,
      derefSymlinks: false,
      asar: false,
      prune: false,
      overwrite: true,
    });
  });
  const app = join(output, 'AI 辦公室.app');
  // The default linker-signed identity is "Electron" with the Info.plist unbound, so macOS never registers the app with Notification Center.
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', '--identifier', 'local.ai-office', app], options);
  console.log(app);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await pack();
}
