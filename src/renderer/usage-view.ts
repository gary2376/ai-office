import type { LimitWindow, ProviderLimits } from '../shared/limits';
import type { UsageProvider, UsageSnapshot } from '../shared/usage';
import { formatActivityTime } from './preferences';

const fullNumber = new Intl.NumberFormat('zh-TW');
const shortNumber = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
const windows = [
  ['today', '今日'], ['fiveHours', '近 5 小時'], ['sevenDays', '近 7 天'],
] as const;
const fields = [
  ['input', '輸入'], ['output', '輸出'], ['cacheRead', '快取讀取'], ['total', '合計'],
] as const;

const resetFormat = new Intl.DateTimeFormat('zh-TW', {
  month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
});

function remaining(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  return days ? `${days} 天 ${hours} 小時` : hours ? `${hours} 小時 ${minutes % 60} 分` : `${minutes} 分鐘`;
}

/** Short allowance hint for choosing an AI; `low` flags a nearly used-up weekly or 5-hour window. */
export function limitHint(limits: ProviderLimits | undefined): { text: string; low: boolean } | undefined {
  const weekly = limits?.weekly && Math.round(100 - limits.weekly.usedPercent);
  const fiveHour = limits?.fiveHour && Math.round(100 - limits.fiveHour.usedPercent);
  if (weekly === undefined && fiveHour === undefined) return;
  const low = (weekly !== undefined && weekly <= 20) || (fiveHour !== undefined && fiveHour <= 10);
  const parts = [weekly === undefined ? '' : `每週剩 ${weekly}%`, fiveHour === undefined ? '' : `5 小時剩 ${fiveHour}%`];
  return { text: parts.filter(Boolean).join('、') + (low ? '（額度偏低）' : ''), low };
}

function limitRow(document: Document, provider: UsageProvider, key: string, label: string, entry: LimitWindow, now: number) {
  const row = document.createElement('div');
  row.className = 'usage-limit';
  row.dataset.usageLimit = `${provider}-${key}`;
  const used = Math.round(entry.usedPercent);
  const text = document.createElement('p');
  text.textContent = `${label}　已用 ${used}%　剩餘 ${100 - used}%`;
  const bar = document.createElement('progress');
  bar.max = 100;
  bar.value = used;
  bar.setAttribute('aria-label', `${label}已用 ${used}%`);
  const reset = document.createElement('small');
  reset.textContent = `${resetFormat.format(entry.resetsAt)} 重置（${remaining(entry.resetsAt - now)}後）`;
  row.append(text, bar, reset);
  return row;
}

function limitSection(document: Document, provider: UsageProvider, data: UsageSnapshot): HTMLElement {
  const section = document.createElement('section');
  section.className = 'usage-limits';
  section.dataset.usageLimits = provider;
  const value = data.limits[provider];
  if (!value) {
    const empty = document.createElement('p');
    empty.textContent = provider === 'claude'
      ? '額度：尚無資料（開啟任一 Claude Code 互動對話後會更新）'
      : '額度：尚無資料（Codex 還沒回報額度）';
    section.append(empty);
    return section;
  }
  if (value.weekly) section.append(limitRow(document, provider, 'weekly', '每週', value.weekly, data.updatedAt));
  if (value.fiveHour) section.append(limitRow(document, provider, 'fiveHour', '5 小時', value.fiveHour, data.updatedAt));
  const seen = document.createElement('small');
  seen.textContent = `額度資料時間 ${formatActivityTime(value.observedAt)}`;
  section.append(seen);
  return section;
}

function showTokens(element: HTMLElement, value: number): void {
  element.title = fullNumber.format(value);
  element.textContent = value >= 1_000_000 ? shortNumber.format(value) : element.title;
}

export function renderUsage(container: HTMLElement, data: UsageSnapshot): void {
  const document = container.ownerDocument;
  const time = document.createElement('p');
  time.textContent = data.updatedAt ? `更新於 ${formatActivityTime(data.updatedAt)}` : '正在統計用量…';
  const warning = document.createElement('p');
  warning.id = 'usage-partial';
  warning.hidden = !data.partial;
  warning.textContent = '部分資料';
  const fragment = document.createDocumentFragment();
  fragment.append(time, warning);
  for (const [provider, title] of [['claude', 'Claude'], ['codex', 'Codex']] as const) {
    const heading = document.createElement('h2');
    heading.textContent = title;
    const table = document.createElement('table');
    table.className = 'usage-table';
    table.dataset.usageProvider = provider;
    table.setAttribute('aria-label', `${title} token 用量`);
    const header = table.createTHead().insertRow();
    for (const label of ['期間', ...fields.map(([, name]) => name)]) {
      const cell = document.createElement('th');
      cell.scope = 'col';
      cell.textContent = label;
      header.append(cell);
    }
    const body = table.createTBody();
    for (const [window, label] of windows) {
      const row = body.insertRow();
      row.dataset.usageWindow = window;
      const time = document.createElement('th');
      time.scope = 'row';
      time.textContent = label;
      row.append(time);
      for (const [field] of fields) {
        const cell = row.insertCell();
        cell.dataset.usageField = field;
        showTokens(cell, data.providers[provider][window][field]);
      }
    }
    fragment.append(heading, limitSection(document, provider, data), table);
  }

  const heading = document.createElement('h2');
  heading.textContent = '今日最多 token 的 session';
  fragment.append(heading);
  if (!data.topSessions.length) {
    const empty = document.createElement('p');
    empty.textContent = '今日沒有用量資料';
    fragment.append(empty);
  } else {
    const list = document.createElement('ol');
    list.className = 'usage-top';
    for (const { name, project, total } of data.topSessions) {
      const row = document.createElement('li');
      const count = document.createElement('span');
      showTokens(count, total);
      row.textContent = `${name} · ${project || '未指定專案'} · `;
      row.append(count);
      list.append(row);
    }
    fragment.append(list);
  }
  container.replaceChildren(fragment);
}
