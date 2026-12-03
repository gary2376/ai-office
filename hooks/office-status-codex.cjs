"use strict";

// src/hooks/office-status-codex.ts
var import_node_os2 = require("node:os");
var import_node_path4 = require("node:path");

// src/shared/tool-summary.ts
var import_node_path = require("node:path");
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
function singleLine(text) {
  return text.replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, " ").trim();
}
function redact(text) {
  return text.replace(/-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z0-9]+ )*PRIVATE KEY-----|$)/g, "***").replace(/\b([a-z][a-z0-9+.-]{0,31}:\/\/)[^\s/?#<>"']+@/gi, "$1***@").replace(/\b(?:gh[pousr]_[a-z0-9]{36,}|github_pat_[a-z0-9_]{20,})/gi, "***").replace(/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, "***").replace(/\b(?:xox[abcdoprs]-|xapp-)[a-z0-9-]+/gi, "***").replace(/\b(?:AIza[a-z0-9_-]{35}|ya29\.[a-z0-9_-]+|GOCSPX-[a-z0-9_-]+)/gi, "***").replace(/(?<![\w-])eyJ[a-z0-9_-]*\.[a-z0-9_-]+\.[a-z0-9_-]*/gi, "***").replace(/(sk-|token|password|secret|Bearer\s+)[\s\S]*/iu, "$1***");
}
function limit(text, max) {
  const chars = Array.from(text);
  if (chars.length <= max) return text;
  const prefix = chars.slice(0, max - 1).join("");
  return prefix.replace(/\*{1,2}$/, "") + "\u2026";
}
var wrappers = /* @__PURE__ */ new Set(["cd", "export", "env", "sudo"]);
var shellWord = /^[A-Za-z0-9_][A-Za-z0-9:_.+-]*$/;
var shellPath = /^[A-Za-z0-9:_.+/-]+$/;
function summarizeCommand(command) {
  const label = "\u57F7\u884C\u6307\u4EE4";
  const tokens = command.trim().match(/&&|\|\||\r\n|[;&|\r\n]|(?:'[^']*'|"(?:\\[\s\S]|[^"\\])*"|\\(?:\r\n|[\s\S])|[^\s'";&|\\])+(?=[\s;&|]|$)|[^\s;&|]+/g) ?? [];
  let index = 0;
  while (index < tokens.length) {
    const token = tokens[index++];
    if (!shellPath.test(token)) break;
    const program = (0, import_node_path.basename)(token);
    if (program === "cd" || program === "export") {
      while (index < tokens.length && !/^(?:&&|;|\r?\n|\r)$/.test(tokens[index])) {
        if (!/^[A-Za-z0-9:_.+\/=-]+$/.test(tokens[index++])) return label;
      }
      index++;
      continue;
    }
    if (program === "env") {
      while (/^[A-Za-z_][A-Za-z0-9_]*=[A-Za-z0-9:_.+/=-]*$/.test(tokens[index] ?? "")) index++;
    }
    if (wrappers.has(program)) continue;
    if (!shellWord.test(program)) break;
    const subcommand = tokens[index] ?? "";
    const suffix = /^[A-Za-z0-9:_][A-Za-z0-9:_-]{0,19}$/.test(subcommand) ? " " + subcommand : "";
    return limit(redact(label + "\uFF1A" + program + suffix), 40);
  }
  return label;
}
function summarizeToolUse(name, input) {
  if (typeof name !== "string" || !name.trim()) return null;
  const args = typeof input === "string" ? parseObject(input) : record(input);
  switch (name.toLowerCase()) {
    case "edit":
    case "write":
    case "multiedit": {
      const path = args?.file_path;
      if (typeof path !== "string" || !path.trim()) return null;
      const file = redact(singleLine((0, import_node_path.basename)(path.replaceAll("\\", "/"))));
      return file ? limit("\u7DE8\u8F2F " + file, 60) : null;
    }
    case "bash":
    case "shell":
    case "shell_command":
    case "exec_command":
    case "functions.exec_command":
    case "terminal.exec": {
      const command = args?.command ?? args?.cmd;
      if (typeof command !== "string" || !command.trim()) return null;
      return summarizeCommand(command);
    }
    case "exec":
      return "\u57F7\u884C\u5DE5\u5177";
    case "read":
      return "\u8B80\u53D6";
    case "grep":
    case "glob":
      return "\u641C\u5C0B";
    default:
      return limit("\u4F7F\u7528 " + redact(singleLine(name)), 60);
  }
}

// src/shared/waiting.ts
var waitingAction = {
  permission: "\u7B49\u4F60\u5141\u8A31",
  question: "\u7B49\u4F60\u56DE\u8986",
  idle: "\u7B49\u4F60\u4E0B\u4E00\u6B65"
};
var STATUS_HARD_LIMIT_MS = 24 * 60 * 6e4;
function statusLifetimeMs(state) {
  return isPersistentStatus(state) ? STATUS_HARD_LIMIT_MS : 6e4;
}
function isPersistentStatus(state) {
  return state === "waiting" || state === "done" || state === "overloaded";
}

// src/shared/quota.ts
var quotaAction = "\u6211\u8981\u904E\u52DE\u4E86";
function latestCodexTurn(rows, now) {
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i];
    const payload = record(row.payload);
    const id = typeof payload?.turn_id === "string" ? payload.turn_id : void 0;
    if (row.type === "turn_context" || row.type === "event_msg" && payload?.type === "task_started") {
      return { id };
    }
    if (row.type === "event_msg" && payload?.type === "user_message" || row.type === "response_item" && payload?.type === "message" && payload.role === "user") return {};
    if (row.type !== "event_msg" || payload?.type !== "task_complete") continue;
    const code = record(payload.error)?.codex_error_info;
    const at = typeof row.timestamp === "string" ? Date.parse(row.timestamp) : NaN;
    if ((code === "usage_limit_exceeded" || code === "rate_limit_exceeded") && at <= now && now - at <= statusLifetimeMs("overloaded")) return { id, quotaAt: at };
    return { id };
  }
  return {};
}

// src/shared/office-paths.ts
var import_node_fs = require("node:fs");
var import_node_os = require("node:os");
var import_node_path2 = require("node:path");
var officePaths = {
  roster: ["AI_OFFICE_ROSTER", "\u8FA6\u516C\u5BA4/\u54E1\u5DE5\u540D\u518A.json"],
  status: ["AI_OFFICE_STATUS_DIR", "\u8FA6\u516C\u5BA4/\u72C0\u614B"],
  limits: ["AI_OFFICE_LIMITS_DIR", "\u8FA6\u516C\u5BA4/\u7528\u91CF"],
  projects: ["AI_OFFICE_PROJECTS_ROOT", "projects"]
};
function fromFile(home2, variable) {
  try {
    const value = JSON.parse((0, import_node_fs.readFileSync)((0, import_node_path2.join)(home2, "ai-office", "paths.json"), "utf8"))?.[variable];
    return typeof value === "string" ? value : void 0;
  } catch {
    return void 0;
  }
}
function resolveOfficePath(kind, env = process.env) {
  const [variable, fallback] = officePaths[kind];
  const home2 = env.HOME || (0, import_node_os.homedir)();
  const configured = env[variable] || fromFile(home2, variable);
  if (!configured) return (0, import_node_path2.join)(home2, "ai-office", fallback);
  if (configured === "~") return home2;
  const path = configured.startsWith("~/") ? home2 + configured.slice(1) : configured;
  if (kind === "status" || kind === "limits") {
    return (0, import_node_path2.isAbsolute)(path) ? path : home2 + "/" + path;
  }
  return (0, import_node_path2.resolve)(path);
}

// src/hooks/status-writer.ts
var import_node_crypto = require("node:crypto");
var import_node_fs2 = require("node:fs");
var import_node_path3 = require("node:path");
var INPUT_BYTES = 1024 * 1024;
var TITLE_TAIL_BYTES = 256 * 1024;
var STATUS_BYTES = 64 * 1024;
var SESSION_ID = /^[A-Za-z0-9_-]{1,80}$/;
var SESSION_FILE = /^([A-Za-z0-9_-]{1,80})\.json$/;
async function readInput() {
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > INPUT_BYTES) return;
    chunks.push(chunk);
  }
  return parseObject(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, size)));
}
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
function transcriptFile(path, roots, filename) {
  if (typeof path !== "string" || !(0, import_node_path3.isAbsolute)(path) || (0, import_node_path3.basename)(path) !== filename) return;
  const directory = statusRoot((0, import_node_path3.dirname)(path));
  if (!directory) return;
  for (const root of roots) {
    try {
      const canonical = statusRoot(root);
      if (!canonical) continue;
      const child = (0, import_node_path3.relative)(canonical, directory);
      if (child === ".." || child.startsWith(".." + import_node_path3.sep) || (0, import_node_path3.isAbsolute)(child)) continue;
      return (0, import_node_path3.join)(directory, filename);
    } catch {
    }
  }
}
function savedTitle(path) {
  try {
    const title = parseObject(readFilePart(path, STATUS_BYTES))?.\u540D\u7A31;
    if (typeof title === "string") return title;
  } catch {
  }
}
function writeStatus(path, json, canReplace = () => true) {
  const temporary = (0, import_node_path3.join)((0, import_node_path3.dirname)(path), "." + (0, import_node_crypto.randomUUID)() + ".tmp");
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
  const literal = (0, import_node_path3.resolve)(path);
  const alias = process.platform === "darwin" ? /^\/(?:tmp|var)(?=\/|$)/.exec(literal)?.[0] : void 0;
  const anchor = alias ?? (0, import_node_path3.parse)(literal).root;
  let directory = alias ? "/private" + alias : anchor;
  const remainder = literal.slice(anchor.length);
  if (alias && import_node_fs2.realpathSync.native(alias) !== directory) return;
  for (const part of remainder.split(import_node_path3.sep).filter(Boolean)) {
    directory = (0, import_node_path3.join)(directory, part);
    if (!(0, import_node_fs2.lstatSync)(directory).isDirectory()) return;
  }
  const expected = (0, import_node_path3.resolve)(directory);
  const actual = import_node_fs2.realpathSync.native(path);
  if (actual === expected) return actual;
}
function cleanSessions(path, now, employee) {
  const deadline = performance.now() + 50;
  const dir = (0, import_node_fs2.opendirSync)(path);
  try {
    let deleted = 0;
    while (deleted < 20 && performance.now() < deadline) {
      const entry = dir.readSync();
      if (!entry) break;
      const match = SESSION_FILE.exec(entry.name);
      if (!entry.isFile() || !match) continue;
      const file = (0, import_node_path3.join)(path, entry.name);
      try {
        const stats = (0, import_node_fs2.lstatSync)(file);
        if (!stats.isFile()) continue;
        const status = parseObject(readFilePart(file, STATUS_BYTES));
        if (status?.session !== match[1]) continue;
        const retained = employee === "codex" && status.\u72C0\u614B === "working" || status.\u72C0\u614B === "idle" && typeof status.acknowledgedDoneAt === "string";
        const retentionMs = retained ? STATUS_HARD_LIMIT_MS : 6e5;
        if (isPersistentStatus(status.\u72C0\u614B) ? isCurrentStatus(status, now) : now - stats.mtimeMs <= retentionMs) continue;
        const current = (0, import_node_fs2.lstatSync)(file);
        if (current.dev !== stats.dev || current.ino !== stats.ino || current.mtimeMs !== stats.mtimeMs || current.ctimeMs !== stats.ctimeMs) continue;
        (0, import_node_fs2.unlinkSync)(file);
        deleted++;
      } catch {
      }
    }
  } finally {
    dir.closeSync();
  }
}
function isCurrentStatus(status, now) {
  if (!isPersistentStatus(status?.\u72C0\u614B) || typeof status?.\u66F4\u65B0\u6642\u9593 !== "string") return false;
  const updated = Date.parse(status.\u66F4\u65B0\u6642\u9593);
  return updated <= now && now - updated <= statusLifetimeMs(status.\u72C0\u614B);
}
function readStatusText(file) {
  try {
    return readFilePart(file, STATUS_BYTES);
  } catch {
  }
}
function recentAcknowledgment(status, now) {
  const at = status?.acknowledgedDoneAt;
  if (typeof at !== "string") return;
  const timestamp = Date.parse(at);
  if (!(timestamp <= now && now - timestamp <= STATUS_HARD_LIMIT_MS)) return;
  const id = status?.acknowledgedTurnId ?? (status?.\u72C0\u614B === "idle" ? status.turnId : void 0);
  if (typeof id === "string" && SESSION_ID.test(id)) {
    return { acknowledgedDoneAt: at, acknowledgedTurnId: id };
  }
}
function reportStatus(employee, session, report, preserve = void 0) {
  const configuredRoot = resolveOfficePath("status");
  const root = statusRoot(configuredRoot);
  if (!root) return;
  const expectedSessions = (0, import_node_path3.join)(root, employee);
  if (employee === "claude") {
    try {
      (0, import_node_fs2.mkdirSync)(expectedSessions, { mode: 448 });
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
  }
  if (!(0, import_node_fs2.lstatSync)(expectedSessions).isDirectory()) return;
  const sessions = import_node_fs2.realpathSync.native((0, import_node_path3.join)(configuredRoot, employee));
  if (sessions !== expectedSessions || import_node_fs2.realpathSync.native((0, import_node_path3.dirname)(sessions)) !== root) return;
  const file = (0, import_node_path3.join)(sessions, session + ".json");
  const latest = (0, import_node_path3.join)(root, employee + ".json");
  const now = Date.now();
  if (report.state === "ended") {
    try {
      (0, import_node_fs2.unlinkSync)(file);
    } catch {
    }
    try {
      const previous = (0, import_node_fs2.lstatSync)(latest);
      if (previous.isFile() && parseObject(readFilePart(latest, STATUS_BYTES))?.session === session) {
        const current = (0, import_node_fs2.lstatSync)(latest);
        if (current.dev === previous.dev && current.ino === previous.ino && current.mtimeMs === previous.mtimeMs && current.ctimeMs === previous.ctimeMs) (0, import_node_fs2.unlinkSync)(latest);
      }
    } catch {
    }
  } else {
    for (let attempt = 0; attempt < 3; attempt++) {
      const previous = readStatusText(file);
      const parsed = previous ? parseObject(previous) : void 0;
      const existing = parsed?.session === session || employee === "claude" && parsed?.session === void 0 ? parsed : void 0;
      const acknowledgment = recentAcknowledgment(existing, now);
      if (report.at !== void 0 && typeof existing?.\u66F4\u65B0\u6642\u9593 === "string" && Date.parse(existing.\u66F4\u65B0\u6642\u9593) > report.at) break;
      if (report.turnId !== void 0 && (report.turnId === acknowledgment?.acknowledgedTurnId || report.state === "done" && existing?.\u72C0\u614B === "done" && report.turnId === existing.turnId)) break;
      const preserveState = existing?.\u72C0\u614B === "overloaded" || preserve !== "wait" && existing?.\u72C0\u614B === "waiting" || preserve === "pre-tool" && existing?.\u72C0\u614B === "done";
      if (preserve && preserveState && isCurrentStatus(existing, now)) break;
      const status = {
        \u72C0\u614B: report.state,
        \u6B63\u5728\u505A\u4EC0\u9EBC: report.state === "waiting" ? waitingAction[report.reason] : limit(redact(singleLine(report.action)), 60),
        ...report.state === "waiting" ? { \u7B49\u5F85\u539F\u56E0: report.reason } : {},
        \u5C08\u6848: typeof report.cwd === "string" ? (0, import_node_path3.basename)(report.cwd) : "",
        \u540D\u7A31: report.title(file),
        session,
        ...report.turnId ? { turnId: report.turnId } : {},
        ...acknowledgment,
        \u66F4\u65B0\u6642\u9593: new Date(report.at ?? now).toISOString()
      };
      let json = JSON.stringify(status);
      if (Buffer.byteLength(json) > STATUS_BYTES) {
        json = JSON.stringify({ ...status, \u540D\u7A31: void 0 });
        if (Buffer.byteLength(json) > STATUS_BYTES) break;
      }
      if (!writeStatus(file, json, () => readStatusText(file) === previous)) continue;
      writeStatus(latest, json);
      break;
    }
  }
  cleanSessions(sessions, now, employee);
}

// src/hooks/office-status-codex.ts
var home = process.env.CODEX_HOME || (0, import_node_path4.join)((0, import_node_os2.homedir)(), ".codex");
function threadTitle(session) {
  try {
    const deadline = performance.now() + 50;
    const directory = statusRoot(home);
    if (!directory) return;
    const lines = readFilePart((0, import_node_path4.join)(directory, "session_index.jsonl"), TITLE_TAIL_BYTES, true).split("\n");
    for (let i = lines.length - 1; i >= 0 && performance.now() < deadline; i--) {
      const row = parseObject(lines[i]);
      if (row?.id === session && typeof row.thread_name === "string") return row.thread_name;
    }
  } catch {
  }
}
function rolloutTurn(path, session) {
  if (typeof path !== "string") return;
  const filename = (0, import_node_path4.basename)(path);
  const id = /^rollout-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-(.+)\.jsonl$/.exec(filename)?.[1];
  if (id !== session) return;
  try {
    const file = transcriptFile(path, [(0, import_node_path4.join)(home, "sessions"), (0, import_node_path4.join)(home, "archived_sessions")], filename);
    if (!file) return;
    const rows = readFilePart(
      file,
      TITLE_TAIL_BYTES,
      true,
      (row) => row?.type === "session_meta" && record(row.payload)?.id === session
    ).split("\n").map(parseObject).filter((row) => row != null);
    return latestCodexTurn(rows, Date.now());
  } catch {
  }
}
async function main() {
  try {
    if (process.argv.length !== 2) return;
    const input = await readInput();
    if (!input) return;
    const session = input.session_id;
    if (typeof session !== "string" || !SESSION_ID.test(session)) return;
    const event = input.hook_event_name;
    const modelFailure = event === "PostModelRequest";
    if (modelFailure && (input.status !== "failed" || typeof input.error !== "string" || !input.error || typeof input.turn_id !== "string" || !SESSION_ID.test(input.turn_id))) return;
    const startsWork = event === "SessionStart" || event === "UserPromptSubmit";
    const stops = event === "Stop";
    const interrupted = event === "Interrupt";
    const rollout = stops || modelFailure ? rolloutTurn(input.transcript_path, session) : void 0;
    const candidate = input.turn_id ?? rollout?.id;
    const turnId = (stops || modelFailure) && typeof candidate === "string" && SESSION_ID.test(candidate) ? candidate : void 0;
    const quotaAt = turnId === void 0 || rollout?.id === turnId ? rollout?.quotaAt : void 0;
    if (modelFailure && quotaAt === void 0) return;
    if (event === "SessionEnd") {
      reportStatus("codex", session, { state: "ended" });
      return;
    }
    if (event === "PermissionRequest") {
      reportStatus("codex", session, {
        state: "waiting",
        reason: "permission",
        cwd: input.cwd,
        title: (file) => savedTitle(file) ?? threadTitle(session)
      }, "wait");
      return;
    }
    let action;
    if (startsWork) action = "\u958B\u59CB\u8655\u7406\u4EFB\u52D9";
    else if (event === "PreToolUse" || event === "PostToolUse") {
      action = summarizeToolUse(input.tool_name, input.tool_input) ?? "\u57F7\u884C\u5DE5\u5177";
    } else if (interrupted) action = "\u5DF2\u4E2D\u65B7";
    else if (quotaAt !== void 0) action = quotaAction;
    else if (stops) action = "\u5B8C\u6210\u4E86\uFF0C\u7B49\u4F60\u4E0B\u4E00\u6B65";
    else return;
    reportStatus("codex", session, {
      state: quotaAt !== void 0 ? "overloaded" : interrupted ? "idle" : stops ? "done" : "working",
      at: quotaAt,
      turnId,
      action,
      cwd: input.cwd,
      title: (file) => {
        const saved = savedTitle(file);
        return startsWork || stops || saved === void 0 ? threadTitle(session) ?? saved : saved;
      }
    }, quotaAt !== void 0 ? void 0 : stops ? "stop" : event === "PreToolUse" ? "pre-tool" : void 0);
  } catch {
  }
}
void main();
