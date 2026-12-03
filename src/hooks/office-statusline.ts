import { spawn } from 'node:child_process';
import { lstatSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { parseClaudeRateLimits } from '../shared/limits';
import { resolveOfficePath } from '../shared/office-paths';
import { parseObject } from '../shared/tool-summary';
import { readFilePart, statusRoot, writeStatus } from './status-writer';

const INPUT_BYTES = 1024 * 1024;
const REWRITE_MS = 60_000;

async function readAll(): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > INPUT_BYTES) break;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

/** Save Claude's rate-limit numbers (nothing else) for the office app; failures are silent. */
function saveLimits(raw: Buffer): void {
  try {
    const limits = parseClaudeRateLimits(parseObject(raw.toString('utf8')), Date.now());
    if (!limits) return;
    const directory = resolveOfficePath('limits');
    const parent = statusRoot(dirname(directory));
    if (!parent) return;
    const name = basename(directory);
    if (name === '..') return;
    const target = join(parent, name);
    try { mkdirSync(target, { mode: 0o700 }); } catch { /* Already exists. */ }
    if (!statusRoot(target)) return;
    const file = join(target, 'claude-limits.json');
    const body = JSON.stringify(limits);
    try {
      if (!lstatSync(file).isFile()) return;
      const previous = JSON.parse(readFilePart(file, 4096));
      const same = JSON.stringify({ ...previous, observedAt: 0 }) === JSON.stringify({ ...limits, observedAt: 0 });
      if (same && Date.now() - statSync(file).mtimeMs < REWRITE_MS) return;
    } catch { /* No previous file. */ }
    writeStatus(file, body);
  } catch {
    // The original status line must never be blocked by this bridge.
  }
}

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
  const input = await readAll();
  saveLimits(input);
  if (!command) return;
  const child = spawn(command, args, { stdio: ['pipe', 'inherit', 'inherit'] });
  child.on('error', () => process.exit(1));
  child.on('exit', (code) => process.exit(code ?? 1));
  child.stdin.on('error', () => undefined);
  child.stdin.end(input);
}

void main();
