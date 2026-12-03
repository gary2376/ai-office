import { expect, it, vi } from 'vitest';
import { TODO_CONFLICT, type Session, type TodoBoard } from '../src/shared/types';

class TestElement {
  private attributes = new Map<string, string>();
  private parent?: TestElement;
  private listeners = new Map<string, (event: Event) => void>();
  style = {};
  dataset = {};
  classList = { add: vi.fn(), remove: vi.fn() };
  className = '';
  tagName = '';
  children: TestElement[] = [];
  hidden = true;
  textContent = '';
  value = '';
  setAttribute = vi.fn((name: string, value: string) => this.attributes.set(name, value));
  getAttribute(name: string) { return this.attributes.get(name); }
  get options() { return this.children; }
  get firstChild() { return this.children[0]; }
  removeAttribute = vi.fn();
  focus = vi.fn();

  addEventListener(name: string, callback: (event: Event) => void) {
    this.listeners.set(name, callback);
  }

  fire(name: string) { this.listeners.get(name)?.(new Event(name)); }
  append(...children: (TestElement | string)[]) {
    for (const child of children) {
      if (typeof child !== 'string') {
        child.parent = this;
        this.children.push(child);
      }
    }
  }
  replaceChildren(...children: TestElement[]) {
    this.children = [];
    this.append(...children);
  }
  insertBefore(child: TestElement, reference: TestElement | null) {
    child.remove();
    child.parent = this;
    this.children.splice(reference ? this.children.indexOf(reference) : this.children.length, 0, child);
  }
  remove() {
    const parent = this.parent;
    if (!parent) return;
    const index = parent.children.indexOf(this);
    if (index !== -1) parent.children.splice(index, 1);
    this.parent = undefined;
  }
  querySelector(selector: string): TestElement | undefined {
    return this.children.find((child) => selector.startsWith('.') ? child.className === selector.slice(1) : child.tagName === selector)
      ?? this.children.map((child) => child.querySelector(selector)).find(Boolean);
  }
  getContext() { return { drawImage: vi.fn(), fillRect: vi.fn() }; }
}

it('白板讀取未完成或失敗時場景仍顯示，新增衝突會重載、提示並保留輸入', async () => {
  const elements = new Map<string, TestElement>();
  const getElementById = (id: string) => {
    if (!elements.has(id)) elements.set(id, new TestElement());
    return elements.get(id)!;
  };
  let failRead!: (reason: Error) => void;
  const firstRead = new Promise<TodoBoard>((_resolve, reject) => { failRead = reject; });
  const getTodos = vi.fn()
    .mockReturnValueOnce(firstRead)
    .mockResolvedValueOnce({ boardId: 'board-a', items: [] })
    .mockResolvedValueOnce({ boardId: 'board-b', items: [] });
  const addTodo = vi.fn()
    .mockRejectedValueOnce(new Error(TODO_CONFLICT))
    .mockResolvedValueOnce({ boardId: 'board-b', items: [] });
  const nextPoll = vi.fn();
  const snapshot = { statuses: [], seatCount: 6, workingCount: 0, sessionCount: 0, workingSessionCount: 0 };
  let finishSnapshot!: (value: typeof snapshot) => void;
  const firstSnapshot = new Promise<typeof snapshot>((resolve) => { finishSnapshot = resolve; });
  const getSnapshot = vi.fn().mockReturnValueOnce(firstSnapshot).mockResolvedValue(snapshot);
  const getSessions = vi.fn().mockResolvedValue([]);
  vi.stubGlobal('document', { getElementById, createElement: (tag: string) => Object.assign(new TestElement(), { tagName: tag }), addEventListener: vi.fn() });
  vi.stubGlobal('window', {
    innerWidth: 960, innerHeight: 540,
    matchMedia: () => ({ matches: true }),
    addEventListener: vi.fn(),
    setTimeout: nextPoll,
    office: {
      getForkKinds: vi.fn().mockResolvedValue([]),
      getSnapshot,
      getSessions,
      getTodos,
      addTodo,
    },
  });
  vi.stubGlobal('Image', class { async decode() {} });
  vi.stubGlobal('requestAnimationFrame', vi.fn());
  try {
    await import('../src/renderer/main');
    expect(getSnapshot).toHaveBeenCalledOnce();
    expect(getSessions).not.toHaveBeenCalled();
    finishSnapshot(snapshot);
    await vi.waitFor(() => expect(getElementById('scene').hidden).toBe(false));
    expect(getTodos).toHaveBeenCalledOnce();
    expect(getSessions).toHaveBeenCalledOnce();

    const [, , message, form] = getElementById('board').children;
    failRead(new Error('白板路徑必須是一般檔案'));
    await vi.waitFor(() => expect(message.textContent).toContain('讀取待辦失敗'));
    expect(message.textContent).toContain('白板路徑必須是一般檔案');
    expect(getElementById('scene').hidden).toBe(false);

    expect(nextPoll.mock.calls[0][1]).toBe(3000);
    await nextPoll.mock.calls[0][0]();
    await vi.waitFor(() => expect(message.hidden).toBe(true));
    expect(getSessions).toHaveBeenCalledTimes(2);
    const [input] = form.children;
    input.value = '新任務';
    form.fire('submit');
    await vi.waitFor(() => expect(message.textContent).toContain('已重新載入'));
    expect(getTodos).toHaveBeenCalledTimes(3);
    expect(addTodo).toHaveBeenNthCalledWith(1, '新任務', 'board-a');
    expect(input.value).toBe('新任務');

    form.fire('submit');
    await vi.waitFor(() => expect(input.value).toBe(''));
    expect(addTodo).toHaveBeenNthCalledWith(2, '新任務', 'board-b');
  } finally {
    vi.unstubAllGlobals();
  }
});

it('鐵櫃熱區隨 session 換位，關閉舊面板並忽略尚未回來的舊清單', async () => {
  vi.resetModules();
  const elements = new Map<string, TestElement>();
  const getElementById = (id: string) => {
    if (!elements.has(id)) elements.set(id, new TestElement());
    return elements.get(id)!;
  };
  const first: Session = { sessionId: 'a', employeeId: 'claude', name: '原專案',
    project: '原專案', lastActivityMs: 1, state: 'working' };
  const waiting: Session = { sessionId: 'b', employeeId: 'codex', name: '新專案',
    project: '新專案', lastActivityMs: 2, state: 'waiting', waitingReason: 'question' };
  const getSessions = vi.fn().mockResolvedValueOnce([first]).mockResolvedValue([waiting]);
  let resolveOld!: (value: { entries: []; sessionName: string }) => void;
  const listLocker = vi.fn().mockReturnValueOnce(new Promise((resolve) => { resolveOld = resolve; }))
    .mockResolvedValue({
      entries: [{ path: '/project/AGENTS.md', exists: true, label: 'AGENTS.md', kind: 'file', group: 'project-rules' }],
      sessionName: waiting.name, employeeName: 'Codex',
    });
  const openPath = vi.fn().mockRejectedValue(new Error('測試開啟失敗'));
  const nextPoll = vi.fn();
  vi.stubGlobal('document', { getElementById, createElement: (tag: string) => Object.assign(new TestElement(), { tagName: tag }), addEventListener: vi.fn() });
  vi.stubGlobal('window', {
    innerWidth: 960, innerHeight: 540,
    matchMedia: () => ({ matches: true }),
    addEventListener: vi.fn(),
    setTimeout: nextPoll,
    office: {
      getForkKinds: vi.fn().mockResolvedValue([]),
      getSnapshot: vi.fn().mockResolvedValue({ statuses: [] }),
      getSessions,
      getTodos: vi.fn().mockResolvedValue({ boardId: 'board', items: [] }),
      listLocker,
      openPath,
    },
  });
  vi.stubGlobal('Image', class { async decode() {} });
  vi.stubGlobal('requestAnimationFrame', vi.fn());
  try {
    await import('../src/renderer/main');
    await vi.waitFor(() => expect(nextPoll).toHaveBeenCalledOnce());
    const locker = getElementById('hotspots').children[1];
    expect(locker.setAttribute).toHaveBeenCalledWith('aria-label', '鐵櫃 01：原專案');
    locker.fire('click');
    expect(listLocker.mock.calls).toEqual([[1]]);
    expect(getElementById('panel').hidden).toBe(false);

    await nextPoll.mock.calls[0][0]();
    await vi.waitFor(() => expect(getElementById('panel').hidden).toBe(true));
    expect(locker.focus).toHaveBeenCalledOnce();
    expect(locker.setAttribute).toHaveBeenCalledWith('aria-label', '鐵櫃 01：新專案');
    expect(getElementById('waiting-badge').textContent).toBe('等你回覆 1');
    resolveOld({ entries: [], sessionName: '延遲的舊回覆' });
    await Promise.resolve();
    expect(getElementById('panel-title').textContent).toBe('鐵櫃 01：原專案');
    locker.fire('click');
    await vi.waitFor(() => expect(getElementById('panel-title').textContent).toBe('鐵櫃 01：新專案（Codex）'));
    const content = getElementById('panel-content');
    const message = getElementById('panel-message');
    content.children[1].children[0].children[0].fire('click');
    await vi.waitFor(() => expect(message.textContent).toContain('測試開啟失敗'));
    getElementById('panel-close').fire('click');
    expect(message.textContent).toBe('');
    expect(content.children).toEqual([]);
  } finally {
    vi.unstubAllGlobals();
  }
});

it('只為未完成待辦提供交辦，並以原文字交給所選專案或 session', async () => {
  vi.resetModules();
  const elements = new Map<string, TestElement>();
  const getElementById = (id: string) => {
    if (!elements.has(id)) elements.set(id, new TestElement());
    return elements.get(id)!;
  };
  const text = '0123456789🍎1234567890 <待辦>';
  const active = { boardId: 'board', text, line: 1, occurrence: 0, done: false };
  const completed = { ...active, text: '已完成', line: 2, done: true };
  const getTodos = vi.fn().mockResolvedValue({ boardId: 'board', items: [active, completed] });
  const startConversation = vi.fn().mockResolvedValue('已略過');
  const resumeSessionWithTodo = vi.fn().mockResolvedValue('已在終端機開啟');
  const toggleTodo = vi.fn().mockResolvedValue({ boardId: 'board', items: [{ ...active, done: true }, completed] });
  vi.stubGlobal('document', {
    getElementById, createElement: (tag: string) => Object.assign(new TestElement(), { tagName: tag }),
    addEventListener: vi.fn(),
  });
  vi.stubGlobal('window', {
    innerWidth: 960, innerHeight: 540,
    matchMedia: () => ({ matches: true }),
    addEventListener: vi.fn(),
    setTimeout: vi.fn(),
    office: {
      getForkKinds: vi.fn().mockResolvedValue([]),
      getSnapshot: vi.fn().mockResolvedValue({ statuses: [] }),
      getSessions: vi.fn().mockResolvedValue([{
        employeeId: 'codex', sessionId: 'session-1', project: '假專案',
        state: 'waiting', lastActivityMs: 0, name: '現有對話',
      }]),
      getTodos, toggleTodo, startConversation, resumeSessionWithTodo,
      pickProject: vi.fn().mockResolvedValueOnce({ projectId: 'picked-1', label: '我挑的專案' }).mockResolvedValueOnce(null),
      listProjects: vi.fn().mockResolvedValue([
        { projectId: 'project-1', label: '假專案' }, { projectId: 'home', label: '家目錄' },
      ]),
    },
  });
  vi.stubGlobal('Image', class { async decode() {} });
  vi.stubGlobal('requestAnimationFrame', vi.fn());
  try {
    await import('../src/renderer/main');
    const [, list] = getElementById('board').children;
    await vi.waitFor(() => expect(list.children).toHaveLength(2));
    const [open, done] = list.children;
    const action = open.querySelector('.todo-assign')!;
    expect(action.getAttribute('aria-label')).toBe('交辦：0123456789🍎123456789');
    expect(done.querySelector('.todo-assign')).toBeUndefined();
    action.fire('click');
    const [todo, newConversation, resume] = getElementById('panel-content').children;
    expect(todo.textContent).toBe(text);
    const [, choices, , project, pick, start] = newConversation.children;
    start.fire('click');
    expect(startConversation).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(project.children.map((option) => option.textContent)).toEqual([
      '請選擇專案資料夾', '假專案', '家目錄',
    ]));
    pick.fire('click');
    await vi.waitFor(() => expect(project.value).toBe('picked-1'));
    expect(project.children.map((option) => option.textContent)).toContain('我挑的專案');
    pick.fire('click'); // cancelled dialog changes nothing
    await vi.waitFor(() => expect(pick.getAttribute('aria-disabled')).toBe('false'));
    expect(project.value).toBe('picked-1');
    choices.children[1].fire('click');
    project.value = 'project-1';
    project.fire('change');
    start.fire('click');
    await vi.waitFor(() => expect(getElementById('panel-message').textContent).toBe('已略過'));
    expect(startConversation.mock.calls).toEqual([['codex', 'project-1', text]]);
    startConversation.mockRejectedValueOnce(
      new Error("Error invoking remote method 'office:startConversation': Error: 找不到 AI 執行檔"),
    );
    start.fire('click');
    await vi.waitFor(() => expect(getElementById('panel-message').textContent).toBe('找不到 AI 執行檔'));

    const [, sessionList] = resume.children;
    const [group] = sessionList.children;
    expect(group.children[0].textContent).toBe('假專案');
    const [row] = group.children[1].children;
    expect(row.children[0].textContent).toBe('現有對話');
    row.children[2].fire('click');
    await vi.waitFor(() => expect(getElementById('panel-message').textContent).toBe('已複製，終端機開好後貼上'));
    expect(resumeSessionWithTodo.mock.calls).toEqual([['codex', 'session-1', text]]);
    expect(toggleTodo).not.toHaveBeenCalled();

    getElementById('panel-close').fire('click');
    expect(action.focus).toHaveBeenCalledOnce();
    Object.assign(open.querySelector('input')!, { checked: true }).fire('change');
    await vi.waitFor(() => expect(open.querySelector('.todo-assign')).toBeUndefined());
  } finally {
    vi.unstubAllGlobals();
  }
});
