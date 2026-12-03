// 辦公室 App 的共同型別。主程序、預載、畫面三處都用這份，改動要三處一起看。
import type { UsageSnapshot } from './usage';

export interface RosterFile {
  共用: { 書架: string; 白板: string };
  活動門檻秒數: number;
  員工: Array<SeatConfig>;
}

export interface SeatConfig {
  座位: number; // 1–6，名冊中的員工位置
  id: string | null; // null = 空位
  名稱?: string;
  私人規則?: string[]; // 路徑，可含 ~ 與 glob（*、**）
  偵測?: { 行程: string[]; 活動紀錄: string[] };
}

export type EmployeeState = 'working' | 'waiting' | 'idle' | 'offline' | 'empty';

export interface EmployeeStatus {
  座位: number;
  id: string | null;
  名稱: string;
  state: EmployeeState;
  doing?: string;
  doingSource: 'status-file' | 'transcript' | null;
  lastActivityMs: number | null; // 最近一次活動的 epoch ms
  detail: string; // 給人看的一句話，例如「行程存在，12 秒前有活動」
}

export interface PathEntry {
  path: string; // 展開後的絕對路徑
  label: string; // 顯示用
  exists: boolean;
  kind: 'file' | 'dir' | 'missing';
  group?: 'project-rules' | 'project-map' | 'project-memory' | 'personal-rules';
}

export interface LockerResult {
  entries: PathEntry[];
  sessionName?: string;
  employeeName?: string;
  note?: string;
}

export type WaitingReason = 'permission' | 'question' | 'idle';

export const TODO_CONFLICT = 'TODO_CONFLICT';

export interface TodoExpectation {
  boardId: string;
  text: string;
  done: boolean;
  occurrence: number; // 同文字、同完成狀態的前置筆數（0 起算）
}

export interface TodoItem extends TodoExpectation {
  line: number; // 在檔案中的行號（0 起算）
}

export interface TodoBoard {
  boardId: string;
  items: TodoItem[];
}

export type MeetingEmployee = 'claude' | 'codex';

export function isMeetingEmployee(id: string): id is MeetingEmployee {
  return id === 'claude' || id === 'codex';
}

export interface Session {
  employeeId: string;
  sessionId: string;
  name: string;
  project: string;
  state: 'working' | 'waiting' | 'idle' | 'done' | 'overloaded';
  waitingReason?: WaitingReason;
  lastActivityMs: number;
  doing?: string;
  /** The last thing the user told this session (Claude only), shortened and redacted. */
  lastPrompt?: string;
  /** Context size sent on the last turn (Claude only): input plus cached tokens. */
  contextTokens?: number;
  cwd?: string;
}

export interface OfficeSnapshot {
  workingCount: number; // 工作中的 session 數，可超過桌數
  sessionCount: number;
  workingSessionCount: number;
  waitingSessionCount: number;
  doneSessionCount: number;
  overloadedSessionCount: number;
  seatCount: number; // 右上角分母，固定 6
  statuses: EmployeeStatus[];
}

export interface ActivityEvent {
  時間: number; // epoch ms
  座位: number;
  員工: string;
  摘要: string;
}

/** One thing the user told a Claude session, found by the history search (redacted, 300 characters at most). */
export interface HistoryHit {
  employeeId: string;
  sessionId: string;
  name: string;
  project: string;
  at: number;
  text: string;
}

/** A session the user pinned in the meeting room panel; kept across restarts until unpinned. */
export interface PinnedSession {
  employeeId: string;
  sessionId: string;
  name: string;
  project: string;
  text: string;
  pinnedAt: number;
}

/** A to-do that was handed to an AI: shown next to the to-do so it is not handed out twice. */
export interface AssignmentNote {
  text: string;
  ai: string;
  target: string;
  at: number;
}

export interface Settings {
  通知: boolean;
  提示音: boolean;
  /** Open the app (hidden in the tray) when logging in to macOS; off unless chosen. */
  開機啟動?: boolean;
}

// 主程序提供給畫面的 API（preload 以 window.office 暴露）
export type ResumeResult = '已略過' | '已在終端機開啟' | '已在終端機開啟（已改用家目錄）';
export type ForkResult = '已略過' | '已在終端機開啟分支';

export interface ProjectOption {
  projectId: string;
  label: string;
}

export interface OfficeApi {
  listProjects(): Promise<ProjectOption[]>;
  /** Opens the system folder picker; resolves to null when the user cancels. */
  pickProject(): Promise<ProjectOption | null>;
  listAssignments(): Promise<AssignmentNote[]>;
  searchHistory(query: string): Promise<HistoryHit[]>;
  /** Empty name restores the original one. */
  renameSession(employeeId: string, sessionId: string, name: string): Promise<void>;
  listHidden(): Promise<PinnedSession[]>;
  hideSession(employeeId: string, sessionId: string): Promise<PinnedSession[]>;
  unhideSession(employeeId: string, sessionId: string): Promise<PinnedSession[]>;
  listPins(): Promise<PinnedSession[]>;
  pinSession(session: Omit<PinnedSession, 'pinnedAt'>): Promise<PinnedSession[]>;
  unpinSession(employeeId: string, sessionId: string): Promise<PinnedSession[]>;
  startConversation(kind: MeetingEmployee, projectId: string, text: string): Promise<ResumeResult>;
  resumeSessionWithTodo(employeeId: string, sessionId: string, text: string): Promise<ResumeResult>;
  getSnapshot(): Promise<OfficeSnapshot>;
  getSessions(): Promise<Omit<Session, 'cwd'>[]>;
  acknowledgeDone(employeeId: string, sessionId: string): Promise<boolean>;
  dismissWaiting(employeeId: string, sessionId: string): Promise<boolean>;
  resumeSession(employeeId: string, sessionId: string): Promise<ResumeResult>;
  forkSession(employeeId: string, sessionId: string): Promise<ForkResult>;
  getForkKinds(): Promise<string[]>;
  getUsage(): Promise<UsageSnapshot>;
  getActivity(seat?: number): Promise<ActivityEvent[]>;
  getSettings(): Promise<Settings>;
  setSettings(patch: Partial<Settings>): Promise<Settings>;
  listShelf(): Promise<PathEntry[]>; // 書架：共用資料夾底下的檔案
  listLocker(seat: number): Promise<LockerResult>; // 鐵櫃：對應書桌上的工作階段
  getTodos(): Promise<TodoBoard>;
  toggleTodo(line: number, expected: TodoExpectation): Promise<TodoBoard>;
  addTodo(text: string, boardId: string): Promise<TodoBoard>;
  openPath(absPath: string): Promise<void>; // 依檔案類型以預設程式開啟或在檔案管理員顯示
  onSnapshot(cb: (s: OfficeSnapshot) => void): () => void; // 主程序每 3 秒推送
}
