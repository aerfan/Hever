// Shared helpers for tick.mjs, brain.mjs and runner.mjs: config, data folder, small file and gh helpers.
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { isLimitError } from "../core/ghlimit.mjs";

export const HERE = dirname(fileURLToPath(import.meta.url)); // import.meta.dirname needs Node 20.11, so it is not used
const argv = process.argv;
export const flag = (name) => { const i = argv.indexOf(`--${name}`); return i > 0 ? argv[i + 1] : undefined; };
export const readJson = (p, d) => { try { return JSON.parse(readFileSync(p, "utf8")); } catch { return d; } };
export const now = () => new Date().toISOString();
export const slash = (p) => String(p).split(String.fromCharCode(92)).join("/");
// "~" means your home folder. A relative path is relative to the config file's folder, not to where the process started.
const home = (p, base) => {
  if (typeof p !== "string" || !p) return "";
  const s = slash(p);
  return slash(/^~(\/|$)/.test(s) ? join(homedir(), s.slice(1)) : isAbsolute(p) ? p : resolve(base, p));
};

const DEFAULTS = {
  repo: "", assignee: "", label: "", checkout: "", branchPrefix: "issue-", model: "sonnet", claudeCommand: "claude",
  allowedTools: ["Bash", "Read", "Write", "Edit", "Glob", "Grep"], claudeArgs: [], trustedAuthors: [], skipTitlePattern: "", buildOrder: "number", collect: { enabled: false, branch: "hever/fixes", base: "", repoDir: "" },
  blockedLabels: ["blocked"], botPattern: "\\[bot\\]$", dataDir: "", runsDir: "", lessonsDir: "", rulesFile: "",
  caps: { triesPerHead: 2, fixRoundsPer24h: 3, startsPer24h: 20, buildsPer24h: 10, quietDeadMinutes: 10, jobMinutes: { build: 90, fix: 45, held: 30 } },
  fix: { adoptOwnPrs: false },
  sizeLabels: { "size:words": "words", "size:light": "light", "size:screens": "screens", "size:critical": "critical" },
  // trigger: how to start CI that never ran on a PR commit (off | comment | actions | url | empty | reopen | command);
  // see builder/README.md. command is an argument list, read from this file only (never from settings.json).
  ci: { appSlug: "", detailsUrlPattern: "", ignoreNamePattern: "", trigger: { method: "off", comment: "/check", workflow: "", url: "", command: [], commandTimeoutSec: 120, waitMinutes: 10 } },
  // whenHeld: an approved, green PR that a change request still stops after a fix try (hold | ask | ai); see README "Merge".
  merge: { enabled: false, method: "squash", whenHeld: "hold", foldStacked: true },
};

// Config file: --config <file>, else $BUILDER_CONFIG, else builder.config.json next to this file.
// --repo and --assignee override the file (handy for a dry run). The caps changed on the panel (Settings) are saved in
// <dataDir>/settings.json and win over the file; nothing else is read from there.
export function loadConfig() {
  const file = resolve(flag("config") || process.env.BUILDER_CONFIG || join(HERE, "builder.config.json"));
  const raw = readJson(file, {});
  const c = {
    ...DEFAULTS, ...raw,
    caps: { ...DEFAULTS.caps, ...raw.caps, jobMinutes: { ...DEFAULTS.caps.jobMinutes, ...raw.caps?.jobMinutes } },
    fix: { ...DEFAULTS.fix, ...raw.fix }, ci: { ...DEFAULTS.ci, ...raw.ci, trigger: { ...DEFAULTS.ci.trigger, ...raw.ci?.trigger } }, merge: { ...DEFAULTS.merge, ...raw.merge },
  };
  c.repo = flag("repo") || c.repo;
  c.assignee = flag("assignee") || c.assignee;
  c.configFile = file;
  if (c.router && c.setupRoute) {
    process.env.PITWALL_ROUTE_CONFIG = resolve(c.setupRoute);
    process.env.PITWALL_DATA = dirname(file);
  }
  const base = dirname(file);
  c.dataDir = home(c.dataDir, base) || slash(join(HERE, "data"));
  c.runsDir = home(c.runsDir, base) || (inClaudeDir(c.dataDir) ? slash(join(homedir(), ".hever", "builder-runs")) : `${c.dataDir}/runs`);
  c.lessonsDir = home(c.lessonsDir, base) || `${c.dataDir}/lessons`;
  c.rulesFile = home(c.rulesFile, base);
  const saved = readJson(join(c.dataDir, "settings.json"), {});
  c.caps = { ...c.caps, ...saved.caps, jobMinutes: { ...c.caps.jobMinutes, ...saved.caps?.jobMinutes } };
  // settings.json is written by the panel, so it never sets what runs on this PC: command and its timeout come from
  // the config file only (2026-12-10, "Run a command").
  const { command: _c, commandTimeoutSec: _t, ...panelTrigger } = saved.ci?.trigger ?? {};
  c.ci.trigger = { ...c.ci.trigger, ...panelTrigger };
  // The panel may change only merge.whenHeld (When a merge is held); merging itself is switched on in the config file.
  if (["hold", "ask", "ai"].includes(saved.merge?.whenHeld)) c.merge = { ...c.merge, whenHeld: saved.merge.whenHeld };
  if (typeof saved.merge?.foldStacked === "boolean") c.merge.foldStacked = saved.merge.foldStacked;
  c.checkout = home(c.checkout, base);
  c.collect = { enabled: c.collect?.enabled === true, branch: /^[\w./-]{1,80}$/.test(c.collect?.branch ?? "") ? c.collect.branch : "hever/fixes", base: /^[\w./-]{1,80}$/.test(c.collect?.base ?? "") ? c.collect.base : "", repoDir: home(c.collect?.repoDir ?? "", base) };
  c.trustedAuthors = (Array.isArray(c.trustedAuthors) ? c.trustedAuthors : []).map((x) => String(x).trim().toLowerCase()).filter(Boolean);
  return c;
}

// Whose words the builder may act on: the owner (assignee) and trustedAuthors. Anyone else's issue or comment is only data.
export const trustedLogins = (c) => [...new Set([String(c.assignee).toLowerCase(), ...c.trustedAuthors])].filter(Boolean);
export const inClaudeDir = (p) => { const r = resolve(String(p ?? "")), c = resolve(homedir(), ".claude"); return r === c || r.startsWith(c + (process.platform === "win32" ? "\\" : "/")); };
export const trustsEveryone = (c) => c.trustedAuthors.includes("*");
export const isTrusted = (c, login) => !!login && ((trustsEveryone(c) && !new RegExp(c.botPattern, "i").test(login)) || trustedLogins(c).includes(String(login).toLowerCase()));

export const paths = (c) => ({
  state: join(c.dataDir, "state.json"), log: join(c.dataDir, "builder.log"),
  control: join(c.dataDir, "control.json"), lock: join(c.dataDir, "tick.lock"), settings: join(c.dataDir, "settings.json"),
});

// State belongs to one repo. If the config now names another repo, the old PR and issue numbers mean nothing: start empty.
export const loadState = (c) => { const s = readJson(paths(c).state, {}); return s.repo && s.repo !== c.repo ? {} : s; };

export function appendLog(c, line, dry = false) {
  if (dry) return console.log(`log: ${line}`);
  const p = paths(c).log;
  try {
    mkdirSync(c.dataDir, { recursive: true });
    if (existsSync(p) && statSync(p).size > 2_000_000) { // keep builder.log.1 (newest) to builder.log.3
      try { unlinkSync(p + ".3"); } catch {}
      for (const i of [2, 1]) try { renameSync(`${p}.${i}`, `${p}.${i + 1}`); } catch {}
      renameSync(p, p + ".1");
    }
    appendFileSync(p, `${now()} ${line}\n`);
  } catch {}
}

export function writeJsonAtomic(p, v) { writeFileSync(p + ".tmp", JSON.stringify(v, null, 2)); renameSync(p + ".tmp", p); }

// Reads only. One retry rides out a slow GitHub answer, but never a rate limit: retrying only spends more of it. A limit
// error is thrown at once, so each tick can pause (core/ghlimit.mjs) instead of swallowing it per item.
export function gh(args) {
  for (let i = 0; ; i++) {
    try { return execFileSync("gh", args, { encoding: "utf8", maxBuffer: 64 << 20, timeout: 90_000, windowsHide: true }); }
    catch (e) { if (i >= 1 || args.includes("event=COMMENT") || isLimitError(e)) throw e; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 3_000); }
  }
}
export const ghJson = (args) => JSON.parse(gh(args));

// The last maxBytes of a file as text, read from the end (a log can be megabytes and the panel polls it often).
// When that cuts into the middle of a line, the partial first line is dropped. "" when the file is missing.
export function tailText(file, maxBytes = 65_536) {
  let fd;
  try {
    fd = openSync(file, "r");
    const size = statSync(file).size, len = Math.min(size, maxBytes);
    const buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, size - len);
    const text = buf.toString("utf8");
    if (size <= maxBytes) return text;
    const nl = text.indexOf("\n");
    return nl >= 0 ? text.slice(nl + 1) : text;
  } catch { return ""; } finally { if (fd !== undefined) try { closeSync(fd); } catch {} }
}

export const pidUp = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
// Ends a process and everything it started. Windows: taskkill /T. macOS and Linux: tick.mjs starts the runner detached,
// so it leads its own process group and a negative pid reaches claude and its children too (else just the pid).
export function killTree(pid) {
  try {
    if (process.platform === "win32") execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    else { try { process.kill(-pid, "SIGKILL"); } catch { process.kill(pid, "SIGKILL"); } }
  } catch {}
}

// A command inside the runner shares the runner's process group. End its descendants without ending the runner,
// so it can write runner_exit and wake the next tick. No shell and no detached child left behind on timeout.
export function killCommandTree(pid) {
  if (!pid) return;
  if (process.platform === "win32") return killTree(pid);
  try {
    const rows = execFileSync("ps", ["-eo", "pid=,ppid="], { encoding: "utf8", timeout: 5000 }).trim().split(/\n/).map((s) => s.trim().split(/\s+/).map(Number));
    const descendants = (parent, seen = new Set()) => {
      if (seen.has(parent)) return [];
      seen.add(parent);
      return rows.filter(([, p]) => p === parent).flatMap(([child]) => [...descendants(child, seen), child]);
    };
    for (const child of descendants(pid)) try { process.kill(child, "SIGKILL"); } catch {}
  } catch {}
  try { process.kill(pid, "SIGKILL"); } catch {}
}

// A running job is judged by the runner's heartbeat file, not by the pid alone: process numbers get reused.
export const QUIET_DEAD_MIN = 10; // the default; caps.quietDeadMinutes in the config (or the panel's Settings) wins
export function jobState(j, quietDeadMin = QUIET_DEAD_MIN) {
  let tail = "", logAgeMin = Infinity;
  try { tail = tailText(j.log, 4000); logAgeMin = (Date.now() - statSync(j.log).mtimeMs) / 60_000; } catch {}
  const hb = readJson(join(j.runDir, "heartbeat.json"), null);
  const quietMin = (Date.now() - Date.parse(hb?.at ?? j.startedAt)) / 60_000;
  if (tail.includes('"type":"runner_exit"')) return { alive: false, why: "exited", quietMin };
  if (!pidUp(j.pid)) return { alive: false, why: "runner gone", quietMin };
  // stale: the pid is still up but the runner stopped beating. The caller must kill it before starting another job.
  if (quietMin > quietDeadMin) return { alive: false, stale: true, why: `no heartbeat for ${Math.round(quietMin)} minutes`, quietMin };
  // A run that wrote its result line but never exits (a leftover background wait) is closed after 3 quiet minutes.
  if (tail.includes('"type":"result"') && logAgeMin > 3) return { alive: true, hung: true, why: "wrote its result but did not exit", quietMin };
  return { alive: true, quietMin };
}

export function replayCollected(g, branch, base, collected) {
  try { g(["merge", "--abort"]); } catch {}
  g(["reset", "--quiet", "--hard", "HEAD"]);
  g(["checkout", "--quiet", "-B", branch, base]);
  const kept = [], gone = [], already = [];
  for (const c of collected) {
    const before = g(["rev-parse", "HEAD"]);
    try {
      g(["cherry-pick", "--empty=drop", "--allow-empty", c.commit]);
      const after = g(["rev-parse", "HEAD"]);
      if (after === before) already.push(c); else kept.push({ ...c, commit: after });
    } catch { try { g(["cherry-pick", "--abort"]); } catch {} gone.push(c); }
  }
  return { kept, gone, already };
}
