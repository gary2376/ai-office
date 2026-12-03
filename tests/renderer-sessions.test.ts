import { describe, expect, it } from 'vitest';
import layout from '../public/sprites/layout.json';
import { assignSeats as mainAssignSeats } from '../src/main/sessions';
import {
  assignSeats, deskName, filterSessions, lockerLabel, lockerView, meetingSpriteRect, meetingView, minutesAgo, resumeState,
  sessionBadges, sessionColor, sessionDoing, sessionGroups, stateLabel,
} from '../src/renderer/session-view';
import type { PathEntry, Session } from '../src/shared/types';
import { waitingPulse } from '../src/renderer/anim';

function session(index: number, state: Session['state'] = 'working', employeeId = 'claude'): Session {
  return { sessionId: String(index), employeeId, name: `工作 ${index}`, project: '辦公室', lastActivityMs: index, state };
}

describe('session 場景', () => {
  it('依 waiting 優先級與活動時間安排六張書桌，只有閒置 session 進會議室', () => {
    const sessions = [session(2), session(10, 'idle'), session(8), session(1), session(7),
      session(3, 'waiting'), session(9), session(4, 'idle'), session(6), session(5)];
    const result = assignSeats(sessions, layout.desks.length);
    expect(result.desks.map(({ sessionId }) => sessionId)).toEqual(['3', '9', '8', '7', '6', '5']);
    expect(result.meeting.claude?.shown.map(({ sessionId }) => sessionId)).toEqual(['10', '4']);
    expect(result).toEqual(mainAssignSeats(sessions, 6));
    expect(assignSeats([session(1, 'idle')], 6).desks).toEqual([]);
  });

  it('等待狀態獨立計數，並依原因顯示固定文字', () => {
    const question = { ...session(1, 'waiting'), waitingReason: 'question', doing: '不顯示這個問題' } as const;
    expect(sessionBadges([question, session(2), session(3, 'idle')], 6))
      .toEqual({ working: '1 / 6', waiting: '等你回覆 1' });
    expect(sessionBadges([session(2)], 6)).toEqual({ working: '1 / 6', waiting: '' });
    expect(stateLabel.waiting).toBe('等你回覆');
    expect(sessionDoing(question)).toBe('等你回覆');
    expect(sessionDoing({ ...question, waitingReason: 'permission' })).toBe('等你允許');
    expect(sessionDoing({ ...question, waitingReason: 'idle' })).toBe('等你下一步');
    expect(sessionDoing({ ...session(9), doing: '讀取檔案' })).toBe('讀取檔案');
  });

  it('等待提示每秒輕微明暗變化，減少動態時維持明亮', () => {
    expect(waitingPulse(0, false)).toBe(1);
    expect(waitingPulse(500, false)).toBeCloseTo(0.8);
    expect(waitingPulse(1000, false)).toBe(1);
    expect(waitingPulse(500, true)).toBe(1);
  });

  it('標籤上限含省略號共十字，保留完整字素', () => {
    expect(deskName('示範對話')).toBe('示範對話');
    expect(deskName('測'.repeat(10))).toBe('測'.repeat(10));
    expect(deskName('👩🏽‍💻'.repeat(11))).toBe('👩🏽‍💻'.repeat(9) + '…');
  });

  it('Claude 與 Codex 各依活動時間取八位，其他員工的閒置 session 不分配會議座位', () => {
    const sessions = [
      ...Array.from({ length: 10 }, (_, i) => session(i, 'idle')),
      ...Array.from({ length: 9 }, (_, i) => session(i, 'idle', 'codex')),
      ...Array.from({ length: 9 }, (_, i) => session(i, 'idle', '__proto__')),
      session(100, 'idle', 'assistant'),
    ];
    const { meeting } = assignSeats(sessions, 6);
    expect(meeting.claude?.shown.map(({ sessionId }) => sessionId)).toEqual(['9', '8', '7', '6', '5', '4', '3', '2']);
    expect(meeting.claude?.overflow).toBe(2);
    expect(meeting.codex?.shown.map(({ sessionId }) => sessionId)).toEqual(['8', '7', '6', '5', '4', '3', '2', '1']);
    expect(meeting.codex?.overflow).toBe(1);
    expect(Object.keys(meeting)).toEqual(['claude', 'codex']);
    expect(meetingView({}, 'codex')).toEqual({ shown: [], overflow: 0 });
    expect(meetingSpriteRect({ x: 480, y: 130 }, 20, 28)).toEqual({ x: 470, y: 102, w: 20, h: 28 });
    expect(['claude', 'codex', 'assistant'].map(sessionColor)).toEqual(['orange', 'teal', 'gray']);
  });
});

describe('鐵櫃面板', () => {
  it('標題與熱區由書桌 session 命名，路徑分成三組', () => {
    const rule: PathEntry = { path: '/home/user/project/AGENTS.md', label: '~/project/AGENTS.md',
      exists: true, kind: 'file', group: 'project-rules' };
    const memory: PathEntry = { ...rule, group: 'project-memory', label: '~/memory/index.md' };
    const personal: PathEntry = { ...rule, group: 'personal-rules', label: '~/private.md' };
    const view = lockerView(1, { entries: [personal, memory, rule], sessionName: '辦公室', employeeName: 'Claude' });
    expect(lockerLabel(1, '辦公室')).toBe('鐵櫃 01：辦公室');
    expect(view.title).toBe('鐵櫃 01：辦公室（Claude）');
    expect(view.groups).toEqual([
      { title: '專案規則', paths: [rule] },
      { title: '專案記憶', paths: [memory] },
      { title: '員工私人規則', paths: [personal] },
    ]);
    expect(lockerLabel(1, undefined, 'Claude')).toBe('鐵櫃 01：Claude的全域規則');
    expect(lockerView(1, { entries: [personal], employeeName: 'Claude' })).toEqual({
      title: '鐵櫃 01：Claude的全域規則',
      groups: [{ title: '員工私人規則', paths: [personal] }],
    });
    expect(lockerView(6, { entries: [], note: '這個座位目前沒有 session' })).toEqual({
      title: '鐵櫃 06（空）', groups: [], note: '這個座位目前沒有 session',
    });
  });
});

describe('session 面板', () => {
  it('用名稱、專案或最近動作即時搜尋，並以搜尋結果計算各狀態數量', () => {
    const named = { ...session(1, 'waiting'), name: 'Alpha 草稿' };
    const project = { ...session(2), project: 'alpha-tools' };
    const action = { ...session(3, 'done'), doing: '完成 Alpha 檢查' };
    const limit = { ...session(4, 'overloaded'), name: 'alpha' };
    const idle = { ...session(5, 'idle'), name: 'alpha' };
    const rows = [named, project, action, limit, idle, session(6, 'idle')];
    const counts = { all: 5, waiting: 1, working: 1, done: 1, idle: 1 };
    expect(filterSessions(rows, 'ALPHA', 'all')).toEqual({
      counts, sessions: [named, project, action, limit, idle],
    });
    expect(filterSessions(rows, 'alpha', 'waiting')).toEqual({ counts, sessions: [named] });
    expect(filterSessions(rows, 'alpha', 'working')).toEqual({ counts, sessions: [project] });
    expect(filterSessions(rows, 'alpha', 'done')).toEqual({ counts, sessions: [action] });
    expect(filterSessions(rows, 'alpha', 'idle')).toEqual({ counts, sessions: [idle] });
    expect(filterSessions(rows, '草稿', 'done')).toEqual({
      counts: { all: 1, waiting: 1, working: 0, done: 0, idle: 0 }, sessions: [],
    });
    expect(filterSessions(rows, 'ＡＬＰＨＡ', 'all')).toEqual({
      counts: { all: 0, waiting: 0, working: 0, done: 0, idle: 0 }, sessions: [],
    });
    expect(filterSessions(rows, '', 'all').sessions).toEqual(rows);
  });

  it('依場景分組，包含超過展示容量的工作與完成項目', () => {
    const work = session(10);
    const overloaded = session(9, 'overloaded', 'codex');
    const idle = session(8, 'idle');
    const completed = Array.from({ length: 9 }, (_, index) => session(index + 20, 'done'));
    expect(sessionGroups([idle, work, overloaded, ...completed])).toEqual([
      { id: 'desks', name: '辦公桌', members: [work, overloaded] },
      { id: 'lobby', name: '大廳（已完成）', members: completed },
      { id: 'meeting', area: 'claude', name: 'Claude 室', members: [idle] },
    ]);
    expect(sessionDoing(overloaded)).toBe('我要過勞了');
    expect(sessionDoing(completed[0])).toBe('完成了，等你下一步');
  });

  it('優先列出點選的待命分組，保留其他分組及溢出的 session', () => {
    const idle = Array.from({ length: 10 }, (_, index) => session(index, 'idle'));
    const codex = session(7, 'idle', 'codex');
    const other = session(100, 'idle', 'assistant');
    const groups = sessionGroups([other, ...idle, session(20), session(21, 'done'), codex], 'codex');
    expect(groups.map(({ name }) => name)).toEqual(['Codex 室', '辦公桌', '大廳（已完成）', 'Claude 室', '其他']);
    expect(groups[0].members).toEqual([codex]);
    expect(groups[3].members).toEqual([...idle].reverse());
    expect(groups[4].members).toEqual([other]);
    expect(sessionGroups(idle, 'codex')[0].members).toEqual([]);
  });

  it('以整分鐘呈現活動時間，時鐘快差最低為零', () => {
    expect(minutesAgo(100, 120_100)).toBe('2 分鐘前');
    expect(minutesAgo(100, 60_099)).toBe('0 分鐘前');
    expect(minutesAgo(101, 100)).toBe('0 分鐘前');
  });

  it('接續請求等待中不可重送，完成後可再送並顯示對應結果', () => {
    const idle = { pending: false, message: '' };
    const pending = resumeState(idle, { type: 'start' });
    expect(pending).toEqual({ pending: true, message: '正在開啟終端機…' });
    expect(resumeState(pending, { type: 'start' })).toBe(pending);
    expect(resumeState(idle, { type: 'finish', result: '已在終端機開啟' })).toBe(idle);
    expect(resumeState(pending, { type: 'finish', result: '已在終端機開啟' })).toEqual({ pending: false, message: '已在終端機開啟' });
    const fallback = '已在終端機開啟（已改用家目錄）';
    expect(resumeState(pending, { type: 'finish', result: fallback })).toEqual({ pending: false, message: fallback });
    expect(resumeState(pending, { type: 'finish', result: '已略過' })).toEqual({ pending: false, message: '已略過' });
    const failure = resumeState(pending, { type: 'error', message: '找不到最近列出的 Session' });
    expect(failure).toEqual({ pending: false, message: '找不到最近列出的 Session' });
    expect(resumeState(failure, { type: 'start' })).toEqual(pending);
  });
});
