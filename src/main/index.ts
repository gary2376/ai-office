import { resolveOfficePath } from '../shared/office-paths';
import { app, BrowserWindow, clipboard, dialog, ipcMain, nativeImage, Notification, shell, Tray } from 'electron';
import { lstatSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, isAbsolute, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ForkResult, OfficeSnapshot, RosterFile, Session, TodoExpectation } from '../shared/types';
import type { UsageSnapshot } from '../shared/usage';
import { createActivityLog } from './activity';
import { createConversationAssignment, resolveProjectsRoot, resumeWithTodo } from './assignment';
import { acknowledgeDone, dismissWaiting } from './dismiss-waiting';
import {
  createCompletionTracker, createLimitTracker, createSessionOutcomeTracker, createWaitingTracker,
  hasLowLimit, limitAlertTitle, outcomeTitle, trayTitle,
} from './notify';
import { expandPath, listShelf, loadRoster } from './roster';
import { listSessionLocker } from './locker';
import { assignSeats } from '../shared/seats';
import { createOpenAuthorization } from './open-policy';
import {
  createResumeDeduper, createSessionAuthorization, createSessionCache, discoverSessions,
  forkSession, resumeSession, sessionKind,
} from './sessions';
import { createAssignmentLog } from './assignment-log';
import { createHistoryReader } from './history';
import { createPinStore } from './pin-log';
import { withRenames, sessionNameInput } from './session-rename';
import { canHide, withoutHidden } from './hidden-sessions';
import { createTodoExpiry } from './todo-expiry';
import { createSettingsStore } from './settings';
import { resolveSmokePath } from './smoke-board';
import { captureSmoke } from './smoke-capture';
import { buildSnapshot } from './snapshot';
import { addTodoToFile, readTodos, toggleTodo } from './todo';
import { createUsageReader } from './usage';

const projectsRoot = resolveProjectsRoot();
const rosterPath = resolveOfficePath('roster');
const indexFile = join(__dirname, 'index.html');
const smoke = process.env.AI_OFFICE_SMOKE === '1';
const smokeRoot = process.env.AI_OFFICE_SMOKE_DIR;
const statusDir = smoke ? undefined : resolveOfficePath('status');
let smokeOutput: string | undefined;
let quitting = false;

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function rosterError(error: unknown): Error {
  const cause = error instanceof Error ? error.cause as NodeJS.ErrnoException | undefined : undefined;
  const reason = cause?.code === 'ENOENT' || cause?.code === 'ENOTDIR'
    ? '找不到檔案，請確認磁碟已掛載且名冊路徑正確。'
    : cause?.code === 'EACCES' || cause?.code === 'EPERM'
      ? '沒有讀取名冊的權限。'
      : message(error);
  return new Error(`無法載入員工名冊\n路徑：${rosterPath}\n原因：${reason}`);
}

async function createWindow(): Promise<void> {
  const window = new BrowserWindow({
    width: 1248,
    height: 580,
    minWidth: 960,
    minHeight: 540,
    useContentSize: true,
    show: !smoke,
    backgroundColor: '#201e28',
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: !smoke,
    },
  });
  const contents = window.webContents;
  contents.on('will-navigate', (event) => event.preventDefault());
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));

  const activity = createActivityLog();
  const assignmentLog = createAssignmentLog(app.getPath('userData'));
  const assignments = createConversationAssignment({
    smoke,
    projectRoots: smoke ? [] : [projectsRoot],
    record: (name, info) => {
      activity.recordAssignment(name);
      if (info) assignmentLog.record({ text: info.text, ai: info.kind === 'claude' ? 'Claude' : 'Codex', target: name });
    },
  });
  const pinStore = createPinStore(app.getPath('userData'));
  const hiddenStore = createPinStore(app.getPath('userData'), Date.now, 'hidden-sessions.json');
  const renameStore = createPinStore(app.getPath('userData'), Date.now, 'renamed-sessions.json', 1000);
  const todoExpiry = createTodoExpiry(app.getPath('userData'));
  const settings = createSettingsStore(app.getPath('userData'));
  // Only a packaged app can register itself; dev runs and smoke never touch the login items.
  function applyLoginItem(enabled: boolean): void {
    if (smoke || !app.isPackaged) return;
    try {
      app.setLoginItemSettings({ openAtLogin: enabled });
    } catch (error) {
      console.error(`無法更新開機啟動：${message(error)}`);
    }
  }
  applyLoginItem(settings.getSettings().開機啟動 === true);
  const completions = smoke ? undefined : createCompletionTracker(() => performance.now());
  const outcomes = smoke ? undefined : createSessionOutcomeTracker(() => performance.now());
  const waiting = smoke ? undefined : createWaitingTracker(() => performance.now());
  const limits = smoke ? undefined : createLimitTracker();
  const tray = smoke ? undefined : new Tray(nativeImage.createEmpty());
  tray?.setTitle('0/6');
  const showWindow = () => {
    if (window.isDestroyed()) return;
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  };
  tray?.on('click', showWindow);
  // Opening the app again (Dock, Spotlight, login item) brings the hidden window back instead of starting a second copy.
  app.on('activate', showWindow);
  app.on('second-instance', showWindow);
  window.on('close', (event) => {
    if (smoke || quitting) return;
    event.preventDefault();
    window.hide();
  });

  let roster: RosterFile | undefined;
  let rosterIdentity: string | undefined;
  let getCachedSessions: ReturnType<typeof createSessionCache> | undefined;
  const sessionAuthorization = createSessionAuthorization();
  const resumeOnce = createResumeDeduper();
  const forkOnce = createResumeDeduper<ForkResult>();
  const usageRoots = smoke ? {
    claude: resolveSmokePath(smokeRoot, smokeRoot && join(smokeRoot, 'usage-claude'), 'directory'),
    codex: resolveSmokePath(smokeRoot, smokeRoot && join(smokeRoot, 'usage-codex'), 'directory'),
  } : {
    claude: join(homedir(), '.claude', 'projects'),
    codex: join(homedir(), '.codex', 'sessions'),
  };
  // The status line bridge (hooks/office-statusline.cjs) saves Claude's rate-limit numbers in the shared limits directory.
  const claudeLimitsFile = smoke
    ? resolveSmokePath(smokeRoot, smokeRoot && join(smokeRoot, 'usage-claude-limits.json'), 'file')
    : join(resolveOfficePath('limits'), 'claude-limits.json');
  const readUsage = createUsageReader(usageRoots, { claudeLimitsFile });
  const searchHistory = createHistoryReader();
  let usage: UsageSnapshot | undefined;
  let usagePending: Promise<UsageSnapshot> | undefined;
  let publishedSessions: Session[] = [];
  let openLocker: { seat: number; identity: string } | undefined;
  let pathListRevision = 0;

  function lockerIdentity(seat: number): string {
    const session = assignSeats(publishedSessions, 6).desks[seat - 1];
    return JSON.stringify(session && [session.employeeId, session.sessionId, session.cwd, session.name]) ?? '';
  }

  function clearPathList() {
    pathListRevision++;
    openLocker = undefined;
    allowedPaths.clear();
  }
  let snapshot: OfficeSnapshot | undefined;
  let failure: Error | undefined;
  let pending: Promise<void> | undefined;
  const allowedPaths = createOpenAuthorization({ lstat: lstatSync, realpath: realpathSync });

  async function refresh(): Promise<void> {
    let next: RosterFile;
    try {
      if (smoke) resolveSmokePath(smokeRoot, rosterPath, 'file');
      next = await loadRoster(rosterPath);
    } catch (error) {
      clearPathList();
      publishedSessions = [];
      roster = undefined;
      rosterIdentity = undefined;
      getCachedSessions = undefined;
      sessionAuthorization.clear();
      assignments.clear();
      snapshot = undefined;
      completions?.update([], { 通知: false, 提示音: false });
      outcomes?.update([], { 通知: false, 提示音: false });
      waiting?.update([], { 通知: false, 提示音: false });
      tray?.setTitle('0/6');
      failure = rosterError(error);
      if (smoke) {
        console.error(message(failure));
        app.exit(1);
      }
      return;
    }

    if (smoke) {
      try {
        boardPath(next);
      } catch {
        return;
      }
    }
    const identity = JSON.stringify(next);
    if (identity !== rosterIdentity || !getCachedSessions) {
      clearPathList();
      publishedSessions = [];
      sessionAuthorization.clear();
      assignments.clear();
      getCachedSessions = createSessionCache(async () => withRenames(withoutHidden(await discoverSessions(next, undefined, statusDir), hiddenStore.list()), renameStore.list()));
    }
    rosterIdentity = identity;
    roster = next;
    failure = undefined;

    try {
      const sessions = getCachedSessions();
      const nextSnapshot = await buildSnapshot(next, undefined, undefined, undefined, statusDir, sessions);
      if (contents.isDestroyed()) return;
      activity.record(snapshot, nextSnapshot);
      snapshot = nextSnapshot;
      contents.send('office:snapshot', nextSnapshot);
      renderTray();
      const notificationSessions = waiting ? await getCachedSessions() : [];
      const preferences = settings.getSettings();
      for (const { session, reminder } of waiting?.update(notificationSessions, preferences) ?? []) {
        if (!Notification.isSupported()) break;
        new Notification({
          title: reminder ? `${session.name} 還在等你回覆` : `${session.name} 需要你回覆`,
          silent: !preferences.提示音,
        }).show();
      }
      for (const session of outcomes?.update(notificationSessions, preferences) ?? []) {
        if (!Notification.isSupported()) break;
        new Notification({
          title: outcomeTitle(session),
          silent: !preferences.提示音,
        }).show();
      }
      if (completions) {
        for (const employee of completions.update(nextSnapshot.statuses, preferences)) {
          if (!Notification.isSupported()) break;
          if (notificationSessions.some((session) => session.employeeId === employee.id &&
              (session.state === 'done' || session.state === 'overloaded'))) continue;
          new Notification({
            title: `${employee.名稱}完成了一段工作`,
            silent: !preferences.提示音,
          }).show();
        }
      }
    } catch (error) {
      // Keep serving the validated roster and the last successful snapshot.
      console.error(`無法更新座位狀態：${message(error)}`);
    }
  }

  function refreshSnapshot(): Promise<void> {
    return pending ??= refresh().finally(() => { pending = undefined; });
  }

  function currentRoster(): RosterFile {
    if (!roster) throw failure ?? new Error('正在載入員工名冊');
    return roster;
  }

  function refreshUsage(): Promise<UsageSnapshot> {
    return usagePending ??= (async () => {
      const current = roster;
      const sessions = await getCachedSessions?.().catch(() => []) ?? [];
      const ids = {
        claude: current?.員工.find((seat) => sessionKind(seat) === 'claude')?.id,
        codex: current?.員工.find((seat) => sessionKind(seat) === 'codex')?.id,
      };
      usage = await readUsage({
        claude: sessions.filter((session) => session.employeeId === ids.claude),
        codex: sessions.filter((session) => session.employeeId === ids.codex),
      });
      return usage;
    })().finally(() => { usagePending = undefined; });
  }

  function renderTray(): void {
    if (!snapshot) return;
    tray?.setTitle(trayTitle(
      snapshot.workingCount, snapshot.waitingSessionCount, snapshot.doneSessionCount,
      snapshot.overloadedSessionCount, hasLowLimit(usage?.limits),
    ));
  }

  function updateUsage(): void {
    void refreshUsage().then((next) => {
      renderTray();
      if (!limits || !Notification.isSupported()) return;
      const preferences = settings.getSettings();
      for (const alert of limits.update(next.limits, preferences)) {
        new Notification({ title: limitAlertTitle(alert), silent: !preferences.提示音 }).show();
      }
    }).catch(() => {
      if (usage) usage = { ...usage, partial: true };
    });
  }

  function boardPath(next = currentRoster()): string {
    const path = resolve(expandPath(next.共用.白板));
    if (!smoke) return path;
    try {
      return resolveSmokePath(smokeRoot, path, 'file');
    } catch (error) {
      console.error(message(error));
      app.exit(1);
      throw error;
    }
  }

  async function resumePublishedSession(employeeId: unknown, sessionId: unknown) {
    const sessions = sessionAuthorization.get();
    const current = currentRoster();
    const session = sessions.find((item) => item.employeeId === employeeId && item.sessionId === sessionId);
    const identity = rosterIdentity;
    const launch = async () => {
      const result = await resumeSession(current, sessions, employeeId, sessionId, { smoke });
      if (identity === rosterIdentity && session?.state === 'done' &&
          acknowledgeDone(current, sessions, employeeId, sessionId, { smoke, smokeRoot, statusDir })) {
        getCachedSessions?.invalidate();
      }
      return result;
    };
    if (smoke || !session) return launch();
    return resumeOnce(JSON.stringify([session.employeeId, session.sessionId, session.cwd]), launch);
  }

  const handlers: Record<string, (...args: unknown[]) => unknown> = {
    getActivity(seat) {
      if (seat !== undefined &&
          (typeof seat !== 'number' || !Number.isInteger(seat) || seat < 1 || seat > 6)) {
        throw new Error('座位必須是 1 至 6 的整數');
      }
      return activity.getActivity(seat);
    },
    getSettings: () => settings.getSettings(),
    setSettings: (patch) => {
      const saved = settings.setSettings(patch);
      applyLoginItem(saved.開機啟動 === true);
      return saved;
    },
    getUsage: () => usage ?? refreshUsage().catch(() => { throw new Error('目前無法讀取用量'); }),
    getForkKinds: () => currentRoster().員工.flatMap((seat) => seat.id && sessionKind(seat) ? [seat.id] : []),
    async getSnapshot() {
      if (pending) await pending;
      currentRoster();
      if (!snapshot) throw new Error('目前沒有可用的座位狀態');
      return snapshot;
    },
    async getSessions() {
      const get = getCachedSessions;
      if (!get) throw new Error('目前無法取得工作階段清單');
      const sessions = await get().catch(() => { throw new Error('目前無法取得工作階段清單'); });
      if (get !== getCachedSessions) throw new Error('員工名冊已更新，請重新取得 Session 清單');
      publishedSessions = sessions;
      if (openLocker && lockerIdentity(openLocker.seat) !== openLocker.identity) clearPathList();
      return sessionAuthorization.publish(sessions);
    },
    resumeSession: resumePublishedSession,
    forkSession(employeeId, sessionId) {
      const current = currentRoster();
      const sessions = sessionAuthorization.get();
      const session = sessions.find((item) => item.employeeId === employeeId && item.sessionId === sessionId);
      const identity = rosterIdentity;
      const launch = () => forkSession(current, sessions, employeeId, sessionId, {
        smoke, record: activity.recordFork,
        authorize() {
          if (identity !== rosterIdentity || !sessionAuthorization.get().some((item) =>
            item.employeeId === employeeId && item.sessionId === sessionId && item.cwd === session?.cwd)) {
            throw new Error('工作階段清單已更新，請重新操作');
          }
        },
      });
      if (!session) return launch();
      return forkOnce(JSON.stringify([session.employeeId, session.sessionId]), launch);
    },
    async listProjects() {
      const get = getCachedSessions;
      if (!get) throw new Error('目前無法取得專案清單');
      const sessions = await get().catch(() => { throw new Error('目前無法取得專案清單'); });
      if (get !== getCachedSessions) throw new Error('員工名冊已更新，請重新取得專案清單');
      return assignments.listProjects(sessions);
    },
    async pickProject() {
      if (smoke) return null;
      const chosen = await dialog.showOpenDialog(window, {
        title: '選擇專案資料夾', buttonLabel: '選擇', properties: ['openDirectory'],
        defaultPath: projectsRoot,
      });
      if (chosen.canceled || !chosen.filePaths[0]) return null;
      return assignments.addProject(chosen.filePaths[0]);
    },
    async startConversation(kind, projectId, text) {
      const result = await assignments.startNewConversation(kind, projectId, text);
      // The new session shows up in the meeting room without waiting for the next poll.
      getCachedSessions?.invalidate();
      void refreshSnapshot();
      return result;
    },
    listAssignments: () => assignmentLog.list(),
    listHidden: () => hiddenStore.list(),
    renameSession(employeeId, sessionId, name) {
      const session = sessionAuthorization.get().find((item) => item.employeeId === employeeId && item.sessionId === sessionId);
      if (!session) throw new Error('找不到這個 session，請重新整理後再試');
      const next = sessionNameInput(name);
      if (next) renameStore.pin({ employeeId: session.employeeId, sessionId: session.sessionId, name: next, project: session.project, text: '' });
      else renameStore.unpin(session.employeeId, session.sessionId);
      getCachedSessions?.invalidate();
      return refreshSnapshot();
    },
    async hideSession(employeeId, sessionId) {
      const session = sessionAuthorization.get().find((item) => item.employeeId === employeeId && item.sessionId === sessionId);
      if (!session) throw new Error('找不到這個 session，請重新整理後再試');
      if (!canHide(session)) throw new Error('進行中或等你回覆的 session 不能移除');
      const list = hiddenStore.pin({ employeeId, sessionId, name: session.name, project: session.project, text: '' });
      getCachedSessions?.invalidate();
      void refreshSnapshot();
      return list;
    },
    unhideSession(employeeId, sessionId) {
      const list = hiddenStore.unpin(employeeId, sessionId);
      getCachedSessions?.invalidate();
      void refreshSnapshot();
      return list;
    },
    listPins: () => pinStore.list(),
    pinSession(session) {
      const input = session as { employeeId?: unknown; sessionId?: unknown } | null;
      const listed = sessionAuthorization.get().find((item) =>
        item.employeeId === input?.employeeId && item.sessionId === input?.sessionId);
      if (!listed) throw new Error('找不到這個 session，請重新整理後再試');
      return pinStore.pin({ employeeId: listed.employeeId, sessionId: listed.sessionId, name: listed.name,
        project: listed.project, text: listed.lastPrompt ?? '' });
    },
    unpinSession: (employeeId, sessionId) => pinStore.unpin(employeeId, sessionId),
    async searchHistory(query) {
      if (typeof query !== 'string' || query.length > 100) throw new Error('搜尋文字不可超過 100 字');
      const seat = currentRoster().員工.find((item) => item.id && sessionKind(item) === 'claude');
      if (!seat?.id) return [];
      const sessions = await getCachedSessions?.().catch(() => []) ?? [];
      const labels = new Map(sessions.filter((item) => item.employeeId === seat.id)
        .map((item) => [item.sessionId, { name: item.name, project: item.project }]));
      return searchHistory(seat.偵測?.活動紀錄 ?? [], query, labels, seat.id);
    },
    async resumeSessionWithTodo(employeeId, sessionId, text) {
      const session = sessionAuthorization.get().find((item) =>
        item.employeeId === employeeId && item.sessionId === sessionId);
      const result = await resumeWithTodo(text, () => resumePublishedSession(employeeId, sessionId),
        (value) => clipboard.writeText(value), smoke);
      if (session && result !== '已略過') {
        const cwd = result === '已在終端機開啟（已改用家目錄）' ? undefined : session.cwd;
        activity.recordAssignment(cwd ? basename(resolve(cwd)).replace(/[\p{Cc}\u2028\u2029]/gu, '') : '家目錄');
        const seat = currentRoster().員工.find((item) => item.id === session.employeeId);
        const kind = seat && sessionKind(seat);
        assignmentLog.record({
          text, ai: kind === 'codex' ? 'Codex' : kind === 'claude' ? 'Claude' : seat?.名稱 ?? session.employeeId,
          target: session.name || session.project || '未命名 session',
        });
      }
      return result;
    },
    acknowledgeDone(employeeId, sessionId) {
      const handled = acknowledgeDone(currentRoster(), sessionAuthorization.get(), employeeId, sessionId, { smoke, smokeRoot, statusDir });
      if (handled) getCachedSessions?.invalidate();
      return handled;
    },
    dismissWaiting(employeeId, sessionId) {
      const current = currentRoster();
      const dismissed = dismissWaiting(current, sessionAuthorization.get(), employeeId, sessionId, { smoke, smokeRoot, statusDir });
      if (dismissed) getCachedSessions?.invalidate();
      return dismissed;
    },
    listShelf() {
      clearPathList();
      const shared = currentRoster().共用;
      const root = resolve(expandPath(shared.書架));
      const entries = listShelf(shared).map((entry) => ({
        ...entry,
        label: (relative(root, entry.path) || '共用資料夾') +
          (entry.label.endsWith('（讀取失敗）') ? '（讀取失敗）' : ''),
      }));
      return allowedPaths.publish(entries, [root]);
    },
    async listLocker(seat) {
      if (typeof seat !== 'number' || !Number.isInteger(seat) || seat < 1 || seat > 6) {
        throw new Error('座位必須是 1 至 6 的整數');
      }
      clearPathList();
      const revision = pathListRevision;
      const identity = lockerIdentity(seat);
      const { locker, roots, entryRoots } = await listSessionLocker(seat, currentRoster(), publishedSessions);
      if (revision !== pathListRevision || identity !== lockerIdentity(seat)) {
        throw new Error('鐵櫃內容已更新，請重新開啟');
      }
      openLocker = { seat, identity };
      return { ...locker, entries: allowedPaths.publish(locker.entries, roots, entryRoots) };
    },
    getTodos: () => readTodos(boardPath()),
    toggleTodo(line, expected) {
      if (typeof line !== 'number' || !Number.isSafeInteger(line) || line < 0) {
        throw new Error('待辦行號必須是非負整數');
      }
      const item = expected as Partial<TodoExpectation> | null | undefined;
      if (!item || typeof item.text !== 'string' || typeof item.done !== 'boolean' ||
          typeof item.boardId !== 'string' || !item.boardId || typeof item.occurrence !== 'number' ||
          !Number.isSafeInteger(item.occurrence) || item.occurrence < 0) {
        throw new Error('請提供待辦文字、完成狀態、白板識別與出現次序');
      }
      return toggleTodo(boardPath(), line, {
        text: item.text, done: item.done, boardId: item.boardId, occurrence: item.occurrence,
      });
    },
    addTodo(text, boardId) {
      if (typeof text !== 'string' || !text.trim() || /[\r\n\u2028\u2029]/.test(text)) {
        throw new Error('待辦內容必須是非空白的單行文字');
      }
      if (typeof boardId !== 'string' || !boardId) throw new Error('請提供白板識別');
      return addTodoToFile(boardPath(), text.trim(), boardId);
    },
    async openPath(path) {
      if (typeof path !== 'string' || !isAbsolute(path) || path.includes('\0')) {
        throw new Error('請提供有效的絕對路徑');
      }
      const decision = allowedPaths.decide(path);
      if (decision.action === 'reveal') {
        shell.showItemInFolder(decision.path);
        return;
      }
      const failure = await shell.openPath(decision.path);
      if (failure) throw new Error(`無法開啟路徑：${failure}`);
    },
  };

  const pageUrl = pathToFileURL(indexFile).href;
  for (const [method, handler] of Object.entries(handlers)) {
    ipcMain.handle(`office:${method}`, (event, ...args: unknown[]) => {
      if (event.sender !== contents || !event.senderFrame ||
          event.senderFrame !== contents.mainFrame || event.senderFrame.url !== pageUrl) {
        throw new Error('無法驗證操作來源');
      }
      if (args.length !== handler.length && !(method === 'getActivity' && args.length === 0)) {
        throw new Error('參數數量不符');
      }
      return handler(...args);
    });
  }

  void refreshSnapshot().then(updateUsage);
  const timer = setInterval(() => { void refreshSnapshot(); }, 3000);
  const usageTimer = setInterval(updateUsage, 60_000);
  // The roster may still be loading (boardPath throws then), so resolve the path inside the guarded call.
  const sweepTodos = () => { void (async () => todoExpiry.sweep(boardPath()))().catch(() => undefined); };
  sweepTodos();
  const todoTimer = setInterval(sweepTodos, 60_000);
  window.on('closed', () => {
    clearInterval(timer);
    clearInterval(usageTimer);
    clearInterval(todoTimer);
    tray?.destroy();
    for (const method of Object.keys(handlers)) ipcMain.removeHandler(`office:${method}`);
  });

  await window.loadFile(indexFile);
  if (smoke && smokeOutput) {
    await captureSmoke(window, smokeOutput, smokeRoot);
    app.exit(0);
  }
}

function start(): void {
  if (smoke) {
    try {
      resolveSmokePath(smokeRoot, process.env.AI_OFFICE_ROSTER ? rosterPath : undefined, 'file');
      smokeOutput = resolveSmokePath(smokeRoot, process.env.AI_OFFICE_SMOKE_OUTPUT, 'directory');
      const profile = resolveSmokePath(smokeRoot, process.env.AI_OFFICE_SMOKE_PROFILE, 'directory');
      app.setPath('userData', profile);
    } catch (error) {
      console.error(message(error));
      app.exit(1);
      return;
    }
  }

  // Two copies (for example one from the external drive and one from /Applications) would fight over the same files.
  if (!smoke && !app.requestSingleInstanceLock()) {
    app.exit(0);
    return;
  }
  app.on('before-quit', () => { quitting = true; });
  app.on('window-all-closed', () => app.quit());
  app.whenReady().then(createWindow).catch((error: unknown) => {
    console.error(message(error));
    app.exit(1);
  });
}

start();
