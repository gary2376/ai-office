import type { BrowserWindow } from 'electron';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { resolveSmokePath } from './smoke-board';

export async function captureSmoke(
  window: BrowserWindow, output: string, smokeRoot: string | undefined,
): Promise<void> {
  const contents = window.webContents;
  const waitFor = async (selector: string) => {
    const expression = `Boolean(document.querySelector(${JSON.stringify(selector)}))`;
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await contents.executeJavaScript(expression)) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(`等候畫面逾時：${selector}`);
  };
  const click = (selector: string) =>
    contents.executeJavaScript(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const capture = async (name: string) => {
    await contents.executeJavaScript(`
      Promise.race([
        Promise.allSettled(document.getAnimations().map(animation => animation.finished))
          .then(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))),
        new Promise(resolve => setTimeout(resolve, 500)),
      ])
    `);
    const image = await contents.capturePage(undefined, { stayHidden: true });
    if (image.isEmpty()) throw new Error(`截圖沒有畫面：${name}`);
    const directory = resolveSmokePath(smokeRoot, output, 'directory');
    await writeFile(join(directory, `smoke-${name}.png`), image.toPNG(), { flag: 'wx' });
  };

  await waitFor("#scene[data-ready='true']");
  await capture('scene');
  await click('[data-shelf]');
  await waitFor('#panel[data-loaded="true"]');
  const shelfGroups = await contents.executeJavaScript(`
    Array.from(document.querySelectorAll('#panel-content > h2'), heading => ({
      folder: heading.textContent,
      files: Array.from(heading.nextElementSibling?.querySelectorAll('button') ?? [],
        button => button.textContent),
    }))
  `);
  const expectedGroups = [
    { folder: '共同規則', files: ['共同規則/工作方式.md'] },
    { folder: '標準流程', files: ['標準流程/啟動手冊.md'] },
    { folder: '共用資料夾', files: ['00-從這裡開始.md'] },
  ];
  for (const expected of expectedGroups) {
    const actual = shelfGroups.find((group: { folder: string }) => group.folder === expected.folder);
    if (JSON.stringify(actual?.files) !== JSON.stringify(expected.files)) {
      throw new Error(`書架未依資料夾顯示預期檔案：${expected.folder}`);
    }
  }
  if (shelfGroups.length !== expectedGroups.length) throw new Error('書架分組數量不符');
  await capture('shelf');
  await click('#panel-close');
  // Status fixtures are published only after the board screenshot.
  const emptyDeskLocker = '[data-locker="1"][aria-label="鐵櫃 01：Claude的全域規則"]';
  await waitFor(emptyDeskLocker);
  await click(emptyDeskLocker);
  await waitFor('#panel[data-loaded="true"]');
  const globalLocker = await contents.executeJavaScript(`
    ({
      title: document.querySelector('#panel-title').textContent,
      tooltip: document.querySelector('[data-locker="1"]').title,
      groups: Array.from(document.querySelectorAll('#panel-content h2'), heading => heading.textContent),
      files: Array.from(document.querySelectorAll('#panel-content button'), button => button.textContent),
    })
  `);
  if (globalLocker.title !== '鐵櫃 01：Claude的全域規則' || globalLocker.tooltip !== globalLocker.title ||
      JSON.stringify(globalLocker.groups) !== JSON.stringify(['員工私人規則']) ||
      globalLocker.files.length !== 1 || !globalLocker.files[0].endsWith('工作筆記.md')) {
    throw new Error('空桌鐵櫃 01 應只列出名冊員工的全域規則');
  }
  await capture('locker1-global');
  await click('#panel-close');
  await contents.executeJavaScript(`
    const form = document.querySelector('#board form');
    form.querySelector('input').value = '檢查共用規則';
    form.requestSubmit();
  `);
  await waitFor('#todo-list input[type="checkbox"]:not(:disabled)');
  await click('#todo-list input[type="checkbox"]');
  await waitFor('#todo-list input[type="checkbox"]:checked:not(:disabled)');
  // This to-do has a seeded hand-off note: its destination must be visible under it.
  await contents.executeJavaScript(`(() => {
    const form = document.querySelector('#board form');
    form.querySelector('input').value = '整理登入頁的版面';
    form.requestSubmit();
  })()`);
  await waitFor('#todo-list .todo-assigned');
  const tag = await contents.executeJavaScript(`document.querySelector('#todo-list .todo-assigned').textContent`);
  if (!/^→ Claude・smoke-project（/.test(tag)) throw new Error('白板應在待辦下方顯示交辦去向');
  await capture('board');
  await click('[aria-label="開啟白板的待辦任務"]');
  await waitFor('#panel[data-loaded="true"] .todo-assigned');
  await capture('board-panel');
  await click('#panel-close');

  const bubble = '[data-bubble="2"]:not([hidden])';
  await waitFor(bubble);
  const doing = await contents.executeJavaScript(
    `document.querySelector(${JSON.stringify(bubble)}).textContent`,
  );
  if (doing !== '正在整理共用規則') throw new Error('座位 02 動作泡泡文字不符');
  await capture('doing');

  const waiting = '[data-bubble="1"][data-state="waiting"]:not([hidden])';
  await waitFor(waiting);
  const waitingScene = await contents.executeJavaScript(`
    ({
      text: document.querySelector(${JSON.stringify(waiting)}).textContent,
      color: getComputedStyle(document.querySelector(${JSON.stringify(waiting)})).color,
      badge: document.querySelector('#waiting-badge:not([hidden])')?.textContent,
      working: document.querySelector('#badge').textContent,
      label: document.querySelector('[data-locker="1"]').getAttribute('aria-label'),
      tooltip: document.querySelector('[data-locker="1"]').title,
      emptyLabel: document.querySelector('[data-locker="6"]').getAttribute('aria-label'),
    })
  `);
  if (waitingScene.text !== '等你回覆' || waitingScene.badge !== '等你回覆 1' || waitingScene.working !== '2 / 6') {
    throw new Error('書桌 01 等待泡泡或等待人數文字不符');
  }
  if (waitingScene.color !== 'rgb(255, 209, 110)') throw new Error('書桌 01 等待泡泡未使用琥珀色');
  if (waitingScene.label !== '鐵櫃 01：等候專案確認' || waitingScene.tooltip !== waitingScene.label ||
      waitingScene.emptyLabel !== '鐵櫃 06（空）') {
    throw new Error('鐵櫃熱區名稱與書桌不符');
  }
  await capture('waiting');

  await click('[data-locker="1"]');
  await waitFor('#panel[data-loaded="true"]');
  const lockerContents = await contents.executeJavaScript(`
    ({
      title: document.querySelector('#panel-title').textContent,
      groups: Array.from(document.querySelectorAll('#panel-content h2'), heading => ({
        name: heading.textContent,
        files: Array.from(heading.nextElementSibling?.querySelectorAll('button') ?? [],
          button => button.textContent),
        missing: Array.from(heading.nextElementSibling?.querySelectorAll('.path-missing') ?? [],
          row => row.textContent),
      })),
    })
  `);
  if (lockerContents.title !== '鐵櫃 01：等候專案確認（Claude）') {
    throw new Error('鐵櫃 01 標題與書桌不符');
  }
  type Group = { name: string; files: string[]; missing: string[] };
  const project = lockerContents.groups.find((group: Group) => group.name === '專案規則');
  const personal = lockerContents.groups.find((group: Group) => group.name === '員工私人規則');
  if (project?.files.length !== 1 || !project.files[0].endsWith('AGENTS.md') || project.missing.length) {
    throw new Error('鐵櫃專案規則應只列出 AGENTS.md');
  }
  if (!personal?.files.some((label: string) => label.endsWith('工作筆記.md'))) {
    throw new Error('鐵櫃員工私人規則未列出工作筆記.md');
  }
  if (!personal.missing.some((label: string) => label.endsWith('未建立.md（找不到）'))) {
    throw new Error('鐵櫃未將未建立.md 標為找不到');
  }
  await capture('locker1');
  await click('#panel-close');

  await click('[data-locker="6"]');
  await waitFor('#panel[data-loaded="true"]');
  if (!(await contents.executeJavaScript("document.querySelector('#panel').textContent"))
    .includes('這個座位目前沒有 session')) {
    throw new Error('空鐵櫃未顯示空座位說明');
  }
  await capture('locker6');
  await click('#panel-close');

  await click('#open-activity');
  await waitFor('#panel[data-loaded="true"] .activity-list li');
  const summaries = await contents.executeJavaScript(`
    Array.from(document.querySelectorAll('.activity-list li p'), row => row.textContent)
  `);
  if (!summaries.includes(doing)) throw new Error('活動紀錄未顯示狀態檔變更');
  await capture('activity');
  await click('#panel-close');

  await click('#open-usage');
  await waitFor('#panel[data-loaded="true"] .usage-table');
  await capture('usage');
  await click('#panel-close');

  await click('#open-history');
  await waitFor('#panel[data-loaded="true"] .history-list');
  await capture('history');
  await click('#panel-close');

  await click('#open-settings');
  await waitFor('#panel[data-loaded="true"]');
  const notifications = '[role="switch"][aria-label="通知"]';
  const sounds = '[role="switch"][aria-label="提示音"]';
  await waitFor(`${notifications}:checked[aria-disabled="false"]`);
  await waitFor(`${sounds}:not(:checked)[aria-disabled="false"]`);
  await capture('settings');
  await click(notifications);
  await waitFor(`${notifications}:not(:checked)[aria-disabled="false"]`);
  await click(sounds);
  await waitFor(`${sounds}:checked[aria-disabled="false"]`);
  await click('#panel-close');
  await click('#open-settings');
  await waitFor(`#panel[data-loaded="true"] ${sounds}:checked[aria-disabled="false"]`);
  await waitFor(`${notifications}:not(:checked)[aria-disabled="false"]`);
  await click('#panel-close');

  const waitingRow = '.session-row:has([data-resume-session="claude-waiting"])';
  const dismiss = `#panel:not([hidden]) ${waitingRow} [data-dismiss-key][aria-disabled="false"]`;
  for (const room of ['Claude 室', 'Codex 室']) {
    const hotspot = `button[data-meeting][aria-label="${room}"]`;
    await waitFor(hotspot);
    await click(hotspot);
    await waitFor(dismiss);
    if (room === 'Claude 室') {
      await click('.session-list .session-pin');
      await waitFor('[data-session-group="pinned"] .session-pin');
      await capture('meeting-pinned');
      await click('[data-session-group="pinned"] .session-pin');
      await waitFor(`.session-list:not(:has([data-session-group="pinned"]))`);
      const hiddenName = await contents.executeJavaScript(
        `document.querySelector('.session-list .session-hide').closest('.session-row').querySelector('strong').textContent`);
      const listed = () => contents.executeJavaScript(`Array.from(document.querySelectorAll('.session-list > section .session-row strong'), (item) => item.textContent).includes(${JSON.stringify(hiddenName)})`);
      await click('.session-list .session-hide');
      await waitFor('.hidden-sessions .session-unhide');
      if (await listed()) throw new Error('移除後 session 仍在正常清單');
      await contents.executeJavaScript(`document.querySelector('.hidden-sessions').open = true`);
      await capture('meeting-hidden');
      await click('.hidden-sessions .session-unhide');
      await waitFor('.session-list:not(:has(.hidden-sessions))');
      if (!(await listed())) throw new Error('還原後 session 沒有回到正常清單');
      const firstName = () => contents.executeJavaScript(`document.querySelector('.session-list .session-row strong').textContent`);
      const original = await firstName();
      await click('.session-list .session-row .session-actions button:last-of-type:not(.session-hide):not(.session-pin)');
      await waitFor('.session-rename-input');
      await contents.executeJavaScript(`(() => { const input = document.querySelector('.session-rename-input'); input.value = '改過的名稱'; input.dispatchEvent(new Event('input')); document.querySelector('.session-rename').requestSubmit(); })()`);
      await waitFor(`.session-list .session-row strong:is(:not(:empty))`);
      await new Promise((done) => setTimeout(done, 500));
      const renamedTo = await contents.executeJavaScript(`Array.from(document.querySelectorAll('.session-list .session-row strong'), (item) => item.textContent).includes('改過的名稱')`);
      if (!renamedTo) throw new Error('重新命名後清單沒有顯示新名稱');
      await capture('meeting-renamed');
      await contents.executeJavaScript(`(() => { const row = Array.from(document.querySelectorAll('.session-row')).find((item) => item.querySelector('strong').textContent === '改過的名稱'); row.querySelector('.session-actions button:last-of-type').click(); })()`);
      await waitFor('.session-rename-input');
      await contents.executeJavaScript(`(() => { const input = document.querySelector('.session-rename-input'); input.value = ''; input.dispatchEvent(new Event('input')); document.querySelector('.session-rename').requestSubmit(); })()`);
      await new Promise((done) => setTimeout(done, 500));
      const restored = await contents.executeJavaScript(`Array.from(document.querySelectorAll('.session-list .session-row strong'), (item) => item.textContent).includes(${JSON.stringify(original)})`);
      if (!restored) throw new Error('留空後沒有還原原本名稱');
    }
    await click('#panel-close');
  }

  await click('[data-desk="1"]');
  await waitFor(dismiss);
  await click(dismiss);
  await waitFor('#waiting-badge[hidden]');
  await waitFor(`#panel:not([hidden]) ${waitingRow} [data-state="idle"]`);
  const returned = await contents.executeJavaScript(`
    document.querySelector(${JSON.stringify(`#panel:not([hidden]) ${waitingRow} strong`)})?.textContent
  `);
  if (returned !== '等候專案確認') throw new Error('移到會議室後未保留 session 名稱');
}
