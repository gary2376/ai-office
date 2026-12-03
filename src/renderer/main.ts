import { isMeetingEmployee, TODO_CONFLICT } from '../shared/types';
import { startPolling } from './poll';
import type { AssignmentNote, MeetingEmployee, OfficeApi, OfficeSnapshot, PathEntry, PinnedSession, Session, Settings, TodoBoard, TodoItem } from '../shared/types';
import layout from '../../public/sprites/layout.json';
import { animationFrame, waitingPulse, type Animation } from './anim';
import { bubbleText, deskBubbleRect, deskLabelRect, fitOffice, type Rect } from './layout';

import {
  assignSeats, contextHint, deskName, filterSessions, lockerLabel, lockerView, meetingLabel, meetingSpriteRect, meetingView, minutesAgo,
  resumeState, sessionBadges, sessionColor, sessionDoing, sessionFilters, sessionGroups, sessionKey, stateLabel,
  type SessionFilter,
} from './session-view';
import { advanceLobby, arrangeLobby, createLobbyButton, lobbyPersonRect, showTransientStatus, type LobbyPerson } from './lobby';
import { finishSettings, formatActivityTime, recentActivity, settingsView } from './preferences';
import { assignmentButtonView } from './assignment-note';
import { renderHistoryResults } from './history-view';
import { limitHint, renderUsage } from './usage-view';

declare global {
  interface Window { office: OfficeApi }
}

type SpriteKey = keyof typeof layout.sprites;

type PanelTarget =
  | { kind: 'shelf' | 'board' | 'activity' | 'settings' | 'usage' | 'history' }
  | { kind: 'desk'; seat: number; sessionKey?: string }
  | { kind: 'locker'; seat: number; sessionKey?: string }
  | { kind: 'meeting'; area: MeetingEmployee }
  | { kind: 'assignment'; text: string; boardTrigger?: HTMLButtonElement };

interface BoardView {
  list: HTMLUListElement;
  message: HTMLParagraphElement;
  empty: HTMLLIElement;
}

function byId<T extends HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

const scene = byId('scene');
const canvas = byId<HTMLCanvasElement>('room');
const badge = byId<HTMLOutputElement>('badge');
const waitingBadge = byId<HTMLOutputElement>('waiting-badge');
const screenStatus = byId('screen-status');
const reload = byId<HTMLButtonElement>('reload');
const panel = byId('panel');
const panelContent = byId('panel-content');
const panelMessage = byId('panel-message');
const panelClose = byId<HTMLButtonElement>('panel-close');
const images = new Map<string, HTMLImageElement>();
const bubbles = new Map<number, { frame: HTMLElement; text: HTMLElement }>();
const labels = new Map<number, HTMLElement>();
const deskButtons = new Map<number, HTMLButtonElement>();
const lockerButtons = new Map<number, HTMLButtonElement>();
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const lobbyStatus = byId('lobby-status');
const lobbyOverflow = byId('lobby-overflow');
const lobbyButtons = new Map<string, HTMLButtonElement>();
let lobbyPeople: LobbyPerson[] = [];
let lastFrameAt = 0;
const walkSprites = { orange: 'walkOrange', teal: 'walkTeal', gray: 'walkGray' } as const;
const slumpSprites = { orange: 'slumpOrange', teal: 'slumpTeal', gray: 'slumpGray' } as const;
const deskSprites = { orange: 'charOrange', teal: 'charTeal', gray: 'charGray' } as const;
const meetingPeople: HTMLElement[] = [];
const meetingRooms = layout.meetingRooms
  .flatMap((room) => isMeetingEmployee(room.employee) ? [{ ...room, area: room.employee }] : []);
const meetingColors = { claude: 'orange', codex: 'teal' } as const;
const meetingDisplays = new Map<MeetingEmployee, { people: HTMLElement[]; overflow: HTMLElement; tooltip: HTMLElement }>();
const dismissing = new Set<string>();
const forking = new Set<string>();
const resumeStates = new Map<string, ReturnType<typeof resumeState>>();
const readyToResume = { pending: false, message: '' };
let assigned = assignSeats([], layout.desks.length);
let currentSessions: Session[] = [];
let sessionPanelSignature = '';
let pins: PinnedSession[] = [];
let hiddenSessions: PinnedSession[] = [];
const isPinned = (session: { employeeId: string; sessionId: string }) =>
  pins.some((pin) => pin.employeeId === session.employeeId && pin.sessionId === session.sessionId);
let forkEmployees: string[] = [];
let sessionSearch: {
  input: HTMLInputElement;
  buttons: Map<SessionFilter, HTMLButtonElement>;
  filter: SessionFilter;
  results: HTMLDivElement;
} | undefined;
let snapshot: OfficeSnapshot | undefined;
let snapshotRead = 0;
let snapshotError: string | undefined;
let spriteError: string | undefined;
let assetsReady = false;
let initialTodosReady = false;
let currentPanel: PanelTarget | undefined;
let panelTrigger: HTMLButtonElement | undefined;
let panelVersion = 0;
let refreshActivityPanel: (() => void) | undefined;
let refreshUsagePanel: (() => void) | undefined;
let refreshAssignmentSessions: (() => void) | undefined;
let boardHotspot: HTMLButtonElement;
let pendingSettings: Promise<Settings> | undefined;
let expandedBoard: BoardView | undefined;
let todos: TodoItem[] = [];
let boardId: string | undefined;
let todoMessage = '正在讀取待辦任務…';
let todoBusy = false;
let todoVersion = 0;
let pendingTodos: Promise<void> | undefined;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function position(element: HTMLElement, { x, y, w, h }: Rect): void {
  element.style.left = `${x}px`;
  element.style.top = `${y}px`;
  element.style.width = `${w}px`;
  element.style.height = `${h}px`;
}

function resize(): void {
  const kind = currentPanel?.kind;
  const panelSize = kind === 'meeting' || kind === 'desk' ? 'wide' : kind && 'standard';
  const { scene: fit, panelWidth } = fitOffice(window.innerWidth, window.innerHeight, layout, panelSize);
  scene.dataset.scale = String(fit.scale);
  scene.style.left = `${fit.x}px`;
  scene.style.top = `${fit.y}px`;
  scene.style.transform = `scale(${fit.scale})`;
  panel.style.width = `${panelWidth}px`;
}

function updateScreen(): void {
  const error = spriteError ?? snapshotError;
  const ready = Boolean(assetsReady && snapshot && !error);
  scene.hidden = !ready;
  scene.dataset.ready = String(ready && initialTodosReady);
  screenStatus.hidden = ready;
  byId('screen-title').textContent = spriteError ? '場景素材載入失敗'
    : snapshotError ? '無法載入員工名冊與狀態' : '正在載入辦公室';
  byId('screen-message').textContent = error
    ? `${error}${spriteError ? '' : '\n每 3 秒重新讀取。'}`
    : '正在讀取員工名冊與場景素材…';
  reload.hidden = !spriteError;
}

async function loadSprites(): Promise<void> {
  const sprites = [...Object.values(layout.sprites), ...Object.values(layout.meetingSprites)];
  await Promise.all(sprites.map(async ({ file }) => {
    const image = new Image();
    image.src = `./sprites/${file}`;
    try {
      await image.decode();
    } catch {
      throw new Error(`無法讀取場景素材：sprites/${file}`);
    }
    images.set(file, image);
  }));
}

function draw(context: CanvasRenderingContext2D, elapsed: number, now: number): void {
  function blit<K extends SpriteKey>(
    key: K, action: keyof (typeof layout.sprites)[K]['actions'] & string, x: number, y: number, flip = false,
  ): void {
    const { file, frameWidth: w, frameHeight: h, actions } = layout.sprites[key];
    const frame = animationFrame((actions as Record<string, Animation>)[action], elapsed);
    if (flip) {
      context.save();
      context.translate(x + w, y);
      context.scale(-1, 1);
    }
    context.drawImage(images.get(file)!, frame * w, 0, w, h, flip ? 0 : x, flip ? 0 : y, w, h);
    if (flip) context.restore();
  }

  blit('room', 'background', 0, 0);
  for (const [index, { id, x, y, w }] of layout.desks.entries()) {
    blit('desk', 'empty', x, y);
    const session = assigned.desks[index];
    if (!session) continue;
    blit('deskMonitorOn', 'on', x, y);
    const waiting = session.state === 'waiting';
    const color = sessionColor(session.employeeId);
    const charX = x + layout.characterOffset.x;
    const charY = y + layout.characterOffset.y;
    if (session.state === 'overloaded') {
      blit(slumpSprites[color], 'idle', charX, charY);
    } else {
      blit(deskSprites[color], waiting ? 'idle' : 'working', charX, charY);
    }
    if (waiting) {
      const opacity = waitingPulse(elapsed, reducedMotion.matches);
      bubbles.get(id)!.frame.style.opacity = String(opacity);
      context.globalAlpha = opacity;
      context.fillStyle = '#875015';
      context.fillRect(x + w - 11, y + 24, 8, 8);
      context.fillStyle = '#ffbd4a';
      context.fillRect(x + w - 10, y + 25, 6, 6);
      context.fillStyle = '#ffe5a6';
      context.fillRect(x + w - 9, y + 26, 4, 2);
      context.globalAlpha = 1;
    } else if (session.state === 'working') {
      blit('props', 'workingLight', x + w - 10, y + 25);
    }
  }
  lobbyPeople = advanceLobby(lobbyPeople, layout.lobby, layout.lobbyWalk, lastFrameAt, now,
    reducedMotion.matches, Math.random);
  lastFrameAt = now;
  for (const [index, person] of lobbyPeople.entries()) {
    const session = assigned.lobby[index];
    const rect = lobbyPersonRect(person.position);
    const button = lobbyButtons.get(person.key)!;
    const { x, y } = rect;
    if (button.style.left !== `${x}px` || button.style.top !== `${y}px`) position(button, rect);
    blit(walkSprites[sessionColor(session.employeeId)], person.moving ? 'walk' : 'idle',
      x, y + 3, person.direction < 0);
    context.fillStyle = '#0c171e';
    context.fillRect(x + 6, y, 12, 7);
    context.fillStyle = '#8be28b';
    for (const [dx, dy] of [[8, 3], [9, 4], [10, 5], [11, 4], [12, 3], [13, 2], [14, 1]]) {
      context.fillRect(x + dx, y + dy, 2, 2);
    }
  }
  for (const person of meetingPeople) {
    const color = person.dataset.meetingOccupant as keyof typeof layout.meetingSprites | undefined;
    if (!color) continue;
    const sprite = layout.meetingSprites[color];
    const frame = animationFrame(sprite.actions.idle, elapsed);
    person.style.backgroundPositionX = `${-frame * sprite.frameWidth}px`;
  }
}

function makeHotspot(rect: Rect, label: string, target: PanelTarget): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'hotspot';
  button.setAttribute('aria-label', label);
  button.setAttribute('aria-expanded', 'false');
  button.setAttribute('aria-controls', 'panel');
  position(button, rect);
  button.addEventListener('click', () => {
    if (target.kind === 'desk' || target.kind === 'locker') {
      const index = layout.desks.findIndex(({ id }) => id === target.seat);
      const session = assigned.desks[index];
      void openPanel({ ...target, sessionKey: session && sessionKey(session) }, button);
    } else {
      void openPanel(target, button);
    }
  });
  byId('hotspots').append(button);
  return button;
}

function addPathList(entries: PathEntry[]): void {
  const list = document.createElement('ul');
  list.className = 'path-list';
  for (const entry of entries) {
    const row = document.createElement('li');
    if (entry.exists) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = entry.label;
      button.addEventListener('click', async () => {
        const version = panelVersion;
        panelMessage.textContent = '';
        try {
          await window.office.openPath(entry.path);
        } catch (error) {
          if (version === panelVersion) panelMessage.textContent = `開啟失敗：${errorMessage(error)}`;
        }
      });
      row.append(button);
    } else {
      row.className = 'path-missing';
      row.textContent = entry.label.endsWith('（讀取失敗）') ? entry.label : `${entry.label}（找不到）`;
    }
    list.append(row);
  }
  panelContent.append(list);
}

function renderShelf(entries: PathEntry[]): void {
  const groups = new Map<string, PathEntry[]>();
  for (const entry of entries) {
    const group = entry.label.slice(0, Math.max(0, entry.label.lastIndexOf('/'))) || '共用資料夾';
    const members = groups.get(group) ?? [];
    members.push(entry);
    groups.set(group, members);
  }
  for (const [name, members] of groups) {
    const heading = document.createElement('h2');
    heading.textContent = name;
    panelContent.append(heading);
    addPathList(members);
  }
  if (!entries.length) panelContent.textContent = '共用資料夾目前沒有可列出的檔案。';
}

function createSessionRow(session: Session, now: number): HTMLLIElement {
  const row = document.createElement('li');
  row.className = 'session-row';
  const name = document.createElement('strong');
  name.textContent = session.name;
  const meta = document.createElement('p');
  meta.className = 'session-meta';
  const state = document.createElement('span');
  state.dataset.state = session.state;
  state.textContent = stateLabel[session.state];
  meta.append(`${session.project || '未指定專案'} · `, state, ` · ${minutesAgo(session.lastActivityMs, now)}`);
  row.append(name, meta);
  const size = contextHint(session.contextTokens);
  if (size) {
    const context = document.createElement('p');
    context.className = size.warn ? 'session-context warn' : 'session-context';
    context.textContent = size.text;
    row.append(context);
  }
  if (session.lastPrompt) {
    const last = document.createElement('p');
    last.className = 'session-last';
    last.textContent = `最近交代：${session.lastPrompt}`;
    row.append(last);
  }
  return row;
}

function addSessionSearch(target: Extract<PanelTarget, { kind: 'meeting' }>): void {
  const controls = document.createElement('div');
  controls.className = 'session-search-controls';
  const input = document.createElement('input');
  input.id = 'session-search';
  input.type = 'search';
  input.placeholder = '搜尋名稱、專案或最近動作';
  input.setAttribute('aria-label', input.placeholder);
  input.addEventListener('input', () => renderSessionPanel(target));
  const chips = document.createElement('div');
  chips.className = 'session-filters';
  chips.setAttribute('role', 'group');
  chips.setAttribute('aria-label', '篩選 session 狀態');
  const buttons = new Map<SessionFilter, HTMLButtonElement>();
  for (const filter of Object.keys(sessionFilters) as SessionFilter[]) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.sessionFilter = filter;
    button.addEventListener('click', () => {
      if (!sessionSearch) return;
      sessionSearch.filter = filter;
      renderSessionPanel(target);
    });
    buttons.set(filter, button);
    chips.append(button);
  }
  const results = document.createElement('div');
  sessionSearch = { input, buttons, filter: 'all', results };
  controls.append(input, chips, createNewSessionRow(target.area));
  panelContent.append(controls, results);
}

/** Opens a blank Claude/Codex session (no to-do) in a chosen project folder; it lists itself after its first message. */
function createNewSessionRow(kind: MeetingEmployee): HTMLElement {
  const version = panelVersion;
  const row = document.createElement('div');
  row.className = 'new-session';
  const project = document.createElement('select');
  project.setAttribute('aria-label', '新 session 的專案資料夾');
  project.disabled = true;
  const placeholder = document.createElement('option');
  placeholder.value = '';
  placeholder.textContent = '選擇專案資料夾…';
  project.append(placeholder);
  const pick = document.createElement('button');
  pick.type = 'button';
  pick.textContent = '其他資料夾…';
  // Listing projects renews the folder IDs, so a folder picked before it finishes would be rejected.
  pick.disabled = true;
  const start = document.createElement('button');
  start.type = 'button';
  start.className = 'new-session-start';
  start.textContent = `新增 ${kind === 'claude' ? 'Claude' : 'Codex'} session`;
  start.disabled = true;
  project.addEventListener('change', () => { start.disabled = !project.value; });
  pick.addEventListener('click', async () => {
    try {
      const chosen = await window.office.pickProject();
      if (!chosen || version !== panelVersion) return;
      if (!Array.from(project.options).some((item) => item.value === chosen.projectId)) {
        const option = document.createElement('option');
        option.value = chosen.projectId;
        option.textContent = chosen.label;
        project.append(option);
      }
      project.disabled = false;
      project.value = chosen.projectId;
      start.disabled = false;
    } catch (error) {
      if (version === panelVersion) showTransientStatus(panelMessage, errorMessage(error));
    }
  });
  start.addEventListener('click', async () => {
    if (!project.value || start.getAttribute('aria-disabled') === 'true') return;
    start.setAttribute('aria-disabled', 'true');
    showTransientStatus(panelMessage, '正在開啟終端機…');
    try {
      const result = await window.office.startConversation(kind, project.value, '');
      if (version === panelVersion) {
        showTransientStatus(panelMessage, result === '已略過' ? result : `${result}；送出第一則訊息後會出現在清單`);
      }
    } catch (error) {
      if (version === panelVersion) showTransientStatus(panelMessage, assignmentErrorMessage(error));
    } finally {
      start.setAttribute('aria-disabled', 'false');
    }
  });
  row.append(project, pick, start);
  void window.office.listProjects().then((projects) => {
    if (version !== panelVersion) return;
    for (const { projectId, label } of projects) {
      const option = document.createElement('option');
      option.value = projectId;
      option.textContent = label;
      project.append(option);
    }
    project.disabled = !projects.length;
  }).catch((error: unknown) => {
    if (version === panelVersion) showTransientStatus(panelMessage, assignmentErrorMessage(error));
  }).finally(() => { pick.disabled = false; });
  return row;
}

function createForkButton(session: Session, key: string): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = '分支';
  button.setAttribute('aria-label', `分支：${session.name}`);
  button.setAttribute('aria-disabled', String(forking.has(key)));
  button.dataset.forkSession = session.sessionId;
  button.dataset.forkKey = key;
  button.addEventListener('click', async () => {
    if (forking.has(key)) return;
    const version = panelVersion;
    forking.add(key);
    button.setAttribute('aria-disabled', 'true');
    showTransientStatus(panelMessage, '正在開啟分支…', 15_000);
    try {
      const result = await window.office.forkSession(session.employeeId, session.sessionId);
      if (version === panelVersion) showTransientStatus(panelMessage, result);
    } catch (error) {
      if (version === panelVersion) showTransientStatus(panelMessage, `分支失敗：${errorMessage(error)}`);
    } finally {
      forking.delete(key);
      const current = Array.from(panelContent.querySelectorAll<HTMLButtonElement>('[data-fork-key]'))
        .find((candidate) => candidate.dataset.forkKey === key);
      current?.setAttribute('aria-disabled', 'false');
    }
  });
  return button;
}

let hiddenOpen = false;
/** The session whose name is being edited; kept outside the render so a poll does not wipe what was typed. */
let renaming: { key: string; value: string } | undefined;

function createRenameForm(target: Extract<PanelTarget, { kind: 'desk' | 'meeting' }>, session: Session, edit: { key: string; value: string }): HTMLFormElement {
  const form = document.createElement('form');
  form.className = 'session-rename';
  const input = document.createElement('input');
  input.className = 'session-rename-input';
  input.value = edit.value;
  input.placeholder = '留空會還原原本的名稱';
  input.setAttribute('aria-label', `重新命名：${session.name}`);
  input.addEventListener('input', () => { edit.value = input.value; });
  const save = document.createElement('button');
  save.type = 'submit';
  save.textContent = '儲存';
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.textContent = '取消';
  const close = () => { renaming = undefined; sessionPanelSignature = ''; renderSessionPanel(target); };
  cancel.addEventListener('click', close);
  form.addEventListener('keydown', (event) => { if (event.key === 'Escape') { event.stopPropagation(); close(); } });
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (save.getAttribute('aria-disabled') === 'true') return;
    const version = panelVersion;
    save.setAttribute('aria-disabled', 'true');
    try {
      await window.office.renameSession(session.employeeId, session.sessionId, edit.value);
    } catch (error) {
      if (version === panelVersion) showTransientStatus(panelMessage, `重新命名失敗：${errorMessage(error)}`, 8000);
      save.setAttribute('aria-disabled', 'false');
      return;
    }
    if (renaming === edit) renaming = undefined;
    if (version !== panelVersion) return;
    await refreshSnapshot();
    if (version !== panelVersion) return;
    sessionPanelSignature = '';
    renderSessionPanel(target);
  });
  form.append(input, save, cancel);
  return form;
}

async function changeHidden(target: Extract<PanelTarget, { kind: 'desk' | 'meeting' }>, change: Promise<PinnedSession[]>): Promise<void> {
  const version = panelVersion;
  try {
    hiddenSessions = await change;
    await refreshSnapshot();
  } catch (error) {
    if (version === panelVersion) showTransientStatus(panelMessage, `移除失敗：${errorMessage(error)}`, 8000);
    return;
  }
  if (version !== panelVersion) return;
  sessionPanelSignature = '';
  renderSessionPanel(target);
}

async function changePin(target: Extract<PanelTarget, { kind: 'desk' | 'meeting' }>, change: Promise<PinnedSession[]>): Promise<void> {
  const version = panelVersion;
  try {
    pins = await change;
  } catch (error) {
    if (version === panelVersion) showTransientStatus(panelMessage, `釘選失敗：${errorMessage(error)}`, 8000);
    return;
  }
  if (version !== panelVersion) return;
  sessionPanelSignature = '';
  renderSessionPanel(target);
}

function renderSessionPanel(target: Extract<PanelTarget, { kind: 'desk' | 'meeting' }>, opening = false): void {
  let sessions = target.kind === 'meeting'
    ? currentSessions : currentSessions.filter((session) => sessionKey(session) === target.sessionKey);
  const search = target.kind === 'meeting' ? sessionSearch : undefined;
  if (search) {
    const filtered = filterSessions(sessions, search.input.value, search.filter);
    sessions = filtered.sessions;
    for (const [filter, button] of search.buttons) {
      button.textContent = `${sessionFilters[filter]} ${filtered.counts[filter]}`;
      button.setAttribute('aria-pressed', String(search.filter === filter));
    }
  }
  const pinnedHere = target.kind === 'meeting' ? sessions.filter(isPinned) : [];
  const groups: ReturnType<typeof sessionGroups> = sessions.length || !search
    ? sessionGroups(target.kind === 'meeting' ? sessions.filter((session) => !isPinned(session)) : sessions,
      target.kind === 'meeting' ? target.area : undefined) : [];
  if (pinnedHere.length) groups.unshift({ id: 'pinned' as 'desks', name: '已釘選', members: pinnedHere });
  const missingPins = target.kind === 'meeting' && !search?.input.value.trim()
    ? pins.filter((pin) => !currentSessions.some((session) => session.employeeId === pin.employeeId && session.sessionId === pin.sessionId)
      && !hiddenSessions.some((item) => item.employeeId === pin.employeeId && item.sessionId === pin.sessionId)) : [];
  const now = Date.now();
  const signature = JSON.stringify([forkEmployees, groups, pins, hiddenSessions,  sessions.map((session) => minutesAgo(session.lastActivityMs, now))]);
  if (renaming && !currentSessions.some((session) => sessionKey(session) === renaming?.key)) renaming = undefined;
  if (signature === sessionPanelSignature) return;
  // Do not rebuild the list under the cursor while a name is being typed.
  if (renaming && sessionPanelSignature && document.activeElement?.classList.contains('session-rename-input')) return;
  sessionPanelSignature = signature;

  const list = document.createElement('div');
  list.className = 'session-list';
  const renameWasFocused = document.activeElement?.classList.contains('session-rename-input') ?? false;
  const activeKey = (document.activeElement as HTMLElement | null)?.dataset.resumeKey;
  const activeDismissKey = (document.activeElement as HTMLElement | null)?.dataset.dismissKey;
  const activeForkKey = (document.activeElement as HTMLElement | null)?.dataset.forkKey;
  let restoreFocus: HTMLButtonElement | undefined;
  for (const group of groups) {
    const heading = document.createElement('h2');
    heading.textContent = group.name;
    const rows = document.createElement('ul');
    for (const session of group.members) {
      const row = createSessionRow(session, now);
      const action = sessionDoing(session);
      if (action && action !== stateLabel[session.state]) {
        const doing = document.createElement('p');
        doing.textContent = action;
        row.append(doing);
      }

      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = '在終端機接續';
      button.dataset.resumeSession = session.sessionId;
      const key = sessionKey(session);
      button.dataset.resumeKey = key;
      const status = document.createElement('p');
      status.setAttribute('role', 'status');
      const current = resumeStates.get(key) ?? readyToResume;
      status.textContent = current.message;
      button.setAttribute('aria-disabled', String(current.pending));
      if (key === activeKey) restoreFocus = button;
      button.addEventListener('click', async () => {
        const version = panelVersion;
        const current = resumeStates.get(key) ?? readyToResume;
        if (current.pending) return;
        const pending = resumeState(current, { type: 'start' });
        resumeStates.set(key, pending);
        button.setAttribute('aria-disabled', 'true');
        status.textContent = pending.message;
        let result;
        try {
          const reply = await window.office.resumeSession(session.employeeId, session.sessionId);
          result = resumeState(pending, { type: 'finish', result: reply });
          if (session.state === 'done') await refreshSnapshot();
        } catch (error) {
          result = resumeState(pending, { type: 'error', message: errorMessage(error) });
        }
        if (version === panelVersion && currentSessions.some((item) => sessionKey(item) === key)) {
          resumeStates.set(key, result);
        } else {
          resumeStates.delete(key);
        }
        const currentButton = findResumeButton(key);
        currentButton?.setAttribute('aria-disabled', 'false');
        const currentStatus = currentButton?.nextElementSibling;
        if (currentStatus) currentStatus.textContent = version === panelVersion ? result.message : '';
        if (resumeStates.get(key) === result) {
          setTimeout(() => {
            if (resumeStates.get(key) !== result) return;
            resumeStates.delete(key);
            const latestStatus = findResumeButton(key)?.nextElementSibling;
            if (latestStatus) latestStatus.textContent = '';
          }, 4000);
        }
      });
      const actions = document.createElement('div');
      actions.className = 'session-actions';
      actions.append(button, status);
      if (forkEmployees.includes(session.employeeId)) {
        const fork = createForkButton(session, key);
        if (key === activeForkKey) restoreFocus = fork;
        actions.append(fork);
      }
      if (target.kind === 'meeting') {
        const pinned = isPinned(session);
        const pin = document.createElement('button');
        pin.type = 'button';
        pin.className = 'session-pin';
        pin.textContent = pinned ? '取消釘選' : '釘選';
        pin.setAttribute('aria-pressed', String(pinned));
        pin.addEventListener('click', () => void changePin(target, pinned
          ? window.office.unpinSession(session.employeeId, session.sessionId)
          : window.office.pinSession({
            employeeId: session.employeeId, sessionId: session.sessionId, name: session.name,
            project: session.project, text: session.lastPrompt ?? '',
          })));
        actions.append(pin);
        if (session.state === 'idle' || session.state === 'done') {
          const remove = document.createElement('button');
          remove.type = 'button';
          remove.className = 'session-hide';
          remove.textContent = '移除';
          remove.title = '從辦公室隱藏這個 session（不會刪除對話內容，可在最下方還原）';
          remove.setAttribute('aria-label', `移除：${session.name}`);
          remove.addEventListener('click', () => void changeHidden(target, window.office.hideSession(session.employeeId, session.sessionId)));
          actions.append(remove);
        }
      }
      if (target.kind === 'meeting') {
        const rename = document.createElement('button');
        rename.type = 'button';
        rename.textContent = '重新命名';
        rename.setAttribute('aria-label', `重新命名：${session.name}`);
        rename.addEventListener('click', () => {
          renaming = { key, value: session.name };
          sessionPanelSignature = '';
          renderSessionPanel(target);
          panelContent.querySelector<HTMLInputElement>('.session-rename-input')?.focus({ preventScroll: true });
        });
        actions.append(rename);
      }
      row.append(actions);
      if (renaming?.key === key && target.kind === 'meeting') row.append(createRenameForm(target, session, renaming));
      if (session.state === 'waiting' || session.state === 'done') {
        const dismiss = document.createElement('button');
        dismiss.type = 'button';
        const done = session.state === 'done';
        const action = done ? '標記為已處理' : isMeetingEmployee(session.employeeId) ? '移到會議室' : '改為待命';
        dismiss.textContent = action;
        if (done) dismiss.dataset.acknowledgeDone = session.sessionId;
        dismiss.dataset.dismissKey = key;
        dismiss.setAttribute('aria-disabled', String(dismissing.has(key)));
        const feedback = document.createElement('p');
        feedback.setAttribute('role', 'status');
        if (dismissing.has(key)) feedback.textContent = `正在${action}…`;
        if (key === activeDismissKey) restoreFocus = dismiss;
        dismiss.addEventListener('click', async () => {
          const version = panelVersion;
          if (dismissing.has(key)) return;
          dismissing.add(key);
          dismiss.setAttribute('aria-disabled', 'true');
          feedback.textContent = `正在${action}…`;
          let message = '';
          try {
            const moved = await (done
              ? window.office.acknowledgeDone(session.employeeId, session.sessionId)
              : window.office.dismissWaiting(session.employeeId, session.sessionId));
            await refreshSnapshot();
            if (!moved) message = 'Session 狀態已更新，請確認目前的狀態。';
          } catch (error) {
            message = `${action}失敗：${errorMessage(error)}`;
          } finally {
            dismissing.delete(key);
            const currentButton = Array.from(panelContent.querySelectorAll<HTMLButtonElement>('[data-dismiss-key]'))
              .find((candidate) => candidate.dataset.dismissKey === key);
            currentButton?.setAttribute('aria-disabled', 'false');
            const currentFeedback = currentButton?.nextElementSibling;
            if (currentFeedback) showTransientStatus(currentFeedback, version === panelVersion ? message : '');
          }
        });
        row.append(dismiss, feedback);
      } else if (key === activeDismissKey) {
        restoreFocus = button;
      }
      rows.append(row);
    }
    const section = document.createElement('section');
    section.dataset.sessionGroup = group.id;
    if (group.area) section.dataset.employeeId = group.area;
    if (!group.members.length) {
      const empty = document.createElement('li');
      empty.textContent = '目前沒有待命的 session';
      rows.append(empty);
    }
    section.append(heading, rows);
    list.append(section);
  }
  if (missingPins.length && target.kind === 'meeting') {
    const section = document.createElement('section');
    section.dataset.sessionGroup = 'pinned-missing';
    const heading = document.createElement('h2');
    heading.textContent = '已釘選（目前不在清單）';
    const rows = document.createElement('ul');
    for (const pin of missingPins) {
      const row = document.createElement('li');
      row.className = 'session-row pinned-row';
      const name = document.createElement('strong');
      name.textContent = pin.name || `對話 ${pin.sessionId.slice(0, 8)}`;
      const meta = document.createElement('p');
      meta.className = 'session-meta';
      meta.textContent = `${pin.project || '未指定專案'} · 對話 ${pin.sessionId.slice(0, 8)}`;
      row.append(name, meta);
      if (pin.text) {
        const last = document.createElement('p');
        last.className = 'session-last';
        last.textContent = `最近交代：${pin.text}`;
        row.append(last);
      }
      const unpin = document.createElement('button');
      unpin.type = 'button';
      unpin.className = 'session-pin';
      unpin.textContent = '取消釘選';
      unpin.addEventListener('click', () => void changePin(target, window.office.unpinSession(pin.employeeId, pin.sessionId)));
      row.append(unpin);
      rows.append(row);
    }
    section.append(heading, rows);
    list.prepend(section);
  }
  const showHidden = target.kind === 'meeting' && hiddenSessions.length > 0 && !search?.input.value.trim();
  if (showHidden) {
    const details = document.createElement('details');
    details.className = 'hidden-sessions';
    details.open = hiddenOpen;
    details.addEventListener('toggle', () => { hiddenOpen = details.open; });
    const summary = document.createElement('summary');
    summary.textContent = `已移除的 session（${hiddenSessions.length}）`;
    const rows = document.createElement('ul');
    for (const item of hiddenSessions) {
      const row = document.createElement('li');
      row.className = 'session-row';
      const name = document.createElement('strong');
      name.textContent = item.name || `對話 ${item.sessionId.slice(0, 8)}`;
      const meta = document.createElement('p');
      meta.className = 'session-meta';
      meta.textContent = `${item.project || '未指定專案'} · 對話 ${item.sessionId.slice(0, 8)}`;
      const restore = document.createElement('button');
      restore.type = 'button';
      restore.className = 'session-unhide';
      restore.textContent = '還原';
      restore.addEventListener('click', () => void changeHidden(target, window.office.unhideSession(item.employeeId, item.sessionId)));
      row.append(name, meta, restore);
      rows.append(row);
    }
    details.append(summary, rows);
    list.append(details);
  }
  if (!groups.length && !missingPins.length && !showHidden) {
    const empty = document.createElement('p');
    empty.textContent = search ? '沒有符合的 session' : '目前沒有 session';
    list.append(empty);
  }
  const scrollTop = panelContent.scrollTop;
  (search?.results ?? panelContent).replaceChildren(list);
  panelContent.scrollTop = opening ? 0 : scrollTop;
  if (renameWasFocused) panelContent.querySelector<HTMLInputElement>('.session-rename-input')?.focus({ preventScroll: true });
  else if (activeKey || activeDismissKey || activeForkKey) {
    (restoreFocus ?? search?.input ?? panelClose).focus({ preventScroll: true });
  }
}

function findResumeButton(key: string): HTMLButtonElement | undefined {
  return Array.from(panelContent.querySelectorAll<HTMLButtonElement>('[data-resume-key]'))
    .find((candidate) => candidate.dataset.resumeKey === key);
}

function clearPanelContent(): void {
  panelContent.classList.remove('assignment-content');
  panelContent.replaceChildren();
  showTransientStatus(panelMessage, '');
  refreshAssignmentSessions = undefined;
  refreshUsagePanel = undefined;
  sessionSearch = undefined;
  for (const [key, state] of resumeStates) {
    if (!state.pending) resumeStates.delete(key);
  }
}

function closePanel(restoreFocus = true): void {
  const returnTo = restoreFocus && currentPanel?.kind === 'assignment' && currentPanel.boardTrigger;
  if (returnTo) {
    const rowKey = panelTrigger?.dataset.assignmentRow;
    void openPanel({ kind: 'board' }, returnTo);
    const button = Array.from(panelContent.querySelectorAll<HTMLButtonElement>('.todo-assign'))
      .find((candidate) => candidate.dataset.assignmentRow === rowKey);
    button?.focus();
    return;
  }
  panelVersion++;
  renaming = undefined;
  panel.hidden = true;
  clearPanelContent();
  currentPanel = undefined;
  expandedBoard = undefined;
  refreshActivityPanel = undefined;
  panelTrigger?.setAttribute('aria-expanded', 'false');
  if (restoreFocus) {
    const focusTarget = panelTrigger?.isConnected === false ? boardHotspot : panelTrigger;
    focusTarget?.focus({ preventScroll: true });
  }
  panelTrigger = undefined;
  resize();
}

async function openPanel(target: PanelTarget, trigger: HTMLButtonElement): Promise<void> {
  const version = ++panelVersion;
  currentPanel = target;
  expandedBoard = undefined;
  refreshActivityPanel = undefined;
  panelTrigger?.setAttribute('aria-expanded', 'false');
  panelTrigger = trigger;
  panelTrigger.setAttribute('aria-expanded', 'true');
  panel.hidden = false;
  panel.dataset.loaded = 'false';
  panel.dataset.kind = target.kind;
  clearPanelContent();
  sessionPanelSignature = '';
  const title = byId('panel-title');
  resize();
  panelClose.focus({ preventScroll: true });

  try {
    if (target.kind === 'shelf') {
      title.textContent = '書架：共用規則';
      panelContent.textContent = '正在讀取共用規則…';
      const entries = await window.office.listShelf();
      if (version !== panelVersion) return;
      panelContent.replaceChildren();
      renderShelf(entries);
    } else if (target.kind === 'activity') {
      title.textContent = '活動紀錄';
      await renderActivity(version);
      return;
    } else if (target.kind === 'history') {
      title.textContent = '歷史指令';
      renderHistory(version);
    } else if (target.kind === 'usage') {
      title.textContent = '用量';
      let pending = false;
      let previous = '';
      const refresh = async () => {
        if (pending) return;
        pending = true;
        try {
          const data = await window.office.getUsage();
          if (version !== panelVersion) return;
          const signature = JSON.stringify(data);
          if (signature !== previous) renderUsage(panelContent, data);
          previous = signature;
          showTransientStatus(panelMessage, '');
          panel.dataset.loaded = 'true';
        } catch (error) {
          if (version === panelVersion) panelMessage.textContent = `讀取用量失敗：${errorMessage(error)}`;
        } finally {
          pending = false;
        }
      };
      refreshUsagePanel = () => void refresh();
      panelContent.textContent = '正在讀取用量…';
      await refresh();
      return;
    } else if (target.kind === 'settings') {
      title.textContent = '設定';
      panelContent.textContent = '正在讀取設定…';
      await pendingSettings?.catch(() => undefined);
      if (version !== panelVersion) return;
      const saved = await window.office.getSettings();
      if (version !== panelVersion) return;
      renderSettings(saved, version);
    } else if (target.kind === 'board') {
      title.textContent = '白板';
      const container = document.createElement('section');
      container.className = 'board-expanded';
      panelContent.append(container);
      expandedBoard = makeBoard(container);
      renderBoard(expandedBoard);
      void refreshTodos();
    } else if (target.kind === 'assignment') {
      title.textContent = '交辦';
      await renderAssignment(target.text, version);
      if (version !== panelVersion) return;
    } else if (target.kind === 'desk' || target.kind === 'meeting') {
      title.textContent = target.kind === 'desk' ? `書桌 ${String(target.seat).padStart(2, '0')}` : '全部 session';
      if (target.kind === 'meeting') {
        try {
          [pins, hiddenSessions] = await Promise.all([window.office.listPins(), window.office.listHidden()]);
        } catch {
          // Pins are a convenience; the session list still works without them.
        }
        if (version !== panelVersion) return;
        addSessionSearch(target);
      }
      renderSessionPanel(target, true);
    } else if (target.kind === 'locker') {
      title.textContent = trigger.title;
      panelContent.textContent = '正在讀取鐵櫃…';
      const result = lockerView(target.seat, await window.office.listLocker(target.seat));
      if (version !== panelVersion) return;
      title.textContent = result.title;
      panelContent.replaceChildren();
      for (const { title, paths } of result.groups) {
        const heading = document.createElement('h2');
        heading.textContent = title;
        panelContent.append(heading);
        addPathList(paths);
      }
      if (result.note || !result.groups.length) {
        const detail = document.createElement('p');
        detail.textContent = result.note ?? '目前沒有可列出的規則或記憶。';
        panelContent.append(detail);
      }
    }
    panel.dataset.loaded = 'true';
  } catch (error) {
    if (version !== panelVersion) return;
    panelContent.replaceChildren();
    panelMessage.textContent = `讀取失敗：${errorMessage(error)}`;
  }
}

/** Search box over what the user typed into Claude in the last 14 days, with a resume button per hit. */
function renderHistory(version: number): void {
  const input = document.createElement('input');
  input.id = 'history-search';
  input.type = 'search';
  input.placeholder = '搜尋你交代過的指令';
  input.setAttribute('aria-label', input.placeholder);
  input.maxLength = 100;
  const results = document.createElement('div');
  results.className = 'history-results';
  panelContent.replaceChildren(input, results);
  let latest = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const run = async () => {
    const ticket = ++latest;
    try {
      const hits = await window.office.searchHistory(input.value.trim());
      if (version !== panelVersion || ticket !== latest) return;
      renderHistoryResults(results, hits, currentSessions, async (hit, button) => {
        if (button.getAttribute('aria-disabled') === 'true') return;
        button.setAttribute('aria-disabled', 'true');
        showTransientStatus(panelMessage, '正在開啟終端機…', 15_000);
        try {
          const outcome = await window.office.resumeSession(hit.employeeId, hit.sessionId);
          if (version === panelVersion) showTransientStatus(panelMessage, outcome);
        } catch (error) {
          if (version === panelVersion) showTransientStatus(panelMessage, `接續失敗：${errorMessage(error)}`, 8000);
        } finally {
          button.setAttribute('aria-disabled', 'false');
        }
      });
      panelMessage.textContent = '';
      panel.dataset.loaded = 'true';
    } catch (error) {
      if (version === panelVersion && ticket === latest) panelMessage.textContent = `搜尋失敗：${errorMessage(error)}`;
    }
  };
  input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => void run(), 250);
  });
  results.textContent = '正在搜尋…';
  void run();
}

function assignmentErrorMessage(error: unknown): string {
  return errorMessage(error).replace(
    /^Error invoking remote method 'office:(?:listProjects|pickProject|startConversation|resumeSessionWithTodo)': Error: /,
    '',
  );
}

async function renderAssignment(text: string, version: number): Promise<void> {
  const todo = document.createElement('p');
  todo.textContent = text;
  const newConversation = document.createElement('section');
  newConversation.className = 'assignment-new';
  const heading = document.createElement('h2');
  heading.textContent = '開新對話';
  const ai = document.createElement('div');
  ai.className = 'assignment-ai';
  ai.setAttribute('role', 'group');
  ai.setAttribute('aria-label', '選擇 AI');

  const projectLabel = document.createElement('label');
  projectLabel.htmlFor = 'assignment-project';
  projectLabel.textContent = '專案資料夾';
  const project = document.createElement('select');
  project.id = 'assignment-project';
  project.disabled = true;
  const placeholder = document.createElement('option');
  placeholder.value = '';
  placeholder.textContent = '請選擇專案資料夾';
  project.append(placeholder);

  const start = document.createElement('button');
  start.type = 'button';
  start.id = 'assignment-start';
  start.textContent = '在終端機開新對話';
  start.disabled = true;
  let kind: MeetingEmployee | undefined;
  let pending = false;
  const updateStart = () => {
    start.disabled = !kind || !project.value;
    start.setAttribute('aria-disabled', String(pending));
  };
  project.addEventListener('change', updateStart);
  for (const [id, name] of [['claude', 'Claude'], ['codex', 'Codex']] as const) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = name;
    button.dataset.assignmentKind = id;
    button.setAttribute('aria-pressed', 'false');
    button.addEventListener('click', () => {
      kind = id;
      for (const choice of Array.from(ai.children)) choice.setAttribute('aria-pressed', String(choice === button));
      project.disabled = project.options.length <= 1;
      updateStart();
    });
    ai.append(button);
  }
  // Show each AI's remaining allowance next to its button so a nearly used-up one is not picked by accident.
  void (async () => {
    try {
      const { limits } = await window.office.getUsage();
      if (version !== panelVersion) return;
      for (const button of Array.from(ai.children) as HTMLButtonElement[]) {
        const hint = limitHint(limits[button.dataset.assignmentKind as 'claude' | 'codex']);
        if (!hint) continue;
        const note = document.createElement('small');
        note.className = hint.low ? 'assignment-limit low' : 'assignment-limit';
        note.textContent = hint.text;
        button.append(note);
      }
    } catch {
      // The usage panel is informational; choosing an AI must still work without it.
    }
  })();
  start.addEventListener('click', async () => {
    if (!kind || !project.value || pending) return;
    pending = true;
    updateStart();
    showTransientStatus(panelMessage, '正在開啟終端機…');
    try {
      const outcome = await window.office.startConversation(kind, project.value, text);
      if (version === panelVersion) showTransientStatus(panelMessage, outcome);
      void loadAssignmentNotes().then(updateBoards);
    } catch (error) {
      if (version === panelVersion) showTransientStatus(panelMessage, assignmentErrorMessage(error));
    } finally {
      pending = false;
      updateStart();
    }
  });
  // Any folder on this computer (under the home folder or an external drive) can be chosen with the system picker.
  const pick = document.createElement('button');
  pick.type = 'button';
  pick.id = 'assignment-pick';
  pick.textContent = '選擇其他資料夾…';
  pick.addEventListener('click', async () => {
    if (pick.getAttribute('aria-disabled') === 'true') return;
    pick.setAttribute('aria-disabled', 'true');
    try {
      const chosen = await window.office.pickProject();
      if (!chosen || version !== panelVersion) return;
      let option = Array.from(project.options).find((item) => item.value === chosen.projectId);
      if (!option) {
        option = document.createElement('option');
        option.value = chosen.projectId;
        option.textContent = chosen.label;
        project.append(option);
      }
      project.disabled = false;
      project.value = chosen.projectId;
      updateStart();
    } catch (error) {
      if (version === panelVersion) showTransientStatus(panelMessage, assignmentErrorMessage(error));
    } finally {
      pick.setAttribute('aria-disabled', 'false');
    }
  });
  newConversation.append(heading, ai, projectLabel, project, pick, start);
  panelContent.classList.add('assignment-content');
  panelContent.append(todo, newConversation, assignmentSessions(text, version));
  panelContent.scrollTop = 0;

  try {
    const projects = await window.office.listProjects();
    if (version !== panelVersion) return;
    for (const { projectId, label } of projects) {
      const option = document.createElement('option');
      option.value = projectId;
      option.textContent = label;
      project.append(option);
    }
    project.disabled = !kind || !projects.length;
  } catch (error) {
    if (version === panelVersion) showTransientStatus(panelMessage, assignmentErrorMessage(error));
  }
}

function assignmentSessions(text: string, version: number): HTMLElement {
  const section = document.createElement('section');
  const heading = document.createElement('h2');
  heading.textContent = '接續現有 session';
  const list = document.createElement('div');
  list.className = 'session-list assignment-sessions';
  let signature: string | undefined;
  let pending = false;
  refreshAssignmentSessions = () => {
    if (pending) return;
    const now = Date.now();
    const next = JSON.stringify(currentSessions.map((session) => [
      sessionKey(session), session.project, session.name, session.state, session.lastPrompt, minutesAgo(session.lastActivityMs, now),
    ]));
    if (signature === next) return;
    signature = next;

    const activeKey = (document.activeElement as HTMLElement | null)?.dataset.assignmentSessionKey;
    let restoreFocus: HTMLButtonElement | undefined;
    const groups = new Map<string, Session[]>();
    for (const session of currentSessions) {
      const project = session.project || '未指定專案';
      const members = groups.get(project) ?? [];
      members.push(session);
      groups.set(project, members);
    }
    list.replaceChildren();
    for (const [project, members] of groups) {
      const group = document.createElement('section');
      const title = document.createElement('h3');
      title.textContent = project;
      const rows = document.createElement('ul');
      for (const session of members) {
        const row = createSessionRow(session, now);
        const button = document.createElement('button');
        button.type = 'button';
        button.dataset.assignmentResume = session.sessionId;
        button.dataset.assignmentSessionKey = sessionKey(session);
        if (button.dataset.assignmentSessionKey === activeKey) restoreFocus = button;
        button.textContent = '接續並複製待辦';
        button.setAttribute('aria-label', `接續並複製待辦：${session.name}`);
        button.addEventListener('click', async () => {
          if (pending) return;
          pending = true;
          button.setAttribute('aria-disabled', 'true');
          showTransientStatus(panelMessage, '正在開啟終端機…');
          try {
            const outcome = await window.office.resumeSessionWithTodo(session.employeeId, session.sessionId, text);
            if (version === panelVersion) {
              showTransientStatus(panelMessage, outcome === '已略過' ? outcome : '已複製，終端機開好後貼上');
            }
            void loadAssignmentNotes().then(updateBoards);
            if (session.state === 'done') await refreshSnapshot();
          } catch (error) {
            if (version === panelVersion) showTransientStatus(panelMessage, assignmentErrorMessage(error));
          } finally {
            pending = false;
            button.setAttribute('aria-disabled', 'false');
            if (version === panelVersion) refreshAssignmentSessions?.();
          }
        });
        row.append(button);
        rows.append(row);
      }
      group.append(title, rows);
      list.append(group);
    }
    if (!groups.size) {
      const empty = document.createElement('p');
      empty.textContent = '目前沒有 session';
      list.append(empty);
    }
    if (activeKey) (restoreFocus ?? panelClose).focus({ preventScroll: true });
  };
  refreshAssignmentSessions();
  section.append(heading, list);
  return section;
}

async function renderActivity(version: number): Promise<void> {
  const filterLabel = document.createElement('label');
  filterLabel.textContent = '員工篩選';
  const filter = document.createElement('select');
  filter.id = 'activity-filter';
  filterLabel.append(filter);
  const list = document.createElement('ol');
  list.className = 'activity-list';
  const empty = document.createElement('p');
  empty.textContent = '正在讀取活動紀錄…';
  panelContent.append(filterLabel, empty, list);

  let optionsKey = '';
  let events: Awaited<ReturnType<OfficeApi['getActivity']>> = [];
  let loading = false;
  function updateFilter(): void {
    const employees = (snapshot?.statuses ?? []).filter((person) => person.id !== null);
    const options = [['', '全部'], ...employees.map((person) => [
      String(person.座位), person.名稱,
    ])];
    const key = JSON.stringify(options);
    if (key === optionsKey) return;
    optionsKey = key;
    const selected = filter.value;
    filter.replaceChildren(...options.map(([value, name]) => {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = name;
      return option;
    }));
    filter.value = options.some(([value]) => value === selected) ? selected : '';
  }

  function renderRows(): void {
    const rows = recentActivity(events, filter.value ? Number(filter.value) : undefined);
    empty.textContent = '目前沒有活動紀錄';
    empty.hidden = rows.length > 0;
    list.replaceChildren(...rows.map((event) => {
      const row = document.createElement('li');
      const time = document.createElement('time');
      time.textContent = formatActivityTime(event.時間);
      const name = document.createElement('strong');
      name.textContent = event.員工;
      const summary = document.createElement('p');
      summary.textContent = event.摘要;
      row.append(time, name, summary);
      return row;
    }));
  }

  async function refresh(): Promise<void> {
    updateFilter();
    if (loading) return;
    loading = true;
    try {
      events = await window.office.getActivity();
      if (version !== panelVersion) return;
      panelMessage.textContent = '';
      renderRows();
      panel.dataset.loaded = 'true';
    } catch (error) {
      if (version !== panelVersion) return;
      empty.hidden = true;
      panelMessage.textContent = `讀取活動紀錄失敗：${errorMessage(error)}`;
    } finally {
      loading = false;
    }
  }

  filter.addEventListener('change', renderRows);
  refreshActivityPanel = () => void refresh();
  await refresh();
}

function renderSettings(saved: Settings, version: number): void {
  let view = settingsView(saved);
  panelContent.replaceChildren();
  const controls = new Map<keyof Settings, HTMLInputElement>();

  function updateControls(): void {
    for (const [key, input] of controls) {
      input.checked = view.displayed[key] ?? false;
      input.setAttribute('aria-disabled', String(view.saving));
    }
  }

  for (const key of ['通知', '提示音', '開機啟動'] as const) {
    const label = document.createElement('label');
    label.className = 'setting-row';
    label.textContent = key;
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.setAttribute('role', 'switch');
    input.setAttribute('aria-label', key);
    input.setAttribute('aria-describedby', 'panel-message');
    controls.set(key, input);
    label.append(input);
    panelContent.append(label);
    input.addEventListener('click', (event) => {
      if (view.saving) event.preventDefault();
    });
    input.addEventListener('change', async () => {
      if (view.saving || version !== panelVersion) return;
      view = settingsView(view.saved, { [key]: input.checked });
      panelMessage.textContent = '正在儲存設定…';
      updateControls();
      let message = '';
      try {
        pendingSettings = window.office.setSettings({ [key]: view.displayed[key] ?? false });
        view = finishSettings(view, await pendingSettings);
      } catch (error) {
        view = finishSettings(view);
        message = `儲存設定失敗：${errorMessage(error)}`;
      } finally {
        pendingSettings = undefined;
      }
      if (version !== panelVersion) return;
      panelMessage.textContent = message;
      updateControls();
    });
  }
  updateControls();
}

function makeBoard(container: HTMLElement): BoardView {
  const header = document.createElement('header');
  header.className = 'board-header';
  const title = document.createElement('h2');
  title.textContent = '待辦任務';
  const audience = document.createElement('small');
  audience.textContent = '全員可讀';
  header.append(title, audience);
  const list = document.createElement('ul');
  list.className = 'todo-list';
  if (container.id === 'board') list.id = 'todo-list';
  list.setAttribute('aria-label', '待辦清單');
  const empty = document.createElement('li');
  empty.textContent = '目前沒有待辦任務';
  const message = document.createElement('p');
  message.className = 'board-message';
  message.setAttribute('role', 'status');
  message.id = container.id === 'board' ? 'board-message' : 'expanded-board-message';
  const form = document.createElement('form');
  form.className = 'board-form';
  const input = document.createElement('input');
  input.type = 'text';
  input.placeholder = '新增一筆待辦…';
  input.setAttribute('aria-label', '新增一筆待辦');
  input.setAttribute('aria-describedby', message.id);
  const submit = document.createElement('button');
  submit.type = 'submit';
  submit.textContent = '新增';
  form.append(input, submit);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (todoBusy || !boardId) return;
    const expectedBoardId = boardId;
    const value = input.value;
    if (!value.trim()) {
      input.setAttribute('aria-invalid', 'true');
      input.focus();
      todoMessage = '請輸入待辦內容。';
      updateBoards();
      return;
    }
    input.removeAttribute('aria-invalid');
    void editBoard(async () => {
      const updated = await window.office.addTodo(value, expectedBoardId);
      if (input.value === value) input.value = '';
      return updated;
    });
  });
  input.addEventListener('input', () => input.removeAttribute('aria-invalid'));
  container.append(header, list, message, form);
  return { list, message, empty };
}

const inlineBoard = makeBoard(byId('board'));

function renderBoard({ list, message, empty }: BoardView): void {
  message.textContent = todoMessage;
  message.hidden = !todoMessage;
  if (!todos.length) {
    if (todoMessage) list.replaceChildren();
    else if (list.firstChild !== empty) list.replaceChildren(empty);
    return;
  }

  const oldRows = new Map(Array.from(list.children, (row) => [(row as HTMLElement).dataset.key, row]));
  for (const [index, item] of todos.entries()) {
    const key = JSON.stringify([item.boardId, item.line, item.text, item.occurrence]);
    let row = oldRows.get(key);
    if (!row) {
      row = document.createElement('li');
      (row as HTMLElement).dataset.key = key;
      const label = document.createElement('label');
      const input = document.createElement('input');
      input.type = 'checkbox';
      const name = document.createElement('span');
      name.textContent = item.text || '未命名待辦';
      input.addEventListener('change', () => {
        const done = !input.checked;
        input.checked = done;
        if (!todoBusy) void editBoard(() => window.office.toggleTodo(item.line, { ...item, done }));
      });
      label.append(input, name);
      row.append(label);
    }
    row.querySelector('input')!.checked = item.done;
    const assignment = row.querySelector<HTMLButtonElement>('.todo-assign');
    const preview = Array.from(item.text).slice(0, 20).join('');
    const view = assignmentButtonView(preview, assignmentNotes.get(item.text), formatActivityTime);
    // Show where an open to-do went right under it, not only in a tooltip.
    const tag = row.querySelector<HTMLElement>('.todo-assigned');
    if (item.done || !view.tag) {
      tag?.remove();
    } else if (tag) {
      tag.textContent = view.tag;
    } else {
      const small = document.createElement('small');
      small.className = 'todo-assigned';
      small.textContent = view.tag;
      row.querySelector('label')?.append(small);
    }
    if (item.done) {
      assignment?.remove();
    } else if (assignment) {
      assignment.textContent = view.text;
      assignment.title = view.title;
      assignment.setAttribute('aria-label', view.label);
    } else {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'todo-assign';
      button.textContent = view.text;
      button.title = view.title;
      button.setAttribute('aria-label', view.label);
      button.setAttribute('aria-controls', 'panel');
      button.setAttribute('aria-expanded', 'false');
      button.dataset.assignmentRow = key;
      button.addEventListener('click', () => {
        const boardTrigger = list !== inlineBoard.list && currentPanel?.kind === 'board' ? panelTrigger : undefined;
        void openPanel({ kind: 'assignment', text: item.text, boardTrigger }, button);
      });
      row.append(button);
    }
    if (list.children[index] !== row) list.insertBefore(row, list.children[index] ?? null);
    oldRows.delete(key);
  }
  for (const row of oldRows.values()) row.remove();
}

function updateBoards(): void {
  renderBoard(inlineBoard);
  if (expandedBoard) renderBoard(expandedBoard);
}

function refreshTodos(): Promise<void> {
  if (todoBusy) return Promise.resolve();
  return pendingTodos ??= loadTodos().finally(() => { pendingTodos = undefined; });
}

let assignmentNotes = new Map<string, AssignmentNote>();

async function loadAssignmentNotes(): Promise<void> {
  try {
    assignmentNotes = new Map((await window.office.listAssignments()).map((note) => [note.text, note]));
  } catch {
    // The note is only a reminder; the whiteboard works without it.
  }
}

async function loadTodos(notice = ''): Promise<void> {
  const version = ++todoVersion;
  await loadAssignmentNotes();
  if (version !== todoVersion) return;
  try {
    const board = await window.office.getTodos();
    if (version !== todoVersion) return;
    boardId = board.boardId;
    todos = board.items;
    todoMessage = notice;
  } catch (error) {
    if (version !== todoVersion) return;
    boardId = undefined;
    todos = [];
    todoMessage = `讀取待辦失敗：${errorMessage(error)}`;
  }
  updateBoards();
}

async function editBoard(edit: () => Promise<TodoBoard>): Promise<void> {
  ++todoVersion;
  todoBusy = true;
  try {
    const board = await edit();
    boardId = board.boardId;
    todos = board.items;
    todoMessage = '';
  } catch (error) {
    if (errorMessage(error).includes(TODO_CONFLICT)) {
      await loadTodos('待辦已被外部修改，已重新載入');
    } else {
      todoMessage = `儲存待辦失敗：${errorMessage(error)}`;
    }
  } finally {
    todoBusy = false;
    updateBoards();
  }
}

function updateLobby(): void {
  const keys = assigned.lobby.map(sessionKey);
  const visible = new Set(keys);
  const justRemoved = [...lobbyButtons].filter(([key]) => !visible.has(key));
  for (const [key, button] of justRemoved) {
    if (document.activeElement === button) {
      document.querySelector<HTMLButtonElement>('[data-meeting]')?.focus({ preventScroll: true });
    }
    button.remove();
    lobbyButtons.delete(key);
  }
  lobbyPeople = arrangeLobby(keys, lobbyPeople, layout.lobby, performance.now());
  for (const [index, session] of assigned.lobby.entries()) {
    const key = keys[index];
    let button = lobbyButtons.get(key);
    if (!button) {
      button = createLobbyButton(document, session, window.office, lobbyStatus, refreshSnapshot);
      position(button, lobbyPersonRect(lobbyPeople[index].position));
      byId('hotspots').append(button);
      lobbyButtons.set(key, button);
    }
    const label = `${session.name}：完成了，點擊接續`;
    button.title = label;
    button.setAttribute('aria-label', label);
  }
  lobbyOverflow.hidden = !assigned.lobbyOverflow;
  lobbyOverflow.textContent = assigned.lobbyOverflow ? `+${assigned.lobbyOverflow}` : '';
}

function acceptSnapshot(value: OfficeSnapshot, sessions: Session[]): void {
  snapshot = value;
  snapshotError = undefined;
  assigned = assignSeats(sessions, layout.desks.length);
  updateLobby();
  const seated = [...assigned.desks, ...assigned.lobby];
  const seatedKeys = new Set(seated.map(sessionKey));
  currentSessions = [...seated, ...sessions.filter((session) => !seatedKeys.has(sessionKey(session)))];
  const sessionKeys = new Set(sessions.map(sessionKey));
  for (const [key, state] of resumeStates) {
    if (!state.pending && !sessionKeys.has(key)) resumeStates.delete(key);
  }
  const counts = sessionBadges(sessions, layout.desks.length);
  badge.textContent = counts.working;
  waitingBadge.textContent = counts.waiting;
  waitingBadge.hidden = !counts.waiting;
  for (const [index, desk] of layout.desks.entries()) {
    const session = assigned.desks[index];
    const doing = session && sessionDoing(session);
    const bubble = bubbles.get(desk.id)!;
    bubble.frame.hidden = !doing;
    bubble.frame.dataset.state = session?.state ?? '';
    if (session?.state !== 'waiting') bubble.frame.style.opacity = '';
    bubble.text.textContent = doing ? bubbleText(doing) : '';
    const rect = deskLabelRect(desk);
    if (doing) rect.y = desk.y + desk.h + 1;
    const label = labels.get(desk.id)!;
    position(label, rect);
    label.hidden = !session;
    label.textContent = session ? deskName(session.name) : '';
    label.title = session?.name ?? '';

    const button = deskButtons.get(desk.id)!;
    const seat = String(desk.id).padStart(2, '0');
    button.title = session?.name ?? '';
    button.setAttribute('aria-label', `書桌 ${seat}，${session ? `${session.name}，${stateLabel[session.state]}` : '空位'}`);
  }
  for (const [seat, button] of lockerButtons) {
    const employee = value.statuses.find((person) => person.座位 === seat && person.id !== null);
    const name = lockerLabel(seat, assigned.desks[seat - 1]?.name, employee?.名稱);
    button.title = name;
    button.setAttribute('aria-label', name);
  }

  for (const room of meetingRooms) {
    const display = meetingDisplays.get(room.area)!;
    const { shown, overflow } = meetingView(assigned.meeting, room.area);
    const color = meetingColors[room.area];
    for (const [index, person] of display.people.entries()) {
      person.hidden = index >= shown.length;
      if (person.hidden) delete person.dataset.meetingOccupant;
      else person.dataset.meetingOccupant = color;
    }
    display.tooltip.textContent = `${meetingLabel[room.area]}：${shown.length + overflow} 位待命`;
    display.overflow.hidden = !overflow;
    display.overflow.textContent = overflow ? `+${overflow}` : '';
  }

  if (currentPanel?.kind === 'desk' || currentPanel?.kind === 'meeting') renderSessionPanel(currentPanel);
  if (currentPanel?.kind === 'locker') {
    const session = assigned.desks[currentPanel.seat - 1];
    if (currentPanel.sessionKey !== (session && sessionKey(session))) closePanel();
  }
  refreshActivityPanel?.();
  refreshUsagePanel?.();
  refreshAssignmentSessions?.();
  updateScreen();
}

async function refreshSnapshot(): Promise<void> {
  const read = ++snapshotRead;
  try {
    // getSnapshot waits for the main process to finish loading the roster.
    const value = await window.office.getSnapshot();
    const sessions = await window.office.getSessions();
    const employees = await window.office.getForkKinds().catch(() => []);
    if (read === snapshotRead) {
      forkEmployees = employees;
      acceptSnapshot(value, sessions);
    }
  } catch (error) {
    if (read !== snapshotRead) return;
    snapshot = undefined;
    snapshotError = errorMessage(error);
    closePanel(false);
    updateScreen();
  }
}

async function start(): Promise<void> {
  scene.style.width = `${layout.width}px`;
  scene.style.height = `${layout.height}px`;
  canvas.width = layout.width;
  canvas.height = layout.height;
  resize();
  window.addEventListener('resize', resize);
  reload.addEventListener('click', () => window.location.reload());
  panelClose.addEventListener('click', () => closePanel());
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !panel.hidden) closePanel();
  });
  makeHotspot(layout.bookshelf, '開啟書架的共用規則', { kind: 'shelf' }).dataset.shelf = '';
  for (const cell of layout.locker.cells) {
    const button = makeHotspot(cell, lockerLabel(cell.id), { kind: 'locker', seat: cell.id });
    button.dataset.locker = String(cell.id);
    lockerButtons.set(cell.id, button);
  }
  boardHotspot = makeHotspot(layout.whiteboardText, '開啟白板的待辦任務', { kind: 'board' });
  boardHotspot.dataset.board = '';
  const board = byId('board');
  position(board, layout.whiteboardText);
  position(badge, layout.badge);
  const { x, y, w, h } = layout.badge;
  position(waitingBadge, { x, y: y + h + 2, w, h: 13 });
  position(lobbyOverflow, layout.lobbyWalk.overflow);
  position(lobbyStatus, { x: 91, y: 92, w: 354, h: 11 });
  for (const room of meetingRooms) {
    const { area, x, y, w } = room;
    const button = makeHotspot(room, meetingLabel[area], { kind: 'meeting', area });
    button.dataset.meeting = '';
    button.dataset.employeeId = area;
    const tooltip = document.createElement('span');
    tooltip.id = `meeting-tooltip-${area}`;
    tooltip.className = 'meeting-tooltip';
    tooltip.setAttribute('role', 'tooltip');
    button.setAttribute('aria-describedby', tooltip.id);
    const overflow = document.createElement('span');
    overflow.className = 'meeting-overflow';
    overflow.dataset.employeeId = area;
    overflow.hidden = true;
    position(tooltip, { x: x + 8, y: y + 2, w: w - 45, h: 13 });
    position(overflow, { x: x + w - 34, y: y + 2, w: 24, h: 13 });
    byId('hotspots').append(tooltip, overflow);
    const sprite = layout.meetingSprites[meetingColors[area]];
    const people = room.seats.map((seat) => {
      const person = document.createElement('span');
      person.className = 'meeting-person';
      person.dataset.employeeId = area;
      person.hidden = true;
      person.style.backgroundImage = `url("./sprites/${sprite.file}")`;
      person.style.transform = seat.x > x + w / 2 ? 'scaleX(-1)' : '';
      position(person, meetingSpriteRect(seat, sprite.frameWidth, sprite.frameHeight));
      byId('desk-labels').append(person);
      meetingPeople.push(person);
      return person;
    });
    meetingDisplays.set(area, { people, overflow, tooltip });
  }
  for (const [kind, name] of [['activity', '活動紀錄'], ['settings', '設定'], ['usage', '用量'], ['history', '歷史']] as const) {
    const button = byId<HTMLButtonElement>(`open-${kind}`);
    button.textContent = name;
    button.setAttribute('aria-label', name);
    button.addEventListener('click', () => void openPanel({ kind }, button));
  }
  for (const desk of layout.desks) {
    const bubble = document.createElement('span');
    bubble.className = 'desk-bubble';
    bubble.dataset.bubble = String(desk.id);
    bubble.hidden = true;
    const bubbleLabel = document.createElement('span');
    bubbleLabel.className = 'desk-bubble-text';
    bubble.append(bubbleLabel);
    position(bubble, deskBubbleRect(desk, layout.width));
    byId('desk-bubbles').append(bubble);
    bubbles.set(desk.id, { frame: bubble, text: bubbleLabel });
    const label = document.createElement('span');
    label.className = 'desk-label';
    label.dataset.deskLabel = String(desk.id);
    position(label, deskLabelRect(desk));
    byId('desk-labels').append(label);
    labels.set(desk.id, label);
    const button = makeHotspot(desk, `開啟書桌 ${desk.id}`, { kind: 'desk', seat: desk.id });
    button.dataset.desk = String(desk.id);
    deskButtons.set(desk.id, button);
  }
  updateBoards();

  if (!window.office) {
    snapshotError = '無法連線到辦公室主程序。';
    updateScreen();
    return;
  }
  void startPolling(async () => {
    await refreshSnapshot();
    if (snapshot) await refreshTodos();
    initialTodosReady = true;
    updateScreen();
  }, (callback, delay) => window.setTimeout(callback, delay), 3000);

  try {
    await loadSprites();
    const context = canvas.getContext('2d', { alpha: false });
    if (!context) throw new Error('無法建立 Canvas 繪圖介面。');
    context.imageSmoothingEnabled = false;
    draw(context, 0, performance.now());
    assetsReady = true;
    updateScreen();
    const startedAt = performance.now();
    function animate(now: number): void {
      if (!scene.hidden && context) draw(context, reducedMotion.matches ? 0 : now - startedAt, now);
      requestAnimationFrame(animate);
    }
    requestAnimationFrame(animate);
  } catch (error) {
    spriteError = errorMessage(error);
    updateScreen();
  }
}

void start();
