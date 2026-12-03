import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createUsageReader } from '../src/main/usage';
import { contextHint } from '../src/renderer/session-view';
import { limitHint } from '../src/renderer/usage-view';
import { currentLimits, parseClaudeRateLimits, parseCodexRateLimits, parseLimitsFile } from '../src/shared/limits';

const run = promisify(execFile);
const NOW = Date.UTC(2026, 10, 30, 8, 0, 0);
let dir: string;
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'limits-')); });
afterEach(() => rm(dir, { recursive: true, force: true }));

it('Claude status line 的 rate_limits 轉成毫秒視窗，缺少或不合法的視窗略過', () => {
  const sec = NOW / 1000 + 3600;
  expect(parseClaudeRateLimits({ rate_limits: {
    five_hour: { used_percentage: 34, resets_at: sec }, seven_day: { used_percentage: 62.5, resets_at: sec + 86400 },
  } }, NOW)).toEqual({
    observedAt: NOW, fiveHour: { usedPercent: 34, resetsAt: sec * 1000 }, weekly: { usedPercent: 62.5, resetsAt: (sec + 86400) * 1000 },
  });
  expect(parseClaudeRateLimits({ rate_limits: { five_hour: { used_percentage: 'x', resets_at: sec } } }, NOW)).toBeUndefined();
  expect(parseClaudeRateLimits({ rate_limits: { seven_day: { used_percentage: -1, resets_at: sec } } }, NOW)).toBeUndefined();
  expect(parseClaudeRateLimits({ model: 'x' }, NOW)).toBeUndefined();
  expect(parseClaudeRateLimits(null, NOW)).toBeUndefined();
});

it('Codex 依 window_minutes 判斷 5 小時與每週，百分比上限為 100', () => {
  const sec = NOW / 1000 + 600;
  expect(parseCodexRateLimits({
    primary: { used_percent: 14, window_minutes: 300, resets_at: sec },
    secondary: { used_percent: 130, window_minutes: 10080, resets_at: sec + 1 },
  }, NOW)).toEqual({
    observedAt: NOW, fiveHour: { usedPercent: 14, resetsAt: sec * 1000 }, weekly: { usedPercent: 100, resetsAt: (sec + 1) * 1000 },
  });
  expect(parseCodexRateLimits({ primary: { used_percent: 5, window_minutes: 1440, resets_at: sec } }, NOW)).toBeUndefined();
});

it('已過重置時間的視窗不再顯示', () => {
  const value = parseLimitsFile({
    observedAt: NOW - 1000,
    fiveHour: { usedPercent: 10, resetsAt: NOW - 1 }, weekly: { usedPercent: 50, resetsAt: NOW + 1 },
  });
  expect(currentLimits(value, NOW)).toEqual({ observedAt: NOW - 1000, weekly: { usedPercent: 50, resetsAt: NOW + 1 } });
  expect(currentLimits({ observedAt: 1, weekly: { usedPercent: 1, resetsAt: NOW - 5 } }, NOW)).toBeUndefined();
});

it('用量讀取：Claude 取自橋接檔，Codex 取自最新的 token_count，符號連結與過期視窗不採用', async () => {
  const codexRoot = join(dir, 'codex');
  await mkdir(codexRoot);
  const event = (at: number, used: number) => JSON.stringify({
    type: 'event_msg', timestamp: new Date(at).toISOString(),
    payload: { type: 'token_count', info: { last_token_usage: { input_tokens: 1, output_tokens: 1 } },
      rate_limits: { primary: { used_percent: used, window_minutes: 300, resets_at: NOW / 1000 + 3600 },
        secondary: { used_percent: used + 1, window_minutes: 10080, resets_at: NOW / 1000 + 86400 } } },
  });
  const file = join(codexRoot, 'rollout-2026-11-30T07-00-00-abc.jsonl');
  await writeFile(file, [event(NOW - 3600_000, 10), event(NOW - 60_000, 20)].join('\n') + '\n');
  const claudeFile = join(dir, 'claude-limits.json');
  await writeFile(claudeFile, JSON.stringify({
    observedAt: NOW - 1000, fiveHour: { usedPercent: 34, resetsAt: NOW - 1 }, weekly: { usedPercent: 62, resetsAt: NOW + 86400_000 },
  }));
  const read = createUsageReader({ codex: codexRoot }, { clock: () => NOW, claudeLimitsFile: claudeFile });
  const { limits } = await read();
  expect(limits.claude).toEqual({ observedAt: NOW - 1000, weekly: { usedPercent: 62, resetsAt: NOW + 86400_000 } });
  expect(limits.codex?.fiveHour?.usedPercent).toBe(20);
  expect(limits.codex?.weekly?.usedPercent).toBe(21);

  const linked = join(dir, 'link.json');
  await symlink(claudeFile, linked);
  const viaLink = createUsageReader({}, { clock: () => NOW, claudeLimitsFile: linked });
  expect((await viaLink()).limits).toEqual({});
});

it('status line 橋接腳本：存下額度數字、把輸入原樣交給原指令並沿用其結束碼，輸出檔不含其他欄位', async () => {
  const limitsDir = join(dir, '用量');
  const sec = Math.floor(Date.now() / 1000) + 3600;
  const input = JSON.stringify({
    rate_limits: { five_hour: { used_percentage: 12, resets_at: sec }, seven_day: { used_percentage: 34, resets_at: sec + 1 } },
    cwd: '/private/path', session_id: 'secret-session',
  });
  const script = join(process.cwd(), 'hooks', 'office-statusline.cjs');
  const child = execFile(process.execPath, [script, process.execPath, '-e',
    'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{console.log("ORIG:"+JSON.parse(s).session_id);process.exit(3)})'],
  { env: { ...process.env, AI_OFFICE_LIMITS_DIR: limitsDir } });
  let out = '';
  child.stdout?.on('data', (chunk) => { out += chunk; });
  child.stdin?.end(input);
  const code = await new Promise((resolve) => child.on('exit', resolve));
  expect(code).toBe(3);
  expect(out.trim()).toBe('ORIG:secret-session');
  const saved = await readFile(join(limitsDir, 'claude-limits.json'), 'utf8');
  expect(JSON.parse(saved)).toMatchObject({ fiveHour: { usedPercent: 12 }, weekly: { usedPercent: 34 } });
  expect(saved).not.toContain('private');
  expect(saved).not.toContain('secret');
  expect((await stat(join(limitsDir, 'claude-limits.json'))).mode & 0o777).toBe(0o600);
  // The directory above must exist beforehand; ensure we did not create anything outside it.
  await run('/bin/ls', [dir]);
});

it('交辦用的額度提示：每週剩餘、5 小時剩餘，過低時標示額度偏低，沒有資料就不顯示', () => {
  const win = (usedPercent: number) => ({ usedPercent, resetsAt: NOW + 1000 });
  expect(limitHint({ observedAt: NOW, weekly: win(62) })).toEqual({ text: '每週剩 38%', low: false });
  expect(limitHint({ observedAt: NOW, weekly: win(62), fiveHour: win(95) }))
    .toEqual({ text: '每週剩 38%、5 小時剩 5%（額度偏低）', low: true });
  expect(limitHint({ observedAt: NOW, weekly: win(99) })).toEqual({ text: '每週剩 1%（額度偏低）', low: true });
  expect(limitHint({ observedAt: NOW, fiveHour: win(85) })).toEqual({ text: '5 小時剩 15%', low: false });
  expect(limitHint(undefined)).toBeUndefined();
});

it('session 列的上下文提示：10 萬以下不顯示，30 萬起標示建議開新對話', () => {
  expect(contextHint(undefined)).toBeUndefined();
  expect(contextHint(99_999)).toBeUndefined();
  expect(contextHint(100_000)).toEqual({ text: '上下文約 100k', warn: false });
  expect(contextHint(299_999)).toEqual({ text: '上下文約 300k', warn: false });
  expect(contextHint(480_400)).toEqual({ text: '上下文約 480k・建議開新對話', warn: true });
});
