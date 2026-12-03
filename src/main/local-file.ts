import { constants } from 'node:fs';
import { lstat, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';

export const nonblockingRead = constants.O_RDONLY | constants.O_NONBLOCK;
export const noFollowRead = nonblockingRead | constants.O_NOFOLLOW;

function isWithin(root: string, path: string): boolean {
  const offset = relative(root, path);
  return offset !== '..' && !offset.startsWith('..' + sep) && !isAbsolute(offset);
}

async function checkedDirectory(directory: string): Promise<string | null> {
  const target = resolve(directory);
  // macOS exposes system directories through these built-in aliases.
  const alias = process.platform === 'darwin' && ['/var', '/tmp'].find((path) => isWithin(path, target));
  const anchor = alias || parse(target).root;
  const realAnchor = await realpath(anchor);
  if (alias && realAnchor !== '/private' + alias) return null;
  let path = anchor;
  const offset = relative(anchor, target);
  for (const part of offset ? offset.split(sep) : []) {
    path = join(path, part);
    if (!(await lstat(path)).isDirectory()) return null;
  }
  const expected = join(realAnchor, offset);
  return await realpath(target) === expected ? expected : null;
}

export async function checkLocalDirectory(directory: string): Promise<boolean> {
  return (await checkedDirectory(directory)) !== null;
}

export async function checkLocalFile(root: string, file: string) {
  root = resolve(root);
  file = resolve(file);
  if (file === root || !isWithin(root, file)) return null;
  const realParent = await checkedDirectory(dirname(file));
  if (realParent === null) return null;
  const info = await lstat(file);
  if (!info.isFile()) return null;
  if (await realpath(file) !== join(realParent, parse(file).base)) return null;
  return info;
}
