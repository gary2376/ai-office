import { execFileSync } from 'node:child_process';
import { buildSync } from 'esbuild';
import { mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createSettingsStore } from '../src/main/settings';

vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return { ...fs, renameSync: vi.fn(fs.renameSync) };
});

const defaults = { 通知: true, 提示音: false };
let directory: string;
let file: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'office-settings-'));
  file = join(directory, 'settings.json');
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(directory, { recursive: true, force: true });
});

it('缺檔時使用預設值，局部更新保留其他欄位並可重新載入', () => {
  const store = createSettingsStore(directory);
  expect(store.getSettings()).toEqual(defaults);
  expect(store.setSettings({ 通知: false })).toEqual({ 通知: false, 提示音: false });
  expect(store.setSettings({ 提示音: true })).toEqual({ 通知: false, 提示音: true });
  expect(createSettingsStore(directory).getSettings()).toEqual({ 通知: false, 提示音: true });
  expect(readdirSync(directory)).toEqual(['settings.json']);
});

it.each([
  '{',
  'null',
  '[]',
  '{"通知":false}',
  '{"提示音":true}',
  '{"通知":false,"提示音":1}',
  '{"通知":"false","提示音":true}',
  '{"通知":false,"提示音":true,"其他":true}',
])('壞檔關閉通知並寫一行警告（%s）', (contents) => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  writeFileSync(file, contents);
  expect(createSettingsStore(directory).getSettings()).toEqual({ 通知: false, 提示音: false });
  expect(warn.mock.calls).toEqual([[expect.stringContaining('settings.json')]]);
});

it('拒絕指向有效設定的符號連結與超過 16 KiB 的有效 JSON', () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const target = join(directory, 'target.json');
  const json = JSON.stringify({ 通知: true, 提示音: true });
  writeFileSync(target, json);
  symlinkSync(target, file);
  expect(createSettingsStore(directory).getSettings()).toEqual({ 通知: false, 提示音: false });
  rmSync(file);
  const max = json + ' '.repeat(16 * 1024 - Buffer.byteLength(json));
  writeFileSync(file, max);
  expect(createSettingsStore(directory).getSettings()).toEqual({ 通知: true, 提示音: true });
  writeFileSync(file, max + ' ');
  expect(createSettingsStore(directory).getSettings()).toEqual({ 通知: false, 提示音: false });
  expect(warn).toHaveBeenCalledTimes(2);
});

it('FIFO 沒有寫入端時仍立即關閉通知並記錄警告', () => {
  execFileSync('mkfifo', [file]);
  const bundle = join(directory, 'settings.cjs');
  buildSync({ entryPoints: ['src/main/settings.ts'], outfile: bundle, bundle: true, platform: 'node', format: 'cjs' });
  const stdout = execFileSync(process.execPath, ['-e', `
    const warnings = [];
    console.warn = (message) => warnings.push(message);
    const settings = require(process.argv[1]).createSettingsStore(process.argv[2]).getSettings();
    console.log(JSON.stringify({ settings, warnings }));
  `, bundle, directory], { timeout: 2000, encoding: 'utf8' });
  expect(JSON.parse(stdout)).toEqual({
    settings: { 通知: false, 提示音: false },
    warnings: [expect.stringContaining('settings.json')],
  });
});

it('拒絕非物件、未知欄位和非布林值，保留原檔和目前設定', () => {
  const store = createSettingsStore(directory);
  store.setSettings({ 提示音: true });
  const saved = readFileSync(file, 'utf8');
  for (const patch of [
    null, undefined, [], new Date(), 1, { 通知: undefined }, { 通知: 'false' },
    { 通知: false, 其他: true }, JSON.parse('{"__proto__":true}'),
  ]) {
    expect(() => store.setSettings(patch)).toThrow(TypeError);
    expect(store.getSettings()).toEqual({ 通知: true, 提示音: true });
    expect(readFileSync(file, 'utf8')).toBe(saved);
  }
});

it('同目錄暫存檔含完整新設定，替換失敗時保留原檔並清理暫存檔', () => {
  const store = createSettingsStore(directory);
  store.setSettings({ 提示音: true });
  const saved = readFileSync(file, 'utf8');
  vi.mocked(renameSync).mockImplementationOnce((source, target) => {
    expect(target).toBe(file);
    expect(dirname(String(source))).toBe(directory);
    expect(source).not.toBe(file);
    expect(JSON.parse(readFileSync(source, 'utf8'))).toEqual({ 通知: false, 提示音: true });
    expect(readFileSync(file, 'utf8')).toBe(saved);
    throw new Error('rename 失敗');
  });

  expect(() => store.setSettings({ 通知: false })).toThrow('rename 失敗');
  expect(store.getSettings()).toEqual({ 通知: true, 提示音: true });
  expect(readFileSync(file, 'utf8')).toBe(saved);
  expect(readdirSync(directory)).toEqual(['settings.json']);
  expect(store.setSettings({ 通知: false })).toEqual({ 通知: false, 提示音: true });
});

it('開機啟動是選填的布林設定：預設未設定，可儲存並重新載入，非布林視為壞檔', () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const store = createSettingsStore(directory);
  expect(store.getSettings()).not.toHaveProperty('開機啟動');
  expect(store.setSettings({ 開機啟動: true })).toEqual({ 通知: true, 提示音: false, 開機啟動: true });
  expect(createSettingsStore(directory).getSettings()).toEqual({ 通知: true, 提示音: false, 開機啟動: true });
  expect(() => store.setSettings({ 開機啟動: 'yes' })).toThrow(TypeError);
  writeFileSync(file, '{"通知":true,"提示音":false,"開機啟動":"yes"}');
  expect(createSettingsStore(directory).getSettings()).toEqual({ 通知: false, 提示音: false });
  expect(warn).toHaveBeenCalled();
});
