import { expect, it, vi } from 'vitest';
import layout from '../public/sprites/layout.json';
import { advanceLobby, arrangeLobby, createLobbyButton, lobbyPersonRect, showTransientStatus, type LobbyPerson } from '../src/renderer/lobby';
import type { Session } from '../src/shared/types';

const { lobby, lobbyWalk } = layout;
const keys = Array.from({ length: 8 }, (_, index) => String(index));

it('以可重現的路點在家具之外行走，持續保持間距與速度上限', () => {
  function walk() {
    let seed = 1;
    const random = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
    let people = arrangeLobby(keys, [], lobby, 0);
    for (let now = 50; now <= 15_000; now += 50) {
      const previous = people;
      people = advanceLobby(people, lobby, lobbyWalk, now - 50, now, false, random);
      for (const [index, person] of people.entries()) {
        const { position, chooseAt } = person;
        const rect = lobbyPersonRect(position);
        const region = lobby[Math.floor(person.slot / 2)];
        expect(rect.x).toBeGreaterThanOrEqual(region.x);
        expect(rect.y).toBeGreaterThanOrEqual(region.y);
        expect(rect.x + rect.w).toBeLessThanOrEqual(region.x + region.w);
        expect(rect.y + rect.h).toBeLessThanOrEqual(region.y + region.h);
        expect(chooseAt).toBeGreaterThan(now);
        if (previous[index].chooseAt !== chooseAt) {
          expect(chooseAt - now).toBeGreaterThanOrEqual(2000);
          expect(chooseAt - now).toBeLessThanOrEqual(5000);
        }
        const from = previous[index].position;
        expect(Math.hypot(position.x - from.x, position.y - from.y)).toBeLessThanOrEqual(0.600001);
        for (const other of people.slice(index + 1)) {
          expect(Math.hypot(position.x - other.position.x, position.y - other.position.y)).toBeGreaterThanOrEqual(10);
        }
      }
    }
    return people;
  }
  const result = walk();
  expect(result.map(({ position }) => position)).not.toEqual(
    arrangeLobby(keys, [], lobby, 0).map(({ position }) => position),
  );
  expect(result).toEqual(walk());
});

it('保留既有 session 的位置與格位，減少動態時固定在原地且不抽路點', () => {
  const random = vi.fn(() => 0.5);
  const people = arrangeLobby(keys.slice(0, 3), [], lobby, 0);
  const walked = advanceLobby(people, lobby, lobbyWalk, 0, 100, false, random);
  const changed = arrangeLobby(['2', '1', 'new'], walked, lobby, 100);
  expect(changed[0]).toBe(walked[2]);
  expect(changed[1]).toBe(walked[1]);
  expect(changed[2].slot).toBe(0);
  random.mockClear();
  const frozen = advanceLobby(changed, lobby, lobbyWalk, 100, 200, true, random);
  const later = advanceLobby(frozen, lobby, lobbyWalk, 200, 10_000, true, random);
  expect(later.map(({ position }) => position)).toEqual(frozen.map(({ position }) => position));
  expect(later.every(({ moving }) => !moving)).toBe(true);
  expect(random).not.toHaveBeenCalled();
});

it('會停在其他角色前方，不會沿線段越過最小間距', () => {
  const people: LobbyPerson[] = [0, 1].map((slot) => ({
    key: String(slot), slot, direction: 1, moving: true, chooseAt: 1000,
    position: { x: 203, y: 150 + 10 * slot }, goal: { x: 203, y: 180 - 40 * slot },
  }));
  const next = advanceLobby(people, lobby, lobbyWalk, 0, 100, false, () => 0);
  expect(next.map(({ position }) => position)).toEqual(people.map(({ position }) => position));
  expect(next.every(({ moving }) => !moving)).toBe(true);
});

it('按下角色會用正確 ID 接續，等待中只送一次，成功後更新畫面', async () => {
  const session: Session = {
    employeeId: 'claude', sessionId: 'complete-one', name: '完成的任務', project: '', state: 'done', lastActivityMs: 1,
  };
  const element = Object.assign(new EventTarget(), {
    dataset: {},
    setAttribute: vi.fn((key: string, value: string) => attributes.set(key, value)),
    getAttribute: (key: string) => attributes.get(key),
  });
  const attributes = new Map<string, string>();
  const document = { createElement: vi.fn(() => element) } as unknown as Document;
  const status = { textContent: '' } as HTMLElement;
  let complete!: (result: '已略過') => void;
  const resumeSession = vi.fn(() => new Promise<'已略過'>((resolve) => { complete = resolve; }));
  const refresh = vi.fn(async () => {});
  const button = createLobbyButton(document, session, { resumeSession }, status, refresh);
  expect(document.createElement).toHaveBeenCalledWith('button');
  expect(button.type).toBe('button');
  expect(button.dataset.lobbySession).toBe(session.sessionId);

  button.dispatchEvent(new Event('click'));
  button.dispatchEvent(new Event('click'));
  expect(resumeSession).toHaveBeenCalledTimes(1);
  expect(resumeSession).toHaveBeenCalledWith('claude', 'complete-one');
  expect(status.textContent).toBe('正在開啟終端機…');
  expect(button.getAttribute('aria-disabled')).toBe('true');
  complete('已略過');
  await vi.waitFor(() => expect(button.getAttribute('aria-disabled')).toBe('false'));
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(status.textContent).toBe('已略過');
});

it('結果訊息幾秒後自動清除，新訊息會重設計時，不會一直留在畫面上', () => {
  vi.useFakeTimers();
  try {
    const status = { textContent: '' as string | null };
    showTransientStatus(status, '已在終端機開啟', 4000);
    expect(status.textContent).toBe('已在終端機開啟');
    vi.advanceTimersByTime(3999);
    expect(status.textContent).toBe('已在終端機開啟');
    showTransientStatus(status, '正在開啟終端機…', 4000); // resets the timer
    vi.advanceTimersByTime(3999);
    expect(status.textContent).toBe('正在開啟終端機…');
    vi.advanceTimersByTime(1);
    expect(status.textContent).toBe('');
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});
