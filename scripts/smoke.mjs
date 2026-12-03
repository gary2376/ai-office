import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFile, cp, mkdir, mkdtemp, readFile, realpath, rename, rm, stat, truncate, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import electron from 'electron';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('../', import.meta.url));
const archive = join(root, 'local');
const fixture = await realpath(await mkdtemp(join(tmpdir(), 'ai-office-smoke-')));
let project;

async function createSmokeApp() {
  const app = join(fixture, 'app');
  await cp(join(root, 'dist'), app, { recursive: true });
  // Keep smoke test instrumentation out of the shipped main program.
  await build({
    absWorkingDir: root,
    entryPoints: ['src/main/index.ts'],
    outfile: join(app, 'main.cjs'),
    bundle: true,
    platform: 'node',
    target: 'es2022',
    format: 'cjs',
    external: ['electron'],
    plugins: [{
      name: 'smoke-session',
      setup(plugin) {
        plugin.onResolve({ filter: /^\.\/(smoke-capture|sessions)$/ }, ({ path, importer }) => {
          if (importer !== join(root, 'src/main/index.ts')) return;
          if (path === './smoke-capture') return { path: join(root, 'scripts/smoke-session.mjs') };
          return { path: 'resume', namespace: 'smoke' };
        });
        plugin.onLoad({ filter: /^resume$/, namespace: 'smoke' }, () => ({
          resolveDir: root,
          contents: `
            import { join } from 'node:path';
            export * from './src/main/sessions';
            import { discoverSessions as discover, resumeSession as resume } from './src/main/sessions';
            import { resolveSmokePath } from './src/main/smoke-board';
            export async function discoverSessions(roster) {
              if (process.env.AI_OFFICE_SMOKE !== '1') throw new Error('缺少 smoke 模式');
              const root = process.env.AI_OFFICE_SMOKE_DIR;
              if (!root) throw new Error('缺少 smoke 專用暫存目錄');
              const directory = resolveSmokePath(root, join(root, 'alias-sessions'), 'directory');
              const index = resolveSmokePath(root, join(directory, 'session_index.jsonl'), 'file');
              const alias = roster.員工.find(seat => seat.id === 'assistant');
              if (!alias) throw new Error('缺少其他員工的 smoke 名冊項目');
              // Production discovers one employee per provider. Read the alias in isolation.
              const aliasRoster = {
                ...roster,
                員工: [{ ...alias, 偵測: { ...alias.偵測, 活動紀錄: [index] } }],
              };
              const [standardSessions, aliasSessions] = await Promise.all([
                discover(roster),
                discover(aliasRoster, Date.now(), directory),
              ]);
              return [...standardSessions, ...aliasSessions];
            }
            export async function resumeSession(roster, sessions, employeeId, sessionId, options) {
              if (process.env.AI_OFFICE_SMOKE !== '1' || !options?.smoke) {
                throw new Error('接續檢查只能在 smoke 模式執行');
              }
              await resume(roster, sessions, employeeId, sessionId, options);
              return '已略過';
            }
          `,
        }));
      },
    }],
  });
  return join(app, 'main.cjs');
}

try {
  // The project cwd must pass the same home/Volumes policy as real sessions.
  await mkdir(archive, { recursive: true });
  project = await mkdtemp(join(archive, '.smoke-project-'));
  const assignmentProject = join(project, 'assignment-smoke');
  await mkdir(assignmentProject);
  const shelf = join(fixture, 'shared');
  const statusDir = join(shelf, '辦公室', '狀態');
  const locker = join(fixture, 'private');
  const board = join(fixture, '待辦任務.md');
  const roster = join(fixture, '員工名冊.json');
  const profile = join(fixture, 'profile');
  const output = join(fixture, 'screenshots');
  const codexIndex = join(fixture, 'session_index.jsonl');
  const aliasDirectory = join(fixture, 'alias-sessions');
  const stagedSessions = join(fixture, 'claude-sessions');
  const usageClaude = join(fixture, 'usage-claude', 'smoke-project');
  const usageCodex = join(fixture, 'usage-codex');

  await Promise.all([output, join(shelf, '共同規則'), join(shelf, '標準流程'), locker, profile,
    statusDir, stagedSessions, aliasDirectory, usageClaude, usageCodex]
    .map((directory) => mkdir(directory, { recursive: true })));
  const timestamp = new Date().toISOString();
  const claudeUsage = JSON.stringify({
    type: 'assistant', timestamp, requestId: 'usage-smoke-request',
    message: { id: 'usage-smoke-message', usage: {
      input_tokens: 1234, output_tokens: 56, cache_read_input_tokens: 10, cache_creation_input_tokens: 2,
    } },
  });
  await writeFile(join(usageClaude, 'claude-primary.jsonl'), `${claudeUsage}\n${claudeUsage}\n`);
  // An old transcript keeps its status-file state; it only supplies the last thing the user typed.
  const transcriptDir = join(fixture, 'claude-transcripts');
  await mkdir(transcriptDir, { recursive: true });
  const transcript = join(transcriptDir, 'claude-idle-1.jsonl');
  const stamp = (days) => new Date(Date.now() - days * 86400_000).toISOString();
  await writeFile(transcript, [
    { type: 'user', timestamp: stamp(3), message: { content: '先幫我整理登入頁的版面' } },
    { type: 'assistant', timestamp: stamp(3), message: { content: [{ type: 'text', text: '好' }] } },
    { type: 'user', timestamp: stamp(2.9), message: { content: '接著把 token=abc123 的設定移到環境變數' } },
    { type: 'user', timestamp: stamp(2.8), message: { content: [{ type: 'tool_result', content: '工具輸出不應顯示' }] } },
    { type: 'assistant', timestamp: stamp(2.7), message: { usage: { input_tokens: 1000, cache_read_input_tokens: 350000, cache_creation_input_tokens: 4000, output_tokens: 50 } } },
  ].map((row) => JSON.stringify(row)).join('\n') + '\n');
  const threeDaysAgo = (Date.now() - 3 * 86400_000) / 1000;
  await utimes(transcript, threeDaysAgo, threeDaysAgo);
  const oversized = join(usageClaude, 'oversized.jsonl');
  await writeFile(oversized, '');
  await truncate(oversized, 64 * 1024 * 1024 + 1);
  await writeFile(join(usageCodex, 'rollout-2026-01-01T00-00-00-codex-smoke.jsonl'), JSON.stringify({
    type: 'event_msg', timestamp, ordinal: 1,
    payload: { type: 'token_count', info: { last_token_usage: {
      input_tokens: 1400, output_tokens: 100, cached_input_tokens: 200, total_tokens: 1500,
    } }, rate_limits: {
      primary: { used_percent: 14, window_minutes: 300, resets_at: Math.floor(Date.now() / 1000) + 3600 },
      secondary: { used_percent: 80, window_minutes: 10080, resets_at: Math.floor(Date.now() / 1000) + 4 * 86400 },
    } },
  }) + '\n');
  await writeFile(join(profile, 'assignments.json'), JSON.stringify([
    { text: '整理登入頁的版面', ai: 'Claude', target: 'smoke-project', at: Date.now() - 60_000 },
  ]));
  await writeFile(join(fixture, 'usage-claude-limits.json'), JSON.stringify({
    observedAt: Date.now(),
    fiveHour: { usedPercent: 34, resetsAt: Date.now() + 2 * 3600_000 },
    weekly: { usedPercent: 62, resetsAt: Date.now() + 3 * 86400_000 },
  }));
  await Promise.all([
    writeFile(join(shelf, '00-從這裡開始.md'), '# 共用規則入口\n'),
    writeFile(join(shelf, '待辦任務.md'), '# 待辦事項\n'),
    writeFile(join(shelf, '待辦任務.md.bak'), '# 備份\n'),
    writeFile(join(shelf, '辦公室', '員工名冊.json'), '{}'),
    writeFile(join(statusDir, '說明.md'), '# 狀態檔說明\n'),
    writeFile(join(shelf, '共同規則', '工作方式.md'), '# 工作方式\n'),
    writeFile(join(shelf, '標準流程', '啟動手冊.md'), '# 啟動手冊\n'),
    writeFile(join(project, 'AGENTS.md'), '# Smoke 專案規則\n'),
    writeFile(join(locker, '工作筆記.md'), '# 工作筆記\n'),
    writeFile(board, '# 待辦任務\n'),
    writeFile(join(aliasDirectory, 'session_index.jsonl'), JSON.stringify({
      id: 'assistant-idle-smoke', thread_name: '助理待命任務',
      updated_at: new Date(Date.now() - 120_000).toISOString(), cwd: locker,
    }) + '\n'),
    writeFile(codexIndex, ['codex-smoke', 'codex-overflow'].map((id, index) => JSON.stringify({
      id, thread_name: index === 0 ? 'Codex 會議筆記' : 'Codex 待命任務',
      updated_at: new Date(Date.now() - 120_000 - index * 1000).toISOString(), cwd: locker,
    })).join('\n') + '\n'),
  ]);
  const fixtureRoster = {
    共用: { 書架: shelf, 白板: board },
    活動門檻秒數: 120,
    員工: [
      { 座位: 1, id: 'claude', 名稱: 'Claude', 私人規則: [join(locker, '*.md'), join(locker, '未建立.md')],
        偵測: { 行程: ['node'], 活動紀錄: [board, join(fixture, 'claude-transcripts', '*.jsonl')] } },
      { 座位: 2, id: 'codex', 名稱: 'Codex', 偵測: { 行程: ['node'], 活動紀錄: [codexIndex] } },
      { 座位: 3, id: 'assistant', 名稱: '助理', 偵測: { 行程: ['codex'], 活動紀錄: [] } },
      ...[4, 5, 6].map((座位) => ({ 座位, id: null })),
    ],
  };
  await writeFile(roster, JSON.stringify(fixtureRoster));

  const child = spawn(electron, [await createSmokeApp()], {
    cwd: root,
    env: {
      ...process.env,
      AI_OFFICE_ROSTER: roster,
      AI_OFFICE_SMOKE: '1',
      AI_OFFICE_SMOKE_DIR: fixture,
      AI_OFFICE_SMOKE_OUTPUT: output,
      AI_OFFICE_SMOKE_PROFILE: profile,
      AI_OFFICE_SMOKE_ASSIGNMENT_PROJECT: assignmentProject,
    },
    stdio: ['inherit', 'pipe', 'inherit'],
  });
  let stdout = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    process.stdout.write(chunk);
    stdout += chunk;
  });
  const timeout = setTimeout(() => child.kill('SIGKILL'), 45000);
  try {
    let exited = false;
    const exit = once(child, 'close').finally(() => { exited = true; });
    async function publishStatus() {
      // The board capture follows the shelf assertion and the first snapshot.
      while (!exited) {
        try {
          await stat(join(output, 'smoke-board.png'));
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
          await delay(100);
          continue;
        }
        const now = Date.now();
        const primary = {
          狀態: 'working',
          正在做什麼: '正在整理共用規則',
          更新時間: new Date(now).toISOString(),
        };
        const stagedStatus = join(fixture, 'claude.json');
        await Promise.all([
          writeFile(stagedStatus, JSON.stringify(primary), { flag: 'wx' }),
          writeFile(join(stagedSessions, 'claude-primary.json'), JSON.stringify({
            ...primary, 名稱: '瞎聊', 專案: '辦公室', cwd: project,
          }), { flag: 'wx' }),
          writeFile(join(stagedSessions, 'claude-waiting.json'), JSON.stringify({
            狀態: 'waiting', 等待原因: 'question', 正在做什麼: '等你回覆',
            更新時間: new Date(now - 90_000).toISOString(),
            名稱: '等候專案確認', 專案: '辦公室', cwd: project,
          }), { flag: 'wx' }),
          writeFile(join(stagedSessions, 'claude-secondary.json'), JSON.stringify({
            狀態: 'working', 正在做什麼: '檢查版面', 更新時間: new Date(now - 1000).toISOString(),
            名稱: '整理辦公室的科技風素材和規格', 專案: '辦公室', cwd: locker,
          }), { flag: 'wx' }),
          ...Array.from({ length: 7 }, (_, index) => writeFile(
            join(stagedSessions, `claude-idle-${index + 1}.json`), JSON.stringify({
              狀態: 'idle', 正在做什麼: '等候下一步',
              更新時間: new Date(now - (index + 2) * 1000).toISOString(),
              名稱: `待命任務 ${index + 1}`, 專案: '辦公室', cwd: locker,
            }), { flag: 'wx' },
          )),
        ]);
        await rename(stagedStatus, join(statusDir, 'claude.json'));
        await rename(stagedSessions, join(statusDir, 'claude'));
        return;
      }
    }
    let code, signal;
    try {
      [[code, signal]] = await Promise.all([exit, publishStatus()]);
    } catch (error) {
      child.kill();
      await exit.catch(() => {});
      throw error;
    }
    if (code !== 0) throw new Error(`Electron smoke 結束：${signal ?? code}`);
    if (stdout.split(/\r?\n/).filter((line) => line === '已略過').length !== 5) {
      throw new Error('主程序應記錄 Claude 接續兩次、其他接續一次、大廳接續一次及交辦接續一次已略過');
    }
  } finally {
    clearTimeout(timeout);
  }

  const boardContents = await readFile(board, 'utf8');
  if (!boardContents.includes('- [ ] 獨立交辦測試')) throw new Error('交辦後應保留未完成待辦');
  if (!boardContents.includes('- [x] 檢查共用規則')) {
    throw new Error('暫存白板未收到新增及勾選結果');
  }
  const done = JSON.parse(await readFile(join(statusDir, 'claude', 'claude-lobby-smoke.json'), 'utf8'));
  if (done.狀態 !== 'idle' || done.session !== 'claude-lobby-smoke' || !Number.isFinite(Date.parse(done.acknowledgedDoneAt))) {
    throw new Error('大廳角色接續後未在暫存狀態檔標記為已處理');
  }
  const settings = JSON.parse(await readFile(join(profile, 'settings.json'), 'utf8'));
  if (settings.通知 !== false || settings.提示音 !== true) {
    throw new Error('暫存設定檔未收到兩個開關的變更');
  }
  const transfer = await mkdtemp(join(archive, '.smoke-'));
  try {
    for (const name of ['scene', 'shelf', 'locker1', 'locker1-global', 'locker6', 'board', 'doing', 'waiting', 'board-panel', 'activity', 'usage', 'history', 'settings', 'meeting', 'meeting-pinned', 'meeting-hidden', 'meeting-renamed', 'meeting-codex', 'lobby']) {
      const file = `smoke-${name}.png`;
      const source = name === 'scene' ? 'smoke-session-scene.png' : file;
      await copyFile(join(output, source), join(transfer, file));
      await rename(join(transfer, file), join(archive, file));
    }
  } finally {
    await rm(transfer, { recursive: true, force: true });
  }
  console.log('Smoke 截圖已存到 local/，既有流程與 T29 用量、搜尋篩選及分支驗證通過。');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await Promise.all([fixture, project].filter(Boolean)
    .map((directory) => rm(directory, { recursive: true, force: true })));
}
