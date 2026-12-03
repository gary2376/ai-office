import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { access, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { limit, redact, singleLine } from '../shared/tool-summary';
import { isMeetingEmployee, type MeetingEmployee, type ProjectOption, type ResumeResult, type Session } from '../shared/types';
import { buildOsascript, createResumeDeduper, resolveCliPath, SCREEN, shellQuote, validateResumeCwd } from './sessions';
import { resolveOfficePath } from '../shared/office-paths';

const execFileAsync = promisify(execFile);
const unavailableProject = '請重新開啟交辦面板並選擇專案';
const skipped = '已略過';
const opened = '已在終端機開啟';
const invalidPath = /[\p{Cc}\u2028\u2029]/u;
const MAX_PROJECTS = 60;

export function resolveProjectsRoot(env = process.env): string {
  return resolveOfficePath('projects', env);
}

type Project = { cwd: string; name: string; label: string };
type AssignmentSessions = ReadonlyArray<Pick<Session, 'cwd' | 'lastActivityMs'>>;

export function assignmentText(value: unknown, stripControls = false): string {
  const error = '待辦內容必須是 500 字以內的非空白單行文字';
  if (typeof value !== 'string' || /[\r\n\v\f\u0085\u2028\u2029]/u.test(value)) throw new Error(error);
  const text = stripControls ? value.replace(/\p{Cc}/gu, '') : value;
  if (!text.trim() || Array.from(text).length > 500 || /\p{Cc}/u.test(text)) throw new Error(error);
  return text;
}

/**
 * Opens a new conversation whose process does not die with the Terminal window: Claude runs as a background
 * session (`claude --bg`) that Terminal only views, Codex runs inside a detached `screen` that Terminal attaches to.
 * The prompt stays a single argv element through both shell parses.
 */
/** Readable session name for an assigned to-do, so it is recognisable in the office and in `claude agents`. */
export function conversationTitle(text: string): string {
  return `交辦：${limit(redact(singleLine(assignmentText(text, true))), 24)}`;
}

export function buildConversationCommand(
  kind: MeetingEmployee, cliPath: string, cwd: string, text: string, screen = SCREEN,
): string {
  if (!isAbsolute(cliPath) || !isAbsolute(cwd) || invalidPath.test(cliPath) || invalidPath.test(cwd)) {
    throw new Error('啟動路徑格式不符');
  }
  // No to-do: just open the AI interactively in the folder (its session file appears after the first message).
  if (text === '') return `/bin/zsh -f -c ${['cd -- "$1" || exit 1\nexec "$2"', 'ai-office', cwd, cliPath].map(shellQuote).join(' ')}`;
  const prompt = assignmentText(text, true);
  const title = conversationTitle(prompt);
  // Screen session names are ASCII only; the folder name keeps them recognisable in `screen -ls`.
  const label = basename(cwd).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 20) || 'codex';
  const script = kind === 'claude' ? [
    'cd -- "$1" || exit 1',
    // If the background start fails (e.g. untrusted workspace) stop here and keep the message visible.
    'out=$("$2" --bg --name "$5" -- "$3" 2>&1) || { print -r -- "$out"; echo "背景啟動失敗，請在此資料夾先用 claude 開啟一次並信任工作區。"; read -k 1; exit 1; }',
    'print -r -- "$out"',
    'job=$(print -r -- "$out" | sed -n \'s/^[[:space:]]*claude attach \\([0-9a-f]\\{8\\}\\).*/\\1/p\' | head -1)',
    '[[ "$job" =~ ^[0-9a-f]{8}$ ]] || { echo "找不到對應的背景工作。"; read -k 1; exit 1; }',
    'echo "（關閉此視窗不會中止；之後可用 claude attach $job 回來）"',
    'exec "$2" attach "$job"',
  ] : [
    'cd -- "$1" || exit 1',
    'name="ai-office-$5-$(date +%H%M%S)-$$"',
    '"$4" -dmS "$name" "$2" -- "$3" || { echo "無法啟動 Codex。"; read -k 1; exit 1; }',
    'echo "（關閉此視窗不會中止；之後可用 screen -x $name 回來）"',
    '"$4" -x "$name" || { echo "Codex 已結束或無法開啟。"; read -k 1; }',
  ];
  return `/bin/zsh -f -c ${[script.join('\n'), 'ai-office', cwd, cliPath, prompt, screen, kind === 'claude' ? title : label].map(shellQuote).join(' ')}`;
}

export async function resumeWithTodo(
  text: unknown,
  resume: () => Promise<ResumeResult>,
  copy: (value: string) => void,
  smoke: boolean,
): Promise<ResumeResult> {
  const validated = assignmentText(text);
  const result = await resume();
  if (smoke) return skipped;
  if (result !== skipped) {
    try {
      copy(validated);
    } catch {
      throw new Error('已開啟終端機，但無法複製待辦');
    }
  }
  return result;
}

export function createConversationAssignment({
  home = homedir(),
  smoke = process.env.AI_OFFICE_SMOKE === '1',
  clock = Date.now,
  resolveExecutable = (kind: MeetingEmployee) => resolveCliPath(kind, { home, stat, access }),
  execute = async (script: string) => { await execFileAsync('/usr/bin/osascript', ['-e', script]); },
  record = (_name: string, _info?: { kind: MeetingEmployee; text: string }) => {},
  // Folders whose direct subfolders are offered as projects even before any session ran there.
  projectRoots = [] as string[],
} = {}) {
  let projects = new Map<string, Project>();
  let expiresAt = 0;
  let revision = 0;
  const launchOnce = createResumeDeduper(clock);

  async function checkedCwd(projectId: string, project: Project): Promise<string> {
    const canonicalHome = await validateResumeCwd(home, home);
    const cwd = await validateResumeCwd(project.cwd, canonicalHome ?? home);
    if (projects.get(projectId) !== project || clock() >= expiresAt) throw new Error(unavailableProject);
    if (cwd !== project.cwd || invalidPath.test(cwd)) throw new Error('無法使用選擇的專案資料夾');
    return cwd;
  }

  return {
    clear() {
      projects.clear();
      revision++;
    },
    async listProjects(sessions: AssignmentSessions): Promise<ProjectOption[]> {
      const requested = ++revision;
      const seen = new Set<string>();
      const paths = [...new Set([...sessions]
        .sort((a, b) => b.lastActivityMs - a.lastActivityMs).map((session) => session.cwd))];
      const entries: Project[] = [];
      const canonicalHome = await validateResumeCwd(home, home);
      if (canonicalHome) seen.add(canonicalHome);
      for (const path of paths) {
        const cwd = await validateResumeCwd(path, home) ??
          (canonicalHome !== home && canonicalHome ? await validateResumeCwd(path, canonicalHome) : undefined);
        // Terminal receives a command line, so directory components must also be free of control characters.
        if (!cwd || seen.has(cwd) || invalidPath.test(cwd)) continue;
        seen.add(cwd);
        entries.push({ cwd, name: basename(cwd), label: basename(cwd) });
        if (entries.length === 12) break;
      }
      for (const root of projectRoots) {
        const names = await readdir(root).catch(() => [] as string[]);
        for (const name of names.sort()) {
          if (name.startsWith('.') || name.startsWith('_') || entries.length >= MAX_PROJECTS) continue;
          const cwd = await validateResumeCwd(join(root, name), home) ??
            (canonicalHome !== home && canonicalHome ? await validateResumeCwd(join(root, name), canonicalHome) : undefined);
          if (!cwd || seen.has(cwd) || invalidPath.test(cwd)) continue;
          seen.add(cwd);
          entries.push({ cwd, name: basename(cwd), label: basename(cwd) });
        }
      }
      const labels = new Map<string, number>();
      for (const entry of entries) labels.set(entry.name, (labels.get(entry.name) ?? 0) + 1);
      if (canonicalHome) entries.push({ cwd: canonicalHome, name: '家目錄', label: '家目錄' });
      const next = new Map<string, Project>();
      const usedLabels = new Set(['家目錄']);
      for (const entry of entries) {
        if (entry.cwd !== canonicalHome) {
          const base = (labels.get(entry.name) ?? 0) > 1 || entry.label === '家目錄'
            ? `${entry.name}（${basename(dirname(entry.cwd))}）` : entry.name;
          entry.label = base;
          for (let suffix = 2; usedLabels.has(entry.label); suffix++) entry.label = `${base}（${suffix}）`;
          usedLabels.add(entry.label);
        }
        next.set(randomUUID(), entry);
      }
      if (requested !== revision) throw new Error(unavailableProject);
      projects = next;
      expiresAt = clock() + 10 * 60_000;
      return [...projects].map(([projectId, { label }]) => ({ projectId, label }));
    },
    /** Registers a folder the user picked with the system dialog; it must pass the same trusted-directory checks. */
    async addProject(path: unknown): Promise<ProjectOption> {
      if (typeof path !== 'string' || !isAbsolute(path) || invalidPath.test(path)) throw new Error('無法使用選擇的專案資料夾');
      const canonicalHome = await validateResumeCwd(home, home);
      const cwd = await validateResumeCwd(path, home) ??
        (canonicalHome !== home && canonicalHome ? await validateResumeCwd(path, canonicalHome) : undefined);
      if (!cwd || invalidPath.test(cwd)) throw new Error('只能選擇家目錄或外接碟下、他人不可寫入的資料夾');
      for (const [projectId, existing] of projects) {
        if (existing.cwd === cwd && clock() < expiresAt) return { projectId, label: existing.label };
      }
      const name = cwd === canonicalHome ? '家目錄' : basename(cwd);
      const used = new Set([...projects.values()].map((entry) => entry.label));
      let label = name;
      for (let suffix = 2; used.has(label); suffix++) label = `${name}（${suffix}）`;
      const projectId = randomUUID();
      projects.set(projectId, { cwd, name, label });
      expiresAt = clock() + 10 * 60_000;
      return { projectId, label };
    },
    async startNewConversation(kind: unknown, projectId: unknown, todoText: unknown): Promise<ResumeResult> {
      if (typeof kind !== 'string' || !isMeetingEmployee(kind)) throw new Error('請選擇 Claude 或 Codex');
      const text = todoText === '' ? '' : assignmentText(todoText, true);
      const project = typeof projectId === 'string' && projects.get(projectId);
      if (!project || typeof projectId !== 'string' || clock() >= expiresAt) throw new Error(unavailableProject);
      const cwd = await checkedCwd(projectId, project);
      if (smoke) return skipped;

      const key = createHash('sha256').update(kind).update('\0').update(cwd).update('\0').update(text).digest('hex');
      return launchOnce(key, async () => {
        const cliPath = await resolveExecutable(kind).catch(() => { throw new Error('找不到 AI 執行檔'); });
        const target = await checkedCwd(projectId, project);
        try {
          await execute(buildOsascript(buildConversationCommand(kind, cliPath, target, text)));
        } catch {
          throw new Error('無法在終端機開新對話');
        }
        if (text) record(project.name, { kind, text });
        return opened;
      });
    },
  };
}
