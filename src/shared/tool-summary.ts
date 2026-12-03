import { basename } from 'node:path';

export function record(value: unknown): Record<string, unknown> | undefined {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
}

export function parseObject(json: string) {
  try {
    return record(JSON.parse(json));
  } catch {
    return undefined;
  }
}

export function singleLine(text: string): string {
  return text.replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, ' ').trim();
}

export function redact(text: string): string {
  return text
    .replace(/-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z0-9]+ )*PRIVATE KEY-----|$)/g, '***')
    .replace(/\b([a-z][a-z0-9+.-]{0,31}:\/\/)[^\s/?#<>"']+@/gi, '$1***@')
    .replace(/\b(?:gh[pousr]_[a-z0-9]{36,}|github_pat_[a-z0-9_]{20,})/gi, '***')
    .replace(/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, '***')
    .replace(/\b(?:xox[abcdoprs]-|xapp-)[a-z0-9-]+/gi, '***')
    .replace(/\b(?:AIza[a-z0-9_-]{35}|ya29\.[a-z0-9_-]+|GOCSPX-[a-z0-9_-]+)/gi, '***')
    .replace(/(?<![\w-])eyJ[a-z0-9_-]*\.[a-z0-9_-]+\.[a-z0-9_-]*/gi, '***')
    // Hide the entire suffix of generic credential labels, including quoted or multi-word values.
    .replace(/(sk-|token|password|secret|Bearer\s+)[\s\S]*/iu, '$1***');
}

export function limit(text: string, max: number): string {
  const chars = Array.from(text);
  if (chars.length <= max) return text;
  const prefix = chars.slice(0, max - 1).join('');
  // Keep the redaction marker intact if the length limit cuts through it.
  return prefix.replace(/\*{1,2}$/, '') + '…';
}

const wrappers = new Set(['cd', 'export', 'env', 'sudo']);
const shellWord = /^[A-Za-z0-9_][A-Za-z0-9:_.+-]*$/;
const shellPath = /^[A-Za-z0-9:_.+/-]+$/;

function summarizeCommand(command: string): string {
  const label = '執行指令';
  // Keep quotes and escapes attached to their token so they cannot expose an argument.
  const tokens = command.trim().match(/&&|\|\||\r\n|[;&|\r\n]|(?:'[^']*'|"(?:\\[\s\S]|[^"\\])*"|\\(?:\r\n|[\s\S])|[^\s'";&|\\])+(?=[\s;&|]|$)|[^\s;&|]+/g) ?? [];
  let index = 0;
  while (index < tokens.length) {
    const token = tokens[index++];
    if (!shellPath.test(token)) break;
    const program = basename(token);
    if (program === 'cd' || program === 'export') {
      // Their operands belong to the wrapper. Resume only at a command boundary.
      while (index < tokens.length && !/^(?:&&|;|\r?\n|\r)$/.test(tokens[index])) {
        if (!/^[A-Za-z0-9:_.+\/=-]+$/.test(tokens[index++])) return label;
      }
      index++;
      continue;
    }
    if (program === 'env') {
      while (/^[A-Za-z_][A-Za-z0-9_]*=[A-Za-z0-9:_.+/=-]*$/.test(tokens[index] ?? '')) index++;
    }
    if (wrappers.has(program)) continue;
    if (!shellWord.test(program)) break;
    const subcommand = tokens[index] ?? '';
    const suffix = /^[A-Za-z0-9:_][A-Za-z0-9:_-]{0,19}$/.test(subcommand) ? ' ' + subcommand : '';
    return limit(redact(label + '：' + program + suffix), 40);
  }
  return label;
}

export function summarizeToolUse(name: unknown, input: unknown): string | null {
  if (typeof name !== 'string' || !name.trim()) return null;
  const args = typeof input === 'string' ? parseObject(input) : record(input);
  switch (name.toLowerCase()) {
    case 'edit':
    case 'write':
    case 'multiedit': {
      const path = args?.file_path;
      if (typeof path !== 'string' || !path.trim()) return null;
      const file = redact(singleLine(basename(path.replaceAll('\\', '/'))));
      return file ? limit('編輯 ' + file, 60) : null;
    }
    case 'bash':
    case 'shell':
    case 'shell_command':
    case 'exec_command':
    case 'functions.exec_command':
    case 'terminal.exec': {
      const command = args?.command ?? args?.cmd;
      if (typeof command !== 'string' || !command.trim()) return null;
      return summarizeCommand(command);
    }
    case 'exec':
      // Codex 的自訂工具 exec 的輸入是任意程式碼，不引用內容。
      return '執行工具';
    case 'read':
      return '讀取';
    case 'grep':
    case 'glob':
      return '搜尋';
    default:
      return limit('使用 ' + redact(singleLine(name)), 60);
  }
}
