import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it } from 'vitest';
import { loadRoster } from '../src/main/roster';
import { discoverSessions } from '../src/main/sessions';
import { createUsageReader } from '../src/main/usage';
import { resolveOfficePath } from '../src/shared/office-paths';

let fixture: string | undefined;
afterEach(() => {
  if (fixture) rmSync(fixture, { recursive: true, force: true });
  fixture = undefined;
});

it.each([
  ['roster', 'AI_OFFICE_ROSTER', '辦公室/員工名冊.json'],
  ['status', 'AI_OFFICE_STATUS_DIR', '辦公室/狀態'],
  ['limits', 'AI_OFFICE_LIMITS_DIR', '辦公室/用量'],
  ['projects', 'AI_OFFICE_PROJECTS_ROOT', 'projects'],
] as const)('uses the variable, then paths.json, then HOME for %s', (kind, variable, fallback) => {
  fixture = mkdtempSync(join(tmpdir(), 'office-paths-'));
  const env = { HOME: fixture };
  expect(resolveOfficePath(kind, env)).toBe(join(fixture, 'ai-office', fallback));
  mkdirSync(join(fixture, 'ai-office'));
  writeFileSync(join(fixture, 'ai-office', 'paths.json'), JSON.stringify({ [variable]: '~/from-file' }));
  expect(resolveOfficePath(kind, env)).toBe(fixture + '/from-file');
  expect(resolveOfficePath(kind, { ...env, [variable]: '~/override' })).toBe(fixture + '/override');
  writeFileSync(join(fixture, 'ai-office', 'paths.json'), '壞掉');
  expect(resolveOfficePath(kind, env)).toBe(join(fixture, 'ai-office', fallback));
});

it.each(['default roster', 'relocated roster', 'relocated roster and data'])('reads all three bundled hooks with a %s', async (layout) => {
  fixture = mkdtempSync(join(tmpdir(), 'office-paths-'));
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: fixture };
  if (layout !== 'default roster') env.AI_OFFICE_ROSTER = '~/config/員工名冊.json';
  if (layout === 'relocated roster and data') {
    Object.assign(env, {
      AI_OFFICE_STATUS_DIR: 'reports/狀態',
      AI_OFFICE_LIMITS_DIR: '~/reports/用量',
    });
  }
  const rosterFile = resolveOfficePath('roster', env);
  const statusDir = resolveOfficePath('status', env);
  const limitsDir = resolveOfficePath('limits', env);
  mkdirSync(join(statusDir, 'codex'), { recursive: true });
  mkdirSync(dirname(rosterFile), { recursive: true });
  mkdirSync(dirname(limitsDir), { recursive: true });
  writeFileSync(rosterFile, JSON.stringify({
    共用: { 書架: '~/shelf', 白板: '~/待辦.md' },
    活動門檻秒數: 60,
    員工: [
      { 座位: 1, id: 'claude', 偵測: { 行程: ['claude'], 活動紀錄: [] } },
      { 座位: 2, id: 'codex', 偵測: { 行程: ['codex'], 活動紀錄: [] } },
      ...[3, 4, 5, 6].map((座位) => ({ 座位, id: null })),
    ],
  }));

  function run(hook: string, input: object) {
    const script = fileURLToPath(new URL('../hooks/' + hook, import.meta.url));
    const result = spawnSync(process.execPath, [script], {
      env, input: JSON.stringify(input), encoding: 'utf8', timeout: 3000,
    });
    expect(result.error).toBeUndefined();
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
  }

  const codexId = '019b8765-4321-7abc-8def-0123456789ab';
  run('office-status.cjs', { hook_event_name: 'UserPromptSubmit', session_id: 'claude-fixture', cwd: fixture });
  run('office-status-codex.cjs', { hook_event_name: 'UserPromptSubmit', session_id: codexId, cwd: fixture });
  run('office-statusline.cjs', { rate_limits: { five_hour: { used_percentage: 42, resets_at: Date.now() + 600_000 } } });

  const roster = await loadRoster(rosterFile);
  const sessions = await discoverSessions(roster, Date.now(), statusDir);
  expect(sessions).toEqual(expect.arrayContaining([
    expect.objectContaining({ sessionId: 'claude-fixture', state: 'working' }),
    expect.objectContaining({ sessionId: codexId, state: 'working' }),
  ]));
  const usage = await createUsageReader({ claude: join(fixture, 'no-claude'), codex: join(fixture, 'no-codex') }, {
    claudeLimitsFile: join(limitsDir, 'claude-limits.json'),
  })();
  expect(usage.limits.claude?.fiveHour?.usedPercent).toBe(42);
});
