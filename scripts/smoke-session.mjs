import assert from 'node:assert/strict';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { PNG } from 'pngjs';
import layout from '../public/sprites/layout.json';
import { captureSmoke as captureExistingSmoke } from '../src/main/smoke-capture';
import { resolveSmokePath } from '../src/main/smoke-board';

export async function captureSmoke(window, output, smokeRoot) {
  await captureExistingSmoke(window, output, smokeRoot);

  const contents = window.webContents;
  const select = (selector) => `document.querySelector(${JSON.stringify(selector)})`;
  const click = (selector) => contents.executeJavaScript(`${select(selector)}.click()`);
  const waitFor = async (expression, message) => {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await contents.executeJavaScript(expression)) return;
      await delay(100);
    }
    assert.fail(message);
  };
  const capture = async (name) => {
    await contents.executeJavaScript(`
      Promise.race([
        new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))),
        new Promise(resolve => setTimeout(resolve, 500)),
      ])
    `);
    const image = await contents.capturePage(undefined, { stayHidden: true });
    assert.equal(image.isEmpty(), false, `截圖沒有畫面：${name}`);
    const directory = resolveSmokePath(smokeRoot, output, 'directory');
    const png = image.toPNG();
    await writeFile(join(directory, `smoke-${name}.png`), png, { flag: 'wx' });
    return png;
  };

  await click('#panel-close');
  const meeting = (employee) => `button[data-meeting][data-employee-id="${employee}"]`;
  async function checkLastPrompt() {
    await click(meeting('claude'));
    await waitFor(`Array.from(document.querySelectorAll('#panel-content .session-last')).some(
      row => row.textContent.startsWith('最近交代：接著把') && !row.textContent.includes('abc123')
        && !row.textContent.includes('工具輸出'))`, 'session 列應顯示遮蔽後的最近一句使用者指令');
    await waitFor(`Array.from(document.querySelectorAll('#panel-content .session-context.warn')).some(
      row => row.textContent === '上下文約 355k・建議開新對話')`, 'session 列應顯示上下文大小與換新對話建議');
    await click('#panel-close');
  }
  async function checkHistory() {
    await click('#open-history');
    await waitFor(`Boolean(${select('#panel[data-loaded="true"] .history-list')})`, '歷史面板未載入');
    const search = (value) => contents.executeJavaScript(`(() => {
      const input = ${select('#history-search')};
      input.value = ${JSON.stringify(value)};
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await search('登入頁');
    await waitFor(`(() => {
      const rows = document.querySelectorAll('#panel-content .history-row');
      return rows.length === 1 && rows[0].textContent.includes('先幫我整理登入頁的版面')
        && Boolean(rows[0].querySelector('[data-history-resume="claude-idle-1"]'));
    })()`, '歷史搜尋應只找到符合的指令並提供接續按鈕');
    await search('token');
    await waitFor(`(() => {
      const rows = document.querySelectorAll('#panel-content .history-row');
      return rows.length === 1 && !rows[0].textContent.includes('abc123') && rows[0].textContent.includes('token***');
    })()`, '歷史搜尋結果應遮蔽秘密');
    await search('不存在的指令字串');
    await waitFor(`/沒有符合的指令/.test(document.querySelector('#panel-content .history-results').textContent)`, '無結果應顯示說明');
    await click('#panel-close');
  }
  async function checkT29() {
    await checkLastPrompt();
    await checkHistory();
    await click('#open-usage');
    await waitFor(`Boolean(${select('#panel[data-loaded="true"] .usage-table')})`, '用量面板未載入');
    const total = (provider) =>
      `${select(`[data-usage-provider="${provider}"] [data-usage-window="fiveHours"] [data-usage-field="total"]`)}?.textContent`;
    assert.equal(await contents.executeJavaScript(total('claude')), '1,302', 'Claude 用量應去重並合計快取');
    assert.equal(await contents.executeJavaScript(total('codex')), '1,500', 'Codex 用量應顯示回報總數');
    const limitText = (id) => contents.executeJavaScript(`${select(`[data-usage-limit="${id}"] p`)}?.textContent`);
    assert.match(await limitText('claude-weekly'), /每週.*已用 62%.*剩餘 38%/, 'Claude 每週額度應顯示已用與剩餘');
    assert.match(await limitText('claude-fiveHour'), /5 小時.*已用 34%.*剩餘 66%/, 'Claude 5 小時額度');
    assert.match(await limitText('codex-weekly'), /每週.*已用 80%.*剩餘 20%/, 'Codex 每週額度應由 rollout 讀出');
    assert.match(await limitText('codex-fiveHour'), /5 小時.*已用 14%.*剩餘 86%/, 'Codex 5 小時額度');
    assert.equal(await contents.executeJavaScript(`${select('#usage-partial:not([hidden])')}?.textContent`),
      '部分資料', '超過單檔大小限制時應警示');
    await click('#panel-close');

    await click(meeting('claude'));
    const search = select('#session-search');
    const setSearch = (value) => contents.executeJavaScript(`(() => {
      const input = ${search};
      input.value = ${JSON.stringify(value)};
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    const rowCount = "document.querySelectorAll('#panel-content .session-row').length";
    const unfilteredCount = await contents.executeJavaScript(rowCount);
    assert.ok(unfilteredCount > 1);
    await setSearch('等候專案確認');
    assert.equal(await contents.executeJavaScript(rowCount), 1, '搜尋應只保留符合名稱的列');
    await click('button[data-session-filter="waiting"]');
    assert.equal(await contents.executeJavaScript(rowCount), 0, '已移到會議室的 session 不應符合等候篩選');
    assert.match(await contents.executeJavaScript(`${select('#panel-content')}.textContent`), /沒有符合的 session/);
    await click('#panel-close');

    await click(meeting('claude'));
    assert.equal(await contents.executeJavaScript(`${search}.value`), '', '重開面板應清除搜尋');
    assert.equal(await contents.executeJavaScript(rowCount), unfilteredCount, '重開面板應重設狀態篩選');
    const fork = 'button[data-fork-session="claude-waiting"]';
    await waitFor(`Boolean(${select(fork)})`, 'Claude session 缺少分支按鈕');
    await click(fork);
    await waitFor(`${select('#panel-message')}?.textContent === '已略過'`, '分支 smoke 應略過終端機');
    await click('#panel-close');
  }
  await checkT29();

  const scene = await contents.executeJavaScript(`(() => {
    const canvas = document.querySelector('#room');
    const bounds = element => [element.offsetLeft, element.offsetTop, element.offsetWidth, element.offsetHeight];
    return {
      canvas: [canvas.width, canvas.height],
      rooms: Array.from(document.querySelectorAll('button[data-meeting]'), room => [
        room.dataset.employeeId, ...bounds(room),
      ]),
      overflowGroups: Array.from(document.querySelectorAll('.meeting-overflow'), badge => badge.dataset.employeeId),
      peopleGroups: [...new Set(Array.from(document.querySelectorAll('.meeting-person'), person => person.dataset.employeeId))],
    };
  })()`);
  assert.deepEqual(scene, {
    canvas: [624, 290],
    rooms: layout.meetingRooms.map(({ employee, x, y, w, h }) => [employee, x, y, w, h]),
    overflowGroups: ['claude', 'codex'],
    peopleGroups: ['claude', 'codex'],
  }, '場景應只有 Claude 與 Codex 會議室、人物與超額標記');
  const [[claude, claudeX, claudeY, claudeW, claudeH], [codex, codexX, codexY, codexW]] = scene.rooms;
  assert.deepEqual([claude, codex], ['claude', 'codex']);
  assert.equal(claudeX, codexX);
  assert.equal(claudeW, codexW);
  assert.ok(claudeY + claudeH <= codexY, 'Claude 室須完整位於 Codex 室上方');

  const roomState = async (employee) => contents.executeJavaScript(`(() => {
    const room = ${select(meeting(employee))};
    const overflow = ${select(`.meeting-overflow[data-employee-id="${employee}"]:not([hidden])`)};
    return {
      label: room.getAttribute('aria-label'),
      tooltip: document.getElementById(room.getAttribute('aria-describedby'))?.textContent,
      occupants: Array.from(document.querySelectorAll(
        '[data-meeting-occupant][data-employee-id="${employee}"]:not([hidden])',
      ), person => [person.offsetLeft, person.offsetTop, person.offsetWidth, person.offsetHeight,
        person.dataset.meetingOccupant,
        getComputedStyle(person).backgroundImage.endsWith('/meeting-' + person.dataset.meetingOccupant + '.png")')]),
      overflow: overflow?.textContent ?? '',
    };
  })()`);
  const checkRoom = async (employee, label, hair, total) => {
    const { seats } = layout.meetingRooms.find((room) => room.employee === employee);
    assert.equal(seats.length, 8);
    const { frameWidth, frameHeight } = layout.meetingSprites[hair];
    assert.deepEqual(await roomState(employee), {
      label,
      tooltip: `${label}：${total} 位待命`,
      occupants: seats.slice(0, total).map(({ x, y }) => [
        x - frameWidth / 2, y - frameHeight, frameWidth, frameHeight, hair, true,
      ]),
      overflow: total > seats.length ? `+${total - seats.length}` : '',
    }, `${label}應依版面座標、員工素材及獨立容量顯示`);
  };
  const labels = await contents.executeJavaScript(`
    Array.from(document.querySelectorAll('[data-desk-label]:not([hidden])'),
      label => ({ seat: label.dataset.deskLabel, text: label.textContent, title: label.title }))
  `);
  assert.deepEqual(labels, [
    { seat: '1', text: '瞎聊', title: '瞎聊' },
    { seat: '2', text: '整理辦公室的科技風…', title: '整理辦公室的科技風素材和規格' },
  ], '前一步已把等待中的 session 移到會議室，其餘工作中的 session 依時間排列');
  await checkRoom('claude', 'Claude 室', 'orange', 8);
  await checkRoom('codex', 'Codex 室', 'teal', 2);

  // Leave the waiting-flow fixtures intact and publish dedicated room capacity fixtures.
  assert.ok(smokeRoot, '缺少專用暫存目錄');
  const statusRoot = resolveSmokePath(smokeRoot, join(smokeRoot, 'shared', '辦公室', '狀態'), 'directory');
  const statusDir = resolveSmokePath(smokeRoot, join(statusRoot, 'claude'), 'directory');
  const writeRoomFixtures = async (employee, count, directory) => {
    const ids = Array.from({ length: count }, (_, index) => `${employee}-room-smoke-${index + 1}`);
    const now = Date.now();
    await Promise.all(ids.map((id, index) => writeFile(join(directory, `${id}.json`), JSON.stringify({
      session: id, 狀態: 'idle', 正在做什麼: '等候下一步',
      更新時間: new Date(now - (index + 1) * 1000).toISOString(), 名稱: id, 專案: 'Smoke',
    }), { flag: 'wx' })));
    return ids;
  };
  const claudeFixtureIds = await writeRoomFixtures('claude', 2, statusDir);
  await waitFor(`${select('.meeting-overflow[data-employee-id="claude"]:not([hidden])')}?.textContent === '+2'`,
    '加入兩筆 Claude 待命資料後未顯示 +2');
  await checkRoom('claude', 'Claude 室', 'orange', 10);
  await checkRoom('codex', 'Codex 室', 'teal', 2);

  const stagedCodex = join(smokeRoot, 'codex-room-sessions');
  await mkdir(stagedCodex);
  const codexFixtureIds = await writeRoomFixtures('codex', 7, stagedCodex);
  await rename(stagedCodex, join(statusRoot, 'codex'));
  await waitFor(`${select('.meeting-overflow[data-employee-id="codex"]:not([hidden])')}?.textContent === '+1'`,
    '加入七筆 Codex 待命資料後未顯示 +1');
  await checkRoom('claude', 'Claude 室', 'orange', 10);
  await checkRoom('codex', 'Codex 室', 'teal', 9);
  await capture('session-scene');

  const groups = () => contents.executeJavaScript(`
    Array.from(document.querySelectorAll('.session-list [data-session-group]'), group => [
      group.dataset.sessionGroup, group.dataset.employeeId ?? null, group.querySelector('h2')?.textContent,
    ])
  `);
  await click(meeting('claude'));
  await waitFor(`Boolean(${select('.session-list [data-session-group]')})`, '會議室面板未載入');
  assert.equal(await contents.executeJavaScript(`${select('#panel-title')}.textContent`), '全部 session');
  assert.deepEqual(await groups(), [
    ['meeting', 'claude', 'Claude 室'], ['desks', null, '辦公桌'],
    ['meeting', 'codex', 'Codex 室'], ['meeting', 'other', '其他'],
  ]);
  const resumeIds = await contents.executeJavaScript(`
    Array.from(document.querySelectorAll('.session-row button[data-resume-session]'),
      button => [button.dataset.resumeSession, button.textContent])
  `);
  const expectedIds = ['claude-primary', 'claude-secondary', 'claude-waiting',
    ...Array.from({ length: 7 }, (_, index) => `claude-idle-${index + 1}`), 'codex-smoke', 'codex-overflow',
    ...claudeFixtureIds, ...codexFixtureIds, 'assistant-idle-smoke'];
  assert.deepEqual(resumeIds.sort(), expectedIds.map((id) => [id, '在終端機接續']).sort());
  await capture('meeting');

  const primaryStatus = `${select('[data-resume-session="claude-primary"] + [role="status"]')}?.textContent`;
  await click('[data-resume-session="claude-primary"]');
  await waitFor(`${primaryStatus} === '已略過'`, '在終端機接續未顯示「已略過」');
  await waitFor(`${primaryStatus} === ''`, '接續結果未在面板開啟時自動清除');
  await click('[data-resume-session="claude-primary"]');
  await waitFor(`${primaryStatus} === '已略過'`, '再次接續未顯示「已略過」');
  await contents.executeJavaScript(`${select('#panel-content')}.scrollTop = ${select('#panel-content')}.scrollHeight`);
  await click('#panel-close');
  await click(meeting('codex'));
  await waitFor(`Boolean(${select('.session-list [data-session-group]')})`, '會議室面板未載入');
  assert.deepEqual(await groups(), [
    ['meeting', 'codex', 'Codex 室'], ['desks', null, '辦公桌'],
    ['meeting', 'claude', 'Claude 室'], ['meeting', 'other', '其他'],
  ]);
  await waitFor(`(() => {
    const area = ${select('#panel-content')}.getBoundingClientRect();
    const heading = ${select('[data-session-group="meeting"][data-employee-id="codex"] h2')}.getBoundingClientRect();
    return heading.top >= area.top - 1 && heading.bottom <= area.bottom;
  })()`, '開啟 Codex 室後未捲到其 session 分組');
  assert.equal(await contents.executeJavaScript(primaryStatus), '', '關閉面板後應清除接續結果');
  await capture('meeting-codex');
  const aliasResume = '[data-session-group="meeting"][data-employee-id="other"] .session-row:has([data-state="idle"]) [data-resume-session="assistant-idle-smoke"]';
  await click(aliasResume);
  await waitFor(`${select(aliasResume + ' + [role="status"]')}?.textContent === '已略過'`,
    '其他分組的助理待命 session 未通過接續驗證');
  await click('#panel-close');

  // Publish an independent completion after the room assertions have passed.
  const id = 'claude-lobby-smoke';
  await writeFile(join(statusDir, `${id}.json`), JSON.stringify({
    session: id, 狀態: 'done', 正在做什麼: '完成了，等你下一步',
    更新時間: new Date().toISOString(), 名稱: '大廳測試任務', 專案: 'Smoke',
  }), { flag: 'wx' });

  const person = `button[data-lobby-session="${id}"]`;
  const name = '大廳測試任務：完成了，點擊接續';
  await waitFor(`Boolean(${select(person)})`, '已完成的 session 未顯示在大廳');
  assert.deepEqual(await contents.executeJavaScript(`(() => {
    const button = ${select(person)};
    return [button.title, button.getAttribute('aria-label'), button.tabIndex];
  })()`), [name, name, 0]);

  await click(meeting('claude'));
  const markDone = `[data-session-group="lobby"] [data-acknowledge-done="${id}"]`;
  await waitFor(`${select(markDone)}?.textContent === '標記為已處理'`, '全部 session 未提供完成項目的標記按鈕');
  await click('#panel-close');

  const bounds = await contents.executeJavaScript(`(() => {
    const { x, y, width, height } = ${select(person)}.getBoundingClientRect();
    return { x, y, width, height, viewport: innerWidth };
  })()`);
  const image = PNG.sync.read(await capture('lobby'));
  const scale = image.width / bounds.viewport;
  const margin = bounds.width / 3;
  const hasColor = (top, bottom, matches) => {
    for (let y = Math.max(0, Math.floor(top * scale)); y < Math.min(image.height, Math.ceil(bottom * scale)); y++) {
      for (let x = Math.max(0, Math.floor((bounds.x - margin) * scale));
        x < Math.min(image.width, Math.ceil((bounds.x + bounds.width + margin) * scale)); x++) {
        const pixel = (y * image.width + x) * 4;
        if (matches(image.data[pixel], image.data[pixel + 1], image.data[pixel + 2])) return true;
      }
    }
    return false;
  };
  assert.ok(hasColor(bounds.y - margin, bounds.y + margin, (r, g, b) => g > 180 && r < 150 && b < 180),
    '大廳截圖未畫出角色上方的綠色勾勾');
  assert.ok(hasColor(bounds.y + margin / 2, bounds.y + bounds.height, (r, g, b) => r > 190 && g > 65 && g < 165 && b < 100),
    '大廳截圖未畫出 Claude 角色的橘色人物素材');

  await click(person);
  await waitFor(`${select('#lobby-status')}?.textContent.includes('已略過')`, '大廳接續未顯示「已略過」');
  await waitFor(`!${select(person)}`, '標記完成後大廳角色仍然存在');
  await click(meeting('claude'));
  const resumed = `[data-session-group="meeting"][data-employee-id="claude"] .session-row:has([data-resume-session="${id}"]) [data-state="idle"]`;
  await waitFor(`Boolean(${select(resumed)})`, '已處理的 session 未進入會議室待命分組');

  // Use a new board item and a separate cwd fixture after the existing flows.
  await click('#panel-close');
  const assignmentCwd = process.env.AI_OFFICE_SMOKE_ASSIGNMENT_PROJECT;
  assert.ok(assignmentCwd, '缺少交辦專案測試資料夾');
  const assignmentId = 'claude-assignment-smoke';
  const todoText = '獨立交辦測試';
  await writeFile(join(statusDir, `${assignmentId}.json`), JSON.stringify({
    session: assignmentId, 狀態: 'idle', 正在做什麼: '等候交辦', 更新時間: new Date().toISOString(),
    名稱: '交辦測試工作階段', 專案: 'assignment-smoke', cwd: assignmentCwd,
  }), { flag: 'wx' });
  await waitFor(`window.office.getSessions().then(sessions => sessions.some(
    session => session.sessionId === ${JSON.stringify(assignmentId)}))`, '交辦測試 session 未發布');
  await contents.executeJavaScript(`(() => {
    const form = document.querySelector('#board form');
    form.querySelector('input').value = ${JSON.stringify(todoText)};
    form.requestSubmit();
  })()`);
  const assign = `#todo-list .todo-assign[aria-label="交辦：${todoText}"]`;
  await waitFor(`Boolean(${select(assign)})`, '未完成待辦缺少交辦按鈕');
  await click(assign);
  const project = '#assignment-project';
  const assignmentSessions = await contents.executeJavaScript('window.office.getSessions()');
  assert.ok(assignmentSessions.some((session) => session.sessionId === assignmentId && !('cwd' in session)));
  await waitFor(`Array.from(document.querySelectorAll('${project} option')).some(
    option => option.textContent === 'assignment-smoke' && /^[a-f0-9-]{36}$/.test(option.value))`,
    '交辦面板未顯示不透明 ID 的測試專案');
  await waitFor(`/每週剩 38%/.test(${select('[data-assignment-kind="claude"] small')}?.textContent ?? '') &&
    !${select('[data-assignment-kind="claude"] small.low')}`, '交辦面板應顯示 Claude 每週剩餘額度');
  await waitFor(`/每週剩 20%.*額度偏低/.test(${select('[data-assignment-kind="codex"] small.low')}?.textContent ?? '')`,
    '交辦面板應標示額度偏低的 Codex');
  await click('[data-assignment-kind="claude"]');
  await contents.executeJavaScript(`(() => {
    const select = document.querySelector('${project}');
    select.value = Array.from(select.options).find(option => option.textContent === 'assignment-smoke').value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await click('#assignment-start');
  const assignmentStatus = `${select('#panel-message')}?.textContent`;
  await waitFor(`${assignmentStatus} === '已略過'`, '開新對話未在 smoke 模式略過');
  await waitFor(`${assignmentStatus} === ''`, '交辦結果未自動清除');
  const assignResume = `[data-assignment-resume="${assignmentId}"]`;
  await waitFor(`Boolean(${select(assignResume)})`, '交辦面板未列出測試 session');
  await click(assignResume);
  await waitFor(`${assignmentStatus} === '已略過'`, '接續並複製未在 smoke 模式略過');
  await click('#panel-close');
  assert.equal(await contents.executeJavaScript(`${select(assign)}.closest('li').querySelector('input').checked`), false);
}
