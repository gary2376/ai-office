import { randomUUID } from 'node:crypto';
import { closeSync, fstatSync, mkdirSync, openSync, readSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Settings } from '../shared/types';
import { noFollowRead } from './local-file';

const defaults: Settings = { 通知: true, 提示音: false };

function isSettingsPatch(value: unknown): value is Partial<Settings> {
  if (typeof value !== 'object' || value === null) return false;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return false;

  return Reflect.ownKeys(value).every((key) => {
    if (key !== '通知' && key !== '提示音' && key !== '開機啟動') return false;
    const property = Object.getOwnPropertyDescriptor(value, key);
    return property?.enumerable === true && typeof property.value === 'boolean';
  });
}

const maxSettingsBytes = 16 * 1024;

function invalidSettings(): Settings {
  console.warn('settings.json 無法讀取或格式無效，已關閉通知與提示音');
  return { ...defaults, 通知: false };
}

function readSettings(path: string): Settings {
  let fd: number;
  try {
    fd = openSync(path, noFollowRead);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? { ...defaults } : invalidSettings();
  }

  try {
    const stats = fstatSync(fd);
    if (!stats.isFile() || stats.size > maxSettingsBytes) return invalidSettings();
    const bytes = Buffer.alloc(maxSettingsBytes);
    let read = 0;
    while (read < bytes.length) {
      const count = readSync(fd, bytes, read, bytes.length - read, read);
      if (!count) break;
      read += count;
    }
    if (fstatSync(fd).size > maxSettingsBytes) return invalidSettings();
    const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, read)));
    if (isSettingsPatch(value) &&
        typeof value.通知 === 'boolean' && typeof value.提示音 === 'boolean') {
      return { 通知: value.通知, 提示音: value.提示音, ...(value.開機啟動 === undefined ? {} : { 開機啟動: value.開機啟動 }) };
    }
  } catch {
    return invalidSettings();
  } finally {
    closeSync(fd);
  }
  return invalidSettings();
}

export function createSettingsStore(userData: string) {
  const path = join(userData, 'settings.json');
  let settings = readSettings(path);

  return {
    getSettings(): Settings {
      return { ...settings };
    },
    setSettings(patch: unknown): Settings {
      if (!isSettingsPatch(patch)) throw new TypeError('設定只接受布林值欄位「通知」、「提示音」與「開機啟動」');

      const next = { ...settings, ...patch };
      mkdirSync(userData, { recursive: true });
      const temp = join(userData, `settings-${randomUUID()}.tmp`);
      const fd = openSync(temp, 'wx', 0o600);
      try {
        try {
          writeFileSync(fd, JSON.stringify(next, null, 2) + '\n', 'utf8');
        } finally {
          closeSync(fd);
        }
        renameSync(temp, path);
      } catch (error) {
        rmSync(temp, { force: true });
        throw error;
      }

      settings = next;
      return { ...settings };
    },
  };
}
