import { lstatSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

function isDescendant(root: string, path: string): boolean {
  const child = relative(root, path);
  return child !== '' && child !== '..' && !child.startsWith(`..${sep}`) && !isAbsolute(child);
}

export function resolveSmokePath(
  directory: string | undefined,
  path: string | undefined,
  kind: 'file' | 'directory',
): string {
  try {
    if (!directory || !path || !isAbsolute(directory) || !isAbsolute(path)) {
      throw new Error('缺少絕對路徑');
    }
    const requestedRoot = resolve(directory);
    const temporaryDirectory = resolve(tmpdir());
    const canonicalTemp = realpathSync(temporaryDirectory);
    const requestedParent = dirname(requestedRoot);
    if (requestedParent !== temporaryDirectory && requestedParent !== canonicalTemp) {
      throw new Error('專用目錄必須位於系統暫存目錄');
    }
    const root = realpathSync(requestedRoot);
    if (!lstatSync(requestedRoot).isDirectory() || dirname(root) !== canonicalTemp) {
      throw new Error('專用目錄必須是系統暫存目錄下一層的一般目錄');
    }

    // macOS 的 tmpdir 可能經過系統的 /var → /private/var 別名。
    const parent = isDescendant(requestedRoot, path) ? requestedRoot : root;
    if (!isDescendant(parent, path)) throw new Error('路徑超出專用目錄');

    const segments = relative(parent, path).split(sep);
    let current = root;
    for (const [index, name] of segments.entries()) {
      current = join(current, name);
      const stat = lstatSync(current);
      const mustBeFile = index === segments.length - 1 && kind === 'file';
      if (mustBeFile ? !stat.isFile() : !stat.isDirectory()) {
        throw new Error('路徑含符號連結或項目類型不符');
      }
    }

    const canonical = realpathSync(current);
    if (canonical !== current) throw new Error('路徑在驗證期間已變更');
    return canonical;
  } catch (cause) {
    throw new Error('Smoke 模式只允許使用啟動器專用暫存目錄內的一般檔案與目錄。請使用 npm run smoke。', { cause });
  }
}
