import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';

const officePaths = {
  roster: ['AI_OFFICE_ROSTER', '辦公室/員工名冊.json'],
  status: ['AI_OFFICE_STATUS_DIR', '辦公室/狀態'],
  limits: ['AI_OFFICE_LIMITS_DIR', '辦公室/用量'],
  projects: ['AI_OFFICE_PROJECTS_ROOT', 'projects'],
} as const;

// The GUI app does not inherit shell variables, so the user may name the same keys in this file.
function fromFile(home: string, variable: string): string | undefined {
  try {
    const value = JSON.parse(readFileSync(join(home, 'ai-office', 'paths.json'), 'utf8'))?.[variable];
    return typeof value === 'string' ? value : undefined;
  } catch {
    return undefined;
  }
}

export function resolveOfficePath(kind: keyof typeof officePaths, env = process.env): string {
  const [variable, fallback] = officePaths[kind];
  const home = env.HOME || homedir();
  const configured = env[variable] || fromFile(home, variable);
  if (!configured) return join(home, 'ai-office', fallback);
  if (configured === '~') return home;
  // Preserve literal traversal for the hook's directory validation.
  const path = configured.startsWith('~/') ? home + configured.slice(1) : configured;
  if (kind === 'status' || kind === 'limits') {
    return isAbsolute(path) ? path : home + '/' + path;
  }
  return resolve(path);
}
