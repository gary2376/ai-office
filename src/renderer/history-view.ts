import type { HistoryHit, Session } from '../shared/types';

const timeFormat = new Intl.DateTimeFormat('zh-TW', {
  month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
});

/** Lists history hits; the resume button only appears for sessions the office currently knows. */
export function renderHistoryResults(
  container: HTMLElement,
  hits: readonly HistoryHit[],
  sessions: readonly Session[],
  resume: (hit: HistoryHit, button: HTMLButtonElement) => void,
): void {
  const document = container.ownerDocument;
  if (!hits.length) {
    const empty = document.createElement('p');
    empty.textContent = '沒有符合的指令（只搜尋最近 14 天、Claude 的對話）';
    container.replaceChildren(empty);
    return;
  }
  const list = document.createElement('ul');
  list.className = 'history-list';
  for (const hit of hits) {
    const row = document.createElement('li');
    row.className = 'session-row history-row';
    const head = document.createElement('strong');
    head.textContent = `${timeFormat.format(hit.at)}　${hit.project || '未指定專案'}${hit.name ? `・${hit.name}` : ''}`;
    const text = document.createElement('p');
    text.className = 'history-text';
    text.textContent = hit.text;
    row.append(head, text);
    if (sessions.some((item) => item.employeeId === hit.employeeId && item.sessionId === hit.sessionId)) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = '在終端機接續';
      button.dataset.historyResume = hit.sessionId;
      button.addEventListener('click', () => resume(hit, button));
      row.append(button);
    }
    list.append(row);
  }
  container.replaceChildren(list);
}
