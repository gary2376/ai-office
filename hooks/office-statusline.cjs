"use strict";

// src/hooks/office-statusline.ts
var import_node_child_process = require("node:child_process");
var import_node_fs3 = require("node:fs");
var import_node_path3 = require("node:path");

// src/shared/tool-summary.ts
function record(value) {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return value;
  }
}
function parseObject(json) {
  try {
    return record(JSON.parse(json));
  } catch {
    return void 0;
  }
}

// src/shared/limits.ts
function window(percent, resets) {
  if (typeof percent !== "number" || !Number.isFinite(percent) || percent < 0 || percent > 1e3) return;
  if (typeof resets !== "number" || !Number.isFinite(resets) || resets <= 0) return;
  return { usedPercent: Math.min(100, percent), resetsAt: resets > 1e12 ? resets : resets * 1e3 };
}
function limits(observedAt, fiveHour, weekly) {
  return fiveHour || weekly ? { observedAt, ...fiveHour && { fiveHour }, ...weekly && { weekly } } : void 0;
}
function parseClaudeRateLimits(input, observedAt) {
  const rates = record(record(input)?.rate_limits);
  const five = record(rates?.five_hour);
  const seven = record(rates?.seven_day);
  return limits(observedAt, window(five?.used_percentage, five?.resets_at), window(seven?.used_percentage, seven?.resets_at));
}

// src/shared/office-paths.ts
var import_node_fs = require("node:fs");
var import_node_os = require("node:os");
var import_node_path = require("node:path");
var officePaths = {
  roster: ["AI_OFFICE_ROSTER", "\u8FA6\u516C\u5BA4/\u54E1\u5DE5\u540D\u518A.json"],
  status: ["AI_OFFICE_STATUS_DIR", "\u8FA6\u516C\u5BA4/\u72C0\u614B"],
  limits: ["AI_OFFICE_LIMITS_DIR", "\u8FA6\u516C\u5BA4/\u7528\u91CF"],
  projects: ["AI_OFFICE_PROJECTS_ROOT", "projects"]
};
function fromFile(home, variable) {
  try {
    const value = JSON.parse((0, import_node_fs.readFileSync)((0, import_node_path.join)(home, "ai-office", "paths.json"), "utf8"))?.[variable];
    return typeof value === "string" ? value : void 0;
  } catch {
    return void 0;
  }
}
function resolveOfficePath(kind, env = process.env) {
  const [variable, fallback] = officePaths[kind];
  const home = env.HOME || (0, import_node_os.homedir)();
  const configured = env[variable] || fromFile(home, variable);
  if (!configured) return (0, import_node_path.join)(home, "ai-office", fallback);
  if (configured === "~") return home;
  const path = configured.startsWith("~/") ? home + configured.slice(1) : configured;
  if (kind === "status" || kind === "limits") {
    return (0, import_node_path.isAbsolute)(path) ? path : home + "/" + path;
  }
  return (0, import_node_path.resolve)(path);
}

// src/hooks/status-writer.ts
var import_node_crypto = require("node:crypto");
var import_node_fs2 = require("node:fs");
var import_node_path2 = require("node:path");

// src/shared/waiting.ts
var STATUS_HARD_LIMIT_MS = 24 * 60 * 6e4;

// src/hooks/status-writer.ts
var INPUT_BYTES = 1024 * 1024;
var TITLE_TAIL_BYTES = 256 * 1024;
var STATUS_BYTES = 64 * 1024;
function readBytes(fd, start, length) {
  const buffer = Buffer.alloc(length);
  let read = 0;
  while (read < buffer.length) {
    const count = (0, import_node_fs2.readSync)(fd, buffer, read, buffer.length - read, start + read);
    if (!count) break;
    read += count;
  }
  return buffer.subarray(0, read);
}
function readFilePart(file, maxBytes, tail = false, validateFirstRow) {
  const fd = (0, import_node_fs2.openSync)(file, import_node_fs2.constants.O_RDONLY | import_node_fs2.constants.O_NONBLOCK | import_node_fs2.constants.O_NOFOLLOW);
  try {
    const stats = (0, import_node_fs2.fstatSync)(fd);
    if (!stats.isFile() || !tail && stats.size > maxBytes) return "";
    if (validateFirstRow) {
      const head = readBytes(fd, 0, Math.min(stats.size, maxBytes));
      const newline2 = head.indexOf(10);
      if (newline2 < 0 || !validateFirstRow(parseObject(head.subarray(0, newline2).toString("utf8")))) return "";
    }
    const start = tail ? Math.max(0, stats.size - maxBytes) : 0;
    const bytes = readBytes(fd, start, Math.min(stats.size, maxBytes));
    if (!start) return bytes.toString("utf8");
    const newline = bytes.indexOf(10);
    return newline < 0 ? "" : bytes.subarray(newline + 1).toString("utf8");
  } finally {
    (0, import_node_fs2.closeSync)(fd);
  }
}
function writeStatus(path, json, canReplace = () => true) {
  const temporary = (0, import_node_path2.join)((0, import_node_path2.dirname)(path), "." + (0, import_node_crypto.randomUUID)() + ".tmp");
  try {
    (0, import_node_fs2.writeFileSync)(temporary, json, { flag: "wx", mode: 384 });
    if (!canReplace()) return false;
    (0, import_node_fs2.renameSync)(temporary, path);
    return true;
  } finally {
    try {
      (0, import_node_fs2.unlinkSync)(temporary);
    } catch {
    }
  }
}
function statusRoot(path) {
  if (!path || path.split(process.platform === "win32" ? /[\\/]/ : "/").includes("..")) return;
  const literal = (0, import_node_path2.resolve)(path);
  const alias = process.platform === "darwin" ? /^\/(?:tmp|var)(?=\/|$)/.exec(literal)?.[0] : void 0;
  const anchor = alias ?? (0, import_node_path2.parse)(literal).root;
  let directory = alias ? "/private" + alias : anchor;
  const remainder = literal.slice(anchor.length);
  if (alias && import_node_fs2.realpathSync.native(alias) !== directory) return;
  for (const part of remainder.split(import_node_path2.sep).filter(Boolean)) {
    directory = (0, import_node_path2.join)(directory, part);
    if (!(0, import_node_fs2.lstatSync)(directory).isDirectory()) return;
  }
  const expected = (0, import_node_path2.resolve)(directory);
  const actual = import_node_fs2.realpathSync.native(path);
  if (actual === expected) return actual;
}

// src/hooks/office-statusline.ts
var INPUT_BYTES2 = 1024 * 1024;
var REWRITE_MS = 6e4;
async function readAll() {
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > INPUT_BYTES2) break;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}
function saveLimits(raw) {
  try {
    const limits2 = parseClaudeRateLimits(parseObject(raw.toString("utf8")), Date.now());
    if (!limits2) return;
    const directory = resolveOfficePath("limits");
    const parent = statusRoot((0, import_node_path3.dirname)(directory));
    if (!parent) return;
    const name = (0, import_node_path3.basename)(directory);
    if (name === "..") return;
    const target = (0, import_node_path3.join)(parent, name);
    try {
      (0, import_node_fs3.mkdirSync)(target, { mode: 448 });
    } catch {
    }
    if (!statusRoot(target)) return;
    const file = (0, import_node_path3.join)(target, "claude-limits.json");
    const body = JSON.stringify(limits2);
    try {
      if (!(0, import_node_fs3.lstatSync)(file).isFile()) return;
      const previous = JSON.parse(readFilePart(file, 4096));
      const same = JSON.stringify({ ...previous, observedAt: 0 }) === JSON.stringify({ ...limits2, observedAt: 0 });
      if (same && Date.now() - (0, import_node_fs3.statSync)(file).mtimeMs < REWRITE_MS) return;
    } catch {
    }
    writeStatus(file, body);
  } catch {
  }
}
async function main() {
  const [command, ...args] = process.argv.slice(2);
  const input = await readAll();
  saveLimits(input);
  if (!command) return;
  const child = (0, import_node_child_process.spawn)(command, args, { stdio: ["pipe", "inherit", "inherit"] });
  child.on("error", () => process.exit(1));
  child.on("exit", (code) => process.exit(code ?? 1));
  child.stdin.on("error", () => void 0);
  child.stdin.end(input);
}
void main();
