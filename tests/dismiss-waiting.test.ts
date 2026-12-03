import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { acknowledgeDone, dismissWaiting } from '../src/main/dismiss-waiting';
import { createSessionAuthorization, createSessionCache, discoverSessions } from '../src/main/sessions';
import type { RosterFile, Session } from '../src/shared/types';

const now = Date.parse('2026-11-29T04:00:00Z');
const waiting = {
  session: 'thread-1', 狀態: 'waiting', 等待原因: 'question', 正在做什麼: '等你回覆',
  名稱: '專案確認', 專案: '辦公室', 更新時間: new Date(now - (24 * 60 - 1) * 60_000).toISOString(),
};
let root: string;
let statusDir: string;
let file: string;
let roster: RosterFile;
let authorization: ReturnType<typeof createSessionAuthorization>;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'office-dismiss-'));
  const shelf = join(root, 'shelf');
  statusDir = join(shelf, '辦公室', '狀態');
  await mkdir(join(statusDir, 'claude'), { recursive: true });
  file = join(statusDir, 'claude', 'thread-1.json');
  await writeFile(file, JSON.stringify(waiting));
  roster = {
    共用: { 書架: shelf, 白板: join(root, 'board.md') }, 活動門檻秒數: 60,
    員工: [
      { 座位: 1, id: 'office-claude', 偵測: { 行程: ['claude'], 活動紀錄: [] } },
      { 座位: 2, id: 'codex' },
    ],
  };
  authorization = createSessionAuthorization(() => now);
  authorization.publish(await discoverSessions(roster, now));
});

afterEach(async () => { await rm(root, { recursive: true, force: true }); });

it('驗證最近公開的員工與工作階段配對及識別碼格式', async () => {
  const dismiss = (employeeId: unknown, sessionId: unknown) =>
    dismissWaiting(roster, authorization.get(), employeeId, sessionId, { now });
  expect(() => dismiss(null, 'thread-1')).toThrow('找不到名冊中的員工');
  expect(() => dismiss('office-claude', '../thread-1')).toThrow('Session ID 格式不符');
  expect(() => dismiss('codex', 'thread-1')).toThrow('找不到最近列出的 Session');
  authorization.publish([]);
  expect(() => dismiss('office-claude', 'thread-1')).toThrow('找不到最近列出的 Session');
  expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(waiting);
});

it('原子改為閒置，保留名稱及專案，重試與重新掃描都不會恢復同一等待', async () => {
  const summary = join(statusDir, 'claude.json');
  await writeFile(summary, JSON.stringify(waiting));
  const dismiss = (time: number) => dismissWaiting(
    roster, authorization.get(), 'office-claude', 'thread-1', { now: time, smoke: true, smokeRoot: root },
  );
  expect(dismiss(now)).toBe(true);
  const first = await readFile(file, 'utf8');
  expect(JSON.parse(first)).toMatchObject({
    狀態: 'idle', 名稱: waiting.名稱, 專案: waiting.專案, 更新時間: new Date(now).toISOString(),
  });
  expect(JSON.parse(first)).not.toHaveProperty('等待原因');
  expect(await readFile(summary, 'utf8')).toBe(first);
  expect(dismiss(now + 1)).toBe(true);
  expect(await readFile(file, 'utf8')).toBe(first);
  const sessions = await discoverSessions(roster, now + 1);
  expect(sessions).toEqual([expect.objectContaining({ state: 'idle', name: waiting.名稱, project: waiting.專案 })]);
  authorization.publish(sessions);
  expect(dismiss(now + 2)).toBe(true);
  expect(await readFile(file, 'utf8')).toBe(first);
});

it('舊的關閉請求保留新等待事件，重新取得清單後可關閉新事件', async () => {
  const newer = { ...waiting, 更新時間: new Date(now - 500).toISOString() };
  await writeFile(file, JSON.stringify(newer));
  const summary = join(statusDir, 'claude.json');
  const other = { ...waiting, session: 'thread-2' };
  await writeFile(summary, JSON.stringify(other));
  const dismiss = () => dismissWaiting(roster, authorization.get(), 'office-claude', 'thread-1', { now });
  expect(dismiss()).toBe(false);
  expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(newer);
  const sessions = await discoverSessions(roster, now);
  expect(sessions).toEqual([expect.objectContaining({ state: 'waiting' })]);
  authorization.publish(sessions);
  expect(dismiss()).toBe(true);
  expect(JSON.parse(await readFile(summary, 'utf8'))).toEqual(other);
});

it('拒絕符號連結與 smoke 專用目錄之外的路徑', async () => {
  const otherRoot = await mkdtemp(join(tmpdir(), 'office-dismiss-other-'));
  try {
    const args = [roster, authorization.get(), 'office-claude', 'thread-1'] as const;
    expect(() => dismissWaiting(...args, { now, smoke: true, smokeRoot: otherRoot })).toThrow('Smoke 模式');
    const target = join(otherRoot, 'target.json');
    await writeFile(target, JSON.stringify(waiting));
    await rm(file);
    await symlink(target, file);
    expect(dismissWaiting(...args, { now })).toBe(false);
    await rm(join(statusDir, 'claude'), { recursive: true });
    await writeFile(join(otherRoot, 'thread-1.json'), JSON.stringify(waiting));
    await symlink(otherRoot, join(statusDir, 'claude'));
    expect(dismissWaiting(...args, { now })).toBe(false);
    expect(JSON.parse(await readFile(target, 'utf8'))).toEqual(waiting);
    expect(JSON.parse(await readFile(join(otherRoot, 'thread-1.json'), 'utf8'))).toEqual(waiting);
  } finally {
    await rm(otherRoot, { recursive: true, force: true });
  }
});

it('可關閉沿用檔名識別碼的舊 Claude 狀態檔', async () => {
  const { session: _session, ...legacy } = waiting;
  await writeFile(file, JSON.stringify(legacy));
  expect(dismissWaiting(roster, authorization.get(), 'office-claude', 'thread-1', { now })).toBe(true);
  expect(JSON.parse(await readFile(file, 'utf8')).狀態).toBe('idle');
});

it('更新後，尚未完成的清單請求採用新的閒置狀態', async () => {
  let resolveOld!: (rows: Session[]) => void;
  const waitingSessions = [...authorization.get()];
  const old = new Promise<Session[]>((resolve) => { resolveOld = resolve; });
  let calls = 0;
  const get = createSessionCache(() => ++calls === 1 ? old : discoverSessions(roster, now));
  const inFlight = get();
  expect(dismissWaiting(roster, waitingSessions, 'office-claude', 'thread-1', { now })).toBe(true);
  get.invalidate();
  resolveOld(waitingSessions);
  expect(await inFlight).toEqual([expect.objectContaining({ state: 'idle' })]);
  expect(await get()).toEqual(await inFlight);
  expect(calls).toBe(2);
});

it('完成事件可冪等標記，舊授權無法標記更新的完成事件', async () => {
  const first = { ...waiting, 狀態: 'done', turnId: 'first-turn', 更新時間: new Date(now - 1000).toISOString() };
  await writeFile(file, JSON.stringify(first));
  authorization.publish(await discoverSessions(roster, now));
  const ack = (employee = 'office-claude', id = 'thread-1') =>
    acknowledgeDone(roster, authorization.get(), employee, id, { now, smoke: true, smokeRoot: root });
  expect(() => ack('codex')).toThrow('找不到最近列出的 Session');
  expect(() => ack('office-claude', '../thread-1')).toThrow('Session ID 格式不符');

  const newer = { ...first, turnId: 'next-turn', 更新時間: new Date(now - 100).toISOString() };
  await writeFile(file, JSON.stringify(newer));
  expect(ack()).toBe(false);
  authorization.publish(await discoverSessions(roster, now));
  expect(ack()).toBe(true);
  const handled = await readFile(file, 'utf8');
  expect(JSON.parse(handled)).toMatchObject({ 狀態: 'idle', acknowledgedDoneAt: newer.更新時間, acknowledgedTurnId: newer.turnId });
  expect(ack()).toBe(true);
  expect(await readFile(file, 'utf8')).toBe(handled);
  expect(await discoverSessions(roster, now + 10 * 60_000)).toEqual([expect.objectContaining({ state: 'idle' })]);
});
