import { mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createPinStore } from '../src/main/pin-log';

const hit = { employeeId: 'claude', sessionId: 'abcd1234-aaaa', name: '登入頁', project: 'ai-office', text: '整理登入頁' };

it('釘選後重開仍在，取消釘選後消失，檔案權限 0600', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pins-'));
  const store = createPinStore(dir, () => 5);
  expect(store.pin(hit)).toEqual([{ ...hit, pinnedAt: 5 }]);
  expect(statSync(join(dir, 'pins.json')).mode & 0o777).toBe(0o600);
  expect(createPinStore(dir).list()).toEqual([{ ...hit, pinnedAt: 5 }]);
  expect(createPinStore(dir).unpin('claude', hit.sessionId)).toEqual([]);
  expect(createPinStore(dir).list()).toEqual([]);
});

it('重複釘選同一個對話只留一筆並保留原時間；後進的排前面', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pins-'));
  let now = 1;
  const store = createPinStore(dir, () => now++);
  store.pin(hit);
  store.pin({ ...hit, sessionId: 'ffff0000-bbbb' });
  const list = store.pin({ ...hit, text: '' });
  expect(list.map((pin) => pin.sessionId)).toEqual(['abcd1234-aaaa', 'ffff0000-bbbb']);
  expect(list).toHaveLength(2);
  expect(list.find((pin) => pin.sessionId === hit.sessionId)).toMatchObject({ pinnedAt: 1, text: '整理登入頁' });
});

it('拒絕不合格的對話 ID，並忽略損毀或符號連結的檔案', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pins-'));
  const store = createPinStore(dir);
  expect(() => store.pin({ ...hit, sessionId: '../../etc' })).toThrow();
  expect(() => store.pin({ ...hit, employeeId: '' })).toThrow();
  writeFileSync(join(dir, 'real.json'), JSON.stringify([{ ...hit, pinnedAt: 1 }]));
  symlinkSync(join(dir, 'real.json'), join(dir, 'pins.json'));
  expect(createPinStore(dir).list()).toEqual([]);
  expect(readFileSync(join(dir, 'real.json'), 'utf8')).toContain('abcd1234');
});

it('寫入失敗時記憶體清單不變；接受含底線的短對話 ID 與長員工 ID', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pins-'));
  const store = createPinStore(dir);
  store.pin(hit);
  writeFileSync(join(dir, 'pins-block'), '');
  const blocked = createPinStore(join(dir, 'pins-block'));
  expect(() => blocked.pin(hit)).toThrow();
  expect(blocked.list()).toEqual([]);
  expect(store.pin({ ...hit, sessionId: 'a_b', employeeId: 'e'.repeat(60) }).map((pin) => pin.sessionId)).toEqual(['a_b', 'abcd1234-aaaa']);
  expect(() => store.pin({ ...hit, employeeId: 'e'.repeat(81) })).toThrow();
});

it('maxItems 可調高保存上限，超過才擠掉最舊的', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pin-max-'));
  const store = createPinStore(dir, () => 1, 'renamed.json', 150);
  for (let i = 0; i < 151; i++) store.pin({ employeeId: 'claude', sessionId: `s${i}`, name: `Token parser ${i}`, project: '', text: '' });
  expect(store.list()).toHaveLength(150);
  const reloaded = createPinStore(dir, () => 1, 'renamed.json', 150).list();
  expect(reloaded).toHaveLength(150);
  expect(reloaded[0].name).toBe('Token parser 150');
  expect(store.list().some((item) => item.sessionId === 's0')).toBe(false);
});

it('讀取舊釘選與寫入新釘選時都遮蔽，且先遮蔽才截短', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pin-redaction-'));
  try {
    const path = join(dir, 'pins.json');
    const key = 'ghp_' + 'A'.repeat(36);
    const long = '檢'.repeat(289) + ' ';
    const legacy = { ...hit, name: key, text: long + key, pinnedAt: 1 };
    writeFileSync(path, JSON.stringify([legacy]));
    const store = createPinStore(dir, () => 2);
    const expectedLegacy = { ...legacy, name: '***', text: long + '***' };
    expect(store.list()).toEqual([expectedLegacy]);

    const url = 'https://fixture-user:fixture%40pass@example.invalid';
    const next = { ...hit, sessionId: 'new', text: url };
    const expected = [{ ...next, text: 'https://***@example.invalid', pinnedAt: 2 }, expectedLegacy];
    expect(store.pin(next)).toEqual(expected);
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual([...expected].reverse());
    expect(createPinStore(dir).list()).toEqual(expected);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});
