import type { OfficeApi, Session } from '../shared/types';
import type { Rect } from './layout';

type Point = { x: number; y: number };

export interface LobbyPerson {
  key: string;
  slot: number;
  position: Point;
  goal: Point;
  chooseAt: number;
  direction: 1 | -1;
  moving: boolean;
}

interface WalkSettings {
  speed: number;
  minDistance: number;
  minTargetMs: number;
  maxTargetMs: number;
}

const width = 24;
const height = 35;

export function lobbyPersonRect({ x, y }: Point): Rect {
  return { x: Math.round(x) - width / 2, y: Math.round(y) - height, w: width, h: height };
}

function positionIn(region: Rect, xFraction: number, yFraction: number): Point {
  return {
    x: region.x + width / 2 + (region.w - width) * xFraction,
    y: region.y + height + (region.h - height) * yFraction,
  };
}

function home(slot: number, regions: readonly Rect[]): Point {
  const fraction = slot % 2 ? 0.78 : 0.22;
  return positionIn(regions[Math.floor(slot / 2)], fraction, fraction);
}

export function arrangeLobby(
  keys: readonly string[], previous: LobbyPerson[], regions: readonly Rect[], now: number,
): LobbyPerson[] {
  if (keys.every((key, index) => previous[index]?.key === key) && keys.length === previous.length) {
    return previous;
  }
  const kept = new Map(previous.filter(({ key }) => keys.includes(key)).map((person) => [person.key, person]));
  const occupied = new Set([...kept.values()].map(({ slot }) => slot));
  const slots = Array.from({ length: regions.length * 2 }, (_, slot) => slot)
    .filter((slot) => !occupied.has(slot));
  return keys.map((key) => {
    const person = kept.get(key);
    if (person) return person;
    const slot = slots.shift()!;
    const position = home(slot, regions);
    return { key, slot, position, goal: position, chooseAt: now, direction: 1, moving: false };
  });
}

function segmentGap(a: Point, b: Point, other: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const t = Math.max(0, Math.min(1, ((other.x - a.x) * dx + (other.y - a.y) * dy) / (dx ** 2 + dy ** 2)));
  return Math.hypot(other.x - a.x - t * dx, other.y - a.y - t * dy);
}

export function advanceLobby(
  people: readonly LobbyPerson[], regions: readonly Rect[], settings: WalkSettings,
  before: number, now: number, reducedMotion: boolean, random: () => number,
): LobbyPerson[] {
  if (reducedMotion) return people.map((person) => {
    const position = home(person.slot, regions);
    return { ...person, position, goal: position, chooseAt: now, moving: false };
  });
  const next = [...people];
  const step = settings.speed * Math.max(0, Math.min(now - before, 100)) / 1000;
  for (const [index, person] of next.entries()) {
    // Each person wanders within its half of a clear area. Spawning a newcomer cannot put it on top of a walker.
    const region = regions[Math.floor(person.slot / 2)];
    const offset = person.slot % 2 ? 0.65 : 0;
    const goal = now >= person.chooseAt
      ? positionIn(region, region.w > region.h ? offset + 0.35 * random() : random(),
        region.h >= region.w ? offset + 0.35 * random() : random())
      : person.goal;
    const chooseAt = goal === person.goal ? person.chooseAt
      : now + settings.minTargetMs + random() * (settings.maxTargetMs - settings.minTargetMs);
    const dx = goal.x - person.position.x;
    const dy = goal.y - person.position.y;
    const distance = Math.hypot(dx, dy);
    const fraction = distance > 0 ? Math.min(1, step / distance) : 0;
    const candidate = { x: person.position.x + dx * fraction, y: person.position.y + dy * fraction };
    const moving = fraction > 0 && next.every((other) => other.key === person.key ||
      segmentGap(person.position, candidate, other.position) >= settings.minDistance);
    const direction = moving && Math.abs(dx) > 0.01 ? (dx > 0 ? 1 : -1) : person.direction;
    next[index] = {
      ...person, position: moving ? candidate : person.position, goal, chooseAt, moving, direction,
    };
  }
  return next;
}

const statusTimers = new WeakMap<object, ReturnType<typeof setTimeout>>();

// Shows a message and clears it again so a stale result never lingers over the scene.
export function showTransientStatus(status: { textContent: string | null }, text: string, ms = 4000): void {
  const previous = statusTimers.get(status);
  if (previous !== undefined) clearTimeout(previous);
  status.textContent = text;
  if (!text) {
    statusTimers.delete(status);
    return;
  }
  statusTimers.set(status, setTimeout(() => {
    status.textContent = '';
    statusTimers.delete(status);
  }, ms));
}

export function createLobbyButton(
  document: Document, session: Session, office: Pick<OfficeApi, 'resumeSession'>,
  status: HTMLElement, refresh: () => Promise<void>,
): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'hotspot lobby-person';
  button.dataset.lobbySession = session.sessionId;
  button.addEventListener('click', async () => {
    if (button.getAttribute('aria-disabled') === 'true') return;
    button.setAttribute('aria-disabled', 'true');
    showTransientStatus(status, '正在開啟終端機…', 15_000);
    try {
      showTransientStatus(status, await office.resumeSession(session.employeeId, session.sessionId));
      await refresh();
    } catch (error) {
      showTransientStatus(status, `接續失敗：${error instanceof Error ? error.message : String(error)}`, 8000);
    } finally {
      button.setAttribute('aria-disabled', 'false');
    }
  });
  return button;
}
