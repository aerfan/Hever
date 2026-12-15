import {portfolio,reviewFile} from "./projects.mjs";
// Hever server. Plain node, no npm. 127.0.0.1 only (plus an optional Tailscale door).
// A "brain" command is the one source of truth: this server reads `<brain> --json` and runs whitelisted
// `<brain> <verb> ...` calls (contract: docs/state-schema.md). It never writes the brain's own files.
// `--demo` (or PITWALL_DEMO=1) serves a made-up state instead, writes no files and starts no door.
import http from "node:http";
import { reviewHistory } from "./review-history.mjs";
import { execFile } from "node:child_process";
import { readFileSync, writeFileSync as writeFileSyncReal, appendFileSync as appendFileSyncReal, existsSync, readdirSync, statSync, utimesSync, unlinkSync, openSync, readSync, closeSync, mkdirSync } from "node:fs";
import { join, basename, dirname, isAbsolute } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { homedir, tmpdir } from "node:os";
import { startDoor } from "./door.mjs";
import { projectFollowUp } from "./follow-up.mjs";
import { parseBuildLine, FAILED, NOT_RESULT } from "./buildlog.mjs";
import { loadRouteConfig } from "../core/config.mjs";
import { validateRoleSetting } from "../core/provider-settings.mjs";

const DEMO = process.argv.includes("--demo") || process.env.PITWALL_DEMO === "1";
const wakeTimers = {};
function wakeAfterSet(key) {
  if (DEMO || process.platform !== "darwin") return;
  const part = /(^|\.)builder\./.test(key) ? "builder" : "reviewer";
  clearTimeout(wakeTimers[part]);
  wakeTimers[part] = setTimeout(() => execFile("launchctl", ["kickstart", `gui/${process.getuid()}/com.pitwall.${part}`], () => {}), 10_000);
}
// The demo never touches disk: these stand-ins make every write below a no-op.
const writeFileSync = DEMO ? () => {} : writeFileSyncReal;
const appendFileSync = DEMO ? () => {} : appendFileSyncReal;

// Code lives in this repo; runtime data (port.txt, door.json, history) and config.json live in DATA.
const CODE = dirname(fileURLToPath(import.meta.url)); // import.meta.dirname needs Node 20.11, this works on every 20.x
const DATA = process.env.PITWALL_DATA || (DEMO ? join(tmpdir(), "pitwall-demo") : join(homedir(), ".claude", "control-panel"));
if (!DEMO) try { mkdirSync(DATA, { recursive: true }); } catch {} // first run: the folder does not exist yet
const readConfig = () => { try { return JSON.parse(readFileSync(join(DATA, "config.json"), "utf8")); } catch { return {}; } };
const CFG = readConfig();
import { summary as efficiency, setMode, resetTools } from "../core/efficiency.mjs";
let demoMode="assist", efficiencyCache;
function efficiencyState() {
  if (DEMO) return {mode:demoMode,runs:12,assisted:6,metered:12,priced:12,tokens:120500,cache:80300,cost:1.24,at:Date.now(),
    groups:[{repo:"example/shop",kind:"review",runs:12,completed:11,calls:110,errors:5,loops:1,models:["example"],facts:["pnpm test"],unused:["NotebookEdit"]}]};
  if (!efficiencyCache || Date.now()-efficiencyCache.time>30000)
    efficiencyCache={time:Date.now(),value:efficiency(DATA)};
  return efficiencyCache.value;
}
const extraProjects=portfolio(DATA);
const C = join(homedir(), ".claude");
const P = CFG.paths ?? {};
// Log folders come from config.json "paths". Without them these point at an empty folder in DATA, so the log
// readers find nothing. One exception: no "brain" in config.json and the author's ~/.claude/autopilot/ap.mjs exists
// (the author's own setup), then its sibling folders are used as before.
const OWN_AP = join(C, "autopilot");
const LEGACY = !CFG.brain && existsSync(join(OWN_AP, "ap.mjs"));
const NONE = join(DATA, "no-logs");
const AP = P.autopilot ?? (LEGACY ? OWN_AP : join(NONE, "autopilot"));
const WATCHER = P.watcher ?? (LEGACY ? join(C, "pr-autoreview") : join(NONE, "watcher"));
const BUILDER = P.builder ?? (LEGACY ? join(C, "issue-builder") : join(NONE, "builder"));
const RUNS = P.buildRuns ?? (LEGACY ? join(homedir(), "work", "autobuild-runs") : join(NONE, "build-runs"));
const REVIEW_RUNS = P.reviewRuns ?? (LEGACY ? join(homedir(), "work", "autoreview-runs") : join(NONE, "review-runs"));
// Review run folders look like <repo>-<number>; group 1 is the repo name, group 2 the PR number.
const REVIEW_RUN_RE = (() => { try { return new RegExp(P.reviewRunPattern || "^(.+)-([0-9]+)$"); } catch { return /^(.+)-([0-9]+)$/; } })();
// Optional preload module (the author's helper that hides console windows of child processes on Windows).
// config.json "preload" can name another absolute path; it is imported only when the file exists.
const PRELOAD = typeof CFG.preload === "string" && isAbsolute(CFG.preload) ? CFG.preload : join(C, "bin", "hide-windows.mjs");
if (!DEMO && existsSync(PRELOAD)) await import(pathToFileURL(PRELOAD).href);
const node = process.execPath;
const argPort = (() => { const i = process.argv.indexOf("--port"); return i > 0 ? Number(process.argv[i + 1]) || null : null; })();
const BASE_PORT = argPort ?? (DEMO ? 47810 : CFG.port ?? 47800);
// The brain: a command that prints the state JSON with --json and accepts the whitelisted verbs.
// No "brain" in config.json: the author's own ap.mjs when it exists, else none, and the page shows Setup.
// Setup can switch the brain while the server runs (setBrain).
let BRAIN = null, BRAIN_DEFAULT = true;
function setBrain(b) {
  const own = join(AP, "ap.mjs");
  BRAIN_DEFAULT = !(Array.isArray(b) && b.length);
  BRAIN = !BRAIN_DEFAULT ? b.map(String) : existsSync(own) ? [node, own] : null;
  CFG.brain = BRAIN_DEFAULT ? undefined : BRAIN;
  brainFail = null; cache = { at: 0, data: null, error: null }; ownActivityAll = null;
}
let brainFail = null; // why the brain could not start, while it has never given data
// What the page shows: title, links and time zone. Defaults are neutral; personal values go in config.json.
const UI = {
  title: "Hever",
  tzOffsetHours: 0, tzLabel: "UTC", tzName: "UTC", hour12: false,
  links: { pr: null, issue: null, defaultRepo: "" }, // "https://github.com/{owner}/{repo}/pull/{n}" style templates
  tokenHint: null, // optional command shown when a login has expired; {dir} {email} {key} are filled in
  ...(CFG.ui ?? {}),
};
UI.links = { pr: null, issue: null, defaultRepo: "", ...(CFG.ui?.links ?? {}) };
const demo = DEMO ? await import("./demo.mjs") : null;
const setup = DEMO ? null : (await import("./setup.mjs")).makeSetup({ DATA, CODE, readConfig, onBrain: (b) => { setBrain(b); refresh().catch(() => {}); } });
if (DEMO) Object.assign(UI, demo.UI, CFG.ui ?? {});
const KEEPER_TASK = DEMO ? null : CFG.keeperTask ?? null; // Windows scheduled task whose health shows as a chip
const fill = (tpl, v) => tpl ? tpl.replace(/\{(\w+)\}/g, (_, k) => String(v[k] ?? "").replace(/[^\w.\/-]/g, "")) : null;

const readJson = (f, d) => { try { return JSON.parse(readFileSync(f, "utf8")); } catch { return d; } };
// Reads only the last maxBytes of a file, so a log that grows for months costs the same as a new one.
const tailLines = (f, n, maxBytes = 400_000) => {
  let fd;
  try {
    const size = statSync(f).size, len = Math.min(size, maxBytes), buf = Buffer.alloc(len);
    fd = openSync(f, "r"); readSync(fd, buf, 0, len, size - len);
    const lines = buf.toString("utf8").split("\n");
    if (len < size) lines.shift(); // first line is cut in the middle
    return lines.map((l) => l.replace(/\r$/, "")).filter(Boolean).slice(-n);
  } catch { return []; } finally { if (fd !== undefined) closeSync(fd); }
};

// ---- state: ap.mjs --json plus extras, refreshed in the background ---------------------------
let cache = { at: 0, data: null, error: null };
let ownActivityAll = null;
setBrain(CFG.brain);
let inflight = null;
const sub = new Set();

function runAp(args, timeout = 90_000) {
  return new Promise((resolve) => {
    if (!BRAIN) return resolve({ ok: false, noBrain: true, output: "No brain is set. Open Setup on this PC." });
    // A plain execFile timeout ends only the brain's own process and leaves what it started alive, so the timer
    // kills the whole tree: taskkill /T on Windows, the process group elsewhere (the child is its own group leader).
    // The promise settles once, even if a grandchild keeps the output pipe open after the kill.
    let timer = null, grace = null, done = false, timedOut = false;
    const WIN = process.platform === "win32";
    const finish = (r) => { if (done) return; done = true; clearTimeout(timer); clearTimeout(grace); resolve(r); };
    const slow = () => ({ ok: false, cantStart: false, timedOut: true, output: `the brain took longer than ${Math.round(timeout / 1000)} s and was stopped` });
    const child = execFile(BRAIN[0], [...BRAIN.slice(1), ...args], { encoding: "utf8", windowsHide: true, detached: !WIN, env: { ...process.env, AP_FROM: "panel" }, maxBuffer: 20_000_000 }, (err, stdout, stderr) => {
      // Killed by our own timer (taskkill exits the child with code 1): that is a slow brain, never "it can't start".
      // Mistaking it for one sent a busy PC's panel to Setup (2026-12-09).
      if (timedOut) return finish(slow());
      finish({ ok: !err, cantStart: err?.code === "ENOENT" || (err && !err.killed && typeof err.code === "number"), output: String(stdout || "").trim() || String(stderr || "").trim() || (err ? String(err.message) : "") });
    });
    timer = setTimeout(() => {
      timedOut = true;
      try {
        if (WIN) execFile("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true }, () => {});
        else { try { process.kill(-child.pid, "SIGKILL"); } catch { child.kill("SIGKILL"); } }
      } catch {}
      grace = setTimeout(() => finish(slow()), 3000);
    }, timeout);
  });
}

let ladderCache = { at: 0, v: null };
let usageCache = { at: 0, v: null, none: null, busy: false };
// The watch keeper is a scheduled task; its last run and result say whether it is alive.
let keeperCache = { at: 0, v: null };
function keeper() {
  return new Promise((resolve) => {
    if (!KEEPER_TASK || process.platform !== "win32") return resolve(null);
    if (Date.now() - keeperCache.at < 60_000) return resolve(keeperCache.v);
    execFile("schtasks", ["/query", "/tn", KEEPER_TASK, "/fo", "csv", "/v"], { encoding: "utf8", timeout: 15_000, windowsHide: true }, (err, out) => {
      let v = { state: "unknown", note: "could not read the task" };
      if (!err) {
        const rows = out.trim().split(/\r?\n/).map((l) => l.match(/("([^"]|"")*"|[^,]*)(,|$)/g)?.map((x) => x.replace(/,$/, "").replace(/^"|"$/g, "").replace(/""/g, '"')));
        const h = rows[0] ?? [], r = rows[1] ?? [];
        const col = (name) => r[h.indexOf(name)];
        const last = Date.parse(String(col("Last Run Time") ?? "").replace(/(\d+)\/(\d+)\/(\d+),?/, "$3-$1-$2")) || null; // locale dependent, best effort
        v = { state: col("Status") ?? "?", lastResult: col("Last Result") ?? "?", lastRun: col("Last Run Time") ?? "?", lastMs: last, nextRun: col("Next Run Time") ?? "?" };
      }
      keeperCache = { at: Date.now(), v };
      resolve(v);
    });
  });
}

// Activity: autopilot events (alerts, actions, settings, meter), the watcher log and the builder log, newest first.
// days: how far back; the live payload carries 2 days, the Show older button asks /api/activity for more.
function activity(days = 2, max = 250) {
  const rows = [], big = days > 2 ? 10 : 1, since = Date.now() - days * 864e5;
  for (const l of tailLines(join(AP, "events.jsonl"), 400 * big * 4, 400_000 * big)) {
    try { const e = JSON.parse(l); if (["alert", "action", "set", "meter", "fail"].includes(e.kind)) rows.push({ t: e.t, src: ["action", "set"].includes(e.kind) ? "actions" : "autopilot", text: `${e.part}: ${e.msg}` }); } catch {}
  }
  for (const l of tailLines(join(WATCHER, "watcher.log"), 500 * big * 4, 400_000 * big)) {
    const m = /^(\S+Z) (.*)$/.exec(l);
    if (!m || /^base: fresh|^triage for/.test(m[2])) continue;
    rows.push({ t: m[1], src: "reviews", text: m[2].slice(0, 260) });
  }
  for (const l of tailLines(join(BUILDER, "builder.log"), 200 * big * 4, 400_000 * big)) {
    const m = /^(\S+Z) (.*)$/.exec(l);
    if (m) rows.push({ t: m[1], src: "builder", text: m[2].slice(0, 260) });
  }
  return rows.filter((r) => Date.parse(r.t) >= since).sort((a, b) => Date.parse(b.t) - Date.parse(a.t)).slice(0, max);
}


// ---- v2 extras: daily stats, usage history, first-seen times for Needs you --------------------
const HIST = join(DATA, "usage-history.jsonl");
const localDay = (ms) => new Date(ms + UI.tzOffsetHours * 3600e3).toISOString().slice(0, 10); // a day in the panel's time zone
let verdictCache = { at: 0, v: [] };
function allVerdicts() {
  if (Date.now() - verdictCache.at < 60_000) return verdictCache.v;
  const out = [];
  try {
    for (const d of readdirSync(REVIEW_RUNS)) {
      const m = REVIEW_RUN_RE.exec(d);
      if (!m) continue;
      const f = join(REVIEW_RUNS, d, `send-${m[2]}.json`);
      if (!existsSync(f)) continue;
      // A send payload is written before the GitHub request; it is not a posting receipt.
      const request = readJson(f, {}) ?? {};
      out.push({ repo: m[1], n: Number(m[2]), head: request.commit_id, event: "SAVED", verdict: request.event ?? "?", posted: false, publication: "unverified", t: new Date(statSync(f).mtimeMs).toISOString(), url: fill(UI.links.pr, { repo: m[1], n: m[2] }) });
    }
  } catch {}
  const receipts = tailLines(join(WATCHER, "review-receipts.jsonl"), 10000, 3000000);
  verdictCache = { at: Date.now(), v: reviewHistory(out, receipts, (repo,n)=>fill(UI.links.pr,{repo,n})) };
  return verdictCache.v;
}
function builds() {
  const out = [];
  for (const l of tailLines(join(BUILDER, "builder.log"), 3000, 2_000_000)) {
    const r = parseBuildLine(l);
    if (r) out.push(r);
  }
  return out.sort((a, b) => Date.parse(b.t) - Date.parse(a.t));
}
function stats(vs, bs) {
  const days = [];
  for (let i = 13; i >= 0; i--) days.push(localDay(Date.now() - i * 864e5));
  const row = Object.fromEntries(days.map((d) => [d, { approve: 0, changes: 0, comment: 0, ok: 0, failed: 0 }]));
  for (const v of vs) { if (v.posted === false || v.event === "SAVED") continue; const r = row[localDay(Date.parse(v.t))]; if (r) r[v.event === "APPROVE" ? "approve" : v.event === "REQUEST_CHANGES" ? "changes" : "comment"]++; }
  // failed, error, timeout and timed (timed out) count as failed; held, stopped, retry (and skipped, cancelled) are not results and are left out; the rest counts as ok.
  for (const b of bs) { const r = row[localDay(Date.parse(b.t))]; if (r && !NOT_RESULT.has(b.outcome)) r[FAILED.has(b.outcome) ? "failed" : "ok"]++; }
  return days.map((d) => ({ day: d, ...row[d] }));
}
let lastHist = (() => { const l = tailLines(HIST, 1)[0]; try { return JSON.parse(l).at; } catch { return null; } })();
function recordUsage(ap) {
  const at = ap?.usage?.at;
  if (!at || at === lastHist) return;
  const acc = Object.fromEntries((ap.accounts ?? []).map((a) => [a.key, a.usageError ? null : { week: a.week, five: a.fiveHour }]));
  const row = { at, primary: acc.primary ?? acc[Object.keys(acc).find((k) => k !== "review")] ?? null, review: acc.review ?? null, codex: ap.usage.codex?.week ?? null, agy: ap.usage.agy?.week ?? null, orLeft: ap.usage.openrouter?.remainingUsd ?? null,
    or: ap.usage.openrouter?.free && Number.isFinite(ap.usage.openrouter.day) ? ap.usage.openrouter.day : null,
    daily: Object.fromEntries((ap.usage.daily ?? []).filter((x) => x?.id && x.dayCap > 0).map((x) => [x.id, Math.min(1, x.day / x.dayCap)])) };
  try {
    appendFileSync(HIST, JSON.stringify(row) + "\n"); lastHist = at;
    if (statSync(HIST).size > 600_000) { // about 90 days at one reading per 30 min: keep the last 90 days
      const keep = readFileSync(HIST, "utf8").split("\n").filter((l) => { try { return Date.parse(JSON.parse(l).at) > Date.now() - 90 * 864e5; } catch { return false; } });
      writeFileSync(HIST, keep.join("\n") + "\n");
    }
  } catch {}
}
const usageHistory = () => tailLines(HIST, 2000).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter((r) => r && Date.parse(r.at) > Date.now() - 8 * 864e5);
const SEEN = join(DATA, "needs-seen.json");
let seenMem = readJson(SEEN, {}), seenJson = JSON.stringify(seenMem); // kept in memory; the file is written only when it changes
function stampNeeds(list) {
  const now = new Date().toISOString(), keep = {};
  const out = (list ?? []).map((n) => { const k = n.link || n.fix || n.text; keep[k] = seenMem[k] ?? now; return { ...n, since: keep[k] }; });
  const j = JSON.stringify(keep);
  if (j !== seenJson) { try { writeFileSync(SEEN, j); seenJson = j; } catch {} }
  seenMem = keep;
  return out;
}

async function build() {
  let ap = null, r = { output: "" };
  if (DEMO) ap = demo.state();
  else {
    r = await runAp(["--json"], 120_000); try { ap = JSON.parse(r.output); } catch { /* keep the last good one */ }
    // Setup replaces the panel only when there is no brain, or one that has never given data fails to start.
    // A slow or failing brain that worked before keeps the last good panel with the "data is old" mark.
    brainFail = ap ? null : r.noBrain ? "none" : !cache.data && (r.cantStart || r.ok) ? "fails" : null;
    if (brainFail === "fails") brainFail = { reason: "fails", detail: r.output.slice(0, 400) };
    else if (brainFail === "none") brainFail = { reason: "none" };
  }
  if (ap) {
    const k = DEMO ? null : await keeper();
    if (!DEMO) recordUsage(ap);
    const own = ap.extra ?? {}; // a brain may send its own verdicts, builds, stats, activity and usage history
    ownActivityAll = Array.isArray(own.activityAll) ? own.activityAll.filter((r) => r && typeof r === "object" && Number.isFinite(Date.parse(r.t))).map((r) => ({ t: String(r.t), src: String(r.src ?? "").slice(0, 40), text: String(r.text ?? "").slice(0, 1000) })).sort((a, b) => Date.parse(b.t) - Date.parse(a.t)).slice(0, 5000) : null;
    const vs = own.verdicts ?? allVerdicts(), bs = own.builds ?? builds();
    const extra = { verdicts: vs.slice(0, 500), prStatesAt: own.prStatesAt ?? null, builds: bs.slice(0, 40), stats: own.stats ?? stats(vs, bs), usageHistory: own.usageHistory ?? usageHistory(), activity: own.activity ?? activity(), keeper: own.keeper ?? k,
      at: new Date().toISOString(), port: PORT };
    if(!DEMO){
      ap.projects=extraProjects.view();
      const more=ap.projects.flatMap(x=>x.prs??[]);
      if(more.length)ap.prs=[...(ap.prs??[]),...more.filter(x=>!ap.prs?.some(p=>p.url===x.url))];
    }
    cache = { at: Date.now(), data: { ...ap, prFollowUp: projectFollowUp(ap), needsYou: DEMO ? ap.needsYou : stampNeeds(ap.needsYou), extra }, error: null };
  }
  else cache = { ...cache, error: `the brain's --json gave no data: ${r.output.slice(0, 200)}` };
  push();
}
// One JSON string per tick, the same one for every page that listens. Nothing is sent when only the clock changed
// (servedAt and extra.at), except once a minute so the page's "Updated hh:mm" keeps moving; an action forces a push.
let lastBody = null, lastKey = null, lastPushAt = 0, forcePush = false;
function push() {
  const p = payload(), body = JSON.stringify(p), key = JSON.stringify({ ...p, servedAt: 0, extra: p.extra ? { ...p.extra, at: 0 } : p.extra });
  lastBody = body;
  if (!forcePush && key === lastKey && Date.now() - lastPushAt < 60_000) return;
  forcePush = false; lastKey = key; lastPushAt = Date.now();
  const msg = `data: ${body}\n\n`;
  for (const res of sub) { try { res.write(msg); } catch {} }
}
const payload = () => ({ ...(cache.data ?? {}), ui: UI, demo: DEMO, setup: DEMO ? null : brainFail, phone: DEMO ? (cache.data?.phone ?? phoneDoor) : phoneDoor, stale: cache.error, servedAt: new Date().toISOString() });
function refresh(force = false) { if (force) forcePush = true; return (inflight ??= build().finally(() => { inflight = null; })); }
async function loop() { for (;;) { await refresh().catch(() => {}); await new Promise((r) => setTimeout(r, POLL_MS)); } } // actions still refresh at once
const POLL_MS = 10_000; // how often the brain's --json is read (docs/state-schema.md says the same)

// ---- actions ------------------------------------------------------------------------------------
const SET_KEYS = new Set(["review.slots", "review.model", "review.criticalModel", "builder.model", "builder.mergeModel",
  "route.primary.mode", "route.primary.weekCap", "route.primary.fiveCap", "route.review.mode", "route.review.weekCap", "route.review.fiveCap", "route.codex.weekCap",
  "route.openrouter.on", "route.openrouter.chores", "route.openrouter.drafts", "route.openrouter.weekCapUsd", "route.openrouter.cheapModel", "route.openrouter.midModel",
  ...(Array.isArray(CFG.setKeys) ? CFG.setKeys.map(String).filter((k) => /^[\w.-]{1,48}$/.test(k)) : [])]); // a custom brain can allow more keys
function argsFor(verb, args) {
  const a = (Array.isArray(args) ? args : []).map(String);
  if (verb === "pr-states") return a.length === 0 ? a : null;
  if (["pause", "resume"].includes(verb)) return a.length === 1 && ["reviews", "builder", "base", "docker", "all"].includes(a[0]) ? a : null;
  if (verb === "stop") return a.length === 1 && ["reviews", "builder", "base", "all"].includes(a[0]) ? a : null;
  if (["review", "review-stop"].includes(verb) && a.length === 1 && /^[\w.-]+\/[\w.-]+#[1-9]\d{0,8}@[a-f0-9]{40}$/.test(a[0])) return a;
  if (verb === "review" && a.length === 1 && /^[\w.-]+\/[\w.-]+#[1-9]\d{0,8}$/.test(a[0])) return a;
  if (["review", "review-stop", "build"].includes(verb)) return a.length === 1 && /^\d{1,6}$/.test(a[0]) ? a : null;
  // Held merges (2.12): the Merge and track and Hold buttons of a held-merge card take one PR number. The brain acts only
  // on the commit the card was raised for, and its tick re-checks approval, green checks and open threads first.
  if (["hold-merge", "hold-keep"].includes(verb)) return a.length === 1 && /^\d{1,6}$/.test(a[0]) ? a : null;
  // Next in line (2026-12-07): okay takes Needs review off an issue, hide/unhide edit the builder's skip list,
  // tell saves an instruction for an issue's next build, close closes it with a one-line comment. The brain
  // re-checks each issue on GitHub and refuses what does not fit (closed, not assigned, a bot report).
  // Up next order (2026-12-07): reorder or drop the queued builds or reviews; the brain refuses numbers not queued.
  if (verb === "order") return a.length === 2 && ["build", "review"].includes(a[0]) && /^(none|\d{1,6}(,\d{1,6}){0,49})$/.test(a[1]) ? a : null;
  if (["okay", "hide", "unhide", "approve", "untell"].includes(verb)) return a.length === 1 && /^\d{1,6}$/.test(a[0]) ? a : null;
  if (verb === "reply" || verb === "tell") {
    if (a.length !== 2 || !/^\d{1,6}$/.test(a[0])) return null;
    const t = a[1].split("").map((c) => (c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127 ? " " : c)).join("").replace(/\s+/g, " ").trim();
    return t && t.length <= 1500 && !t.startsWith("-") ? [a[0], t] : null;
  }
  if (verb === "close") {
    if (a.length !== 2 || !/^\d{1,6}$/.test(a[0])) return null;
    const t = a[1].split("").map((c) => (c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127 ? " " : c)).join("").replace(/\s+/g, " ").trim();
    return t && t.length <= 500 && !t.startsWith("-") ? [a[0], t] : null; // a leading "-" would read as an option
  }
  // PC guard and restart (2026-12-08): proc-stop and proc-ignore take one "<pid>-<startMs>" id from a runaway card (the brain checks it
  // against its own list and the start time before it kills anything); restart takes one word.
  if (verb === "proc-stop" || verb === "proc-ignore") return a.length === 1 && /^\d{1,9}-\d{10,14}$/.test(a[0]) ? a : null;
  if (verb === "restart") return a.length === 1 && ["idle", "2h", "tomorrow", "snooze", "now", "later", "cancel"].includes(a[0]) ? a : null;
  if (verb === "handoff") return a.length === 2 && /^[a-z][a-z0-9-]{0,19}$/.test(a[0]) && /^[a-f0-9]{12}$/.test(a[1]) ? a : null; // a target name the brain defines (any agent; "copy" copies) and a card key only: the brain derives the card, the pack and every path
  if (verb === "fix") return a.length === 1 && a[0] === "docker" ? a : null; // ap.mjs refuses while one runs
  if (verb === "note") { // one free-text argument: control characters become spaces, 1 to 500 characters
    if (a.length !== 1) return null;
    const t = a[0].split("").map((c) => (c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127 ? " " : c)).join("").trim();
    return t && t.length <= 500 && !t.startsWith("-") ? [t] : null; // a leading "-" would read as an option
  }
  if (verb === "defaults" || verb === "collect-add") return a.length === 0 ? a : null; // every rule.* setting back to its default (the brain keeps a copy first)
  if (verb === "meter") return a.length === 0 ? a : null; // ap.mjs refuses a second read within 5 minutes
  // Issue sync (2026-12-07): sync starts the check of your open issues now (the brain refuses a second one while it
  // runs); sync-apply does one proposed comment, after the Okay step in the page.
  if (verb === "sync") return a.length === 0 ? a : null;
  if (verb === "sync-apply") return a.length === 1 && /^[\w.][\w.-]{0,39}:\d{1,6}$/.test(a[0]) ? a : null;
  // rule.* keys are the brain's rules catalog (Hever Settings > Rules); the brain checks each against its catalog.
  // A brain's own rule.* setting may hold a comment ("/check", "jenkins rebuild") or a web address with {placeholders}
  // (2026-12-10, CI trigger): one line, no leading "-", up to 400 characters. The brain checks it against its catalog;
  // execFile passes it as one argument with no shell, so spaces and & are safe.
  // A setting that runs something on this PC (a command line) is never set from the panel, which is reachable over
  // Tailscale: refuse any rule key the brain marks readOnly, and any whose last part names a command, whatever the
  // brain says (2026-12-10, CI trigger "Run a command"; the brain refuses it too).
  if (verb === "set" && a.length === 2 && /^route\.roles(?:\.|$)/.test(a[0])) {
    try {
      const builder = DEMO ? null : join(DATA, "builder.config.json");
      const managed = !DEMO && Array.isArray(BRAIN) && BRAIN.includes(builder);
      const file = managed ? JSON.parse(readFileSync(builder, "utf8")).setupRoute : undefined;
      validateRoleSetting(DEMO ? demo.routeConfig() : loadRouteConfig(file), a[0], a[1]);
      return a;
    }
    catch { return null; }
  }
  // Provider definitions and executable/path fields are local-only, even if a custom brain lists them in setKeys.
  if (verb === "set" && a.length === 2 && /(^|\.)(providers?|roles|otherBuilder|command|argv|args|executable|shell|cwd|configDir|paths?|meters?|tools|models|timeoutMs|timeoutSeconds|stdin|input|reviewMcpConfig|reviewAllowedTools|engine|capability|checkedBy|jobCost)(\.|$)/i.test(a[0])) return null;
  if (verb === "set" && a.length === 2 && /^rule\./.test(a[0]) && (/command$/i.test(a[0].split(".").at(-1)) || cache.data?.rules?.catalog?.find?.((r) => r?.key === a[0].slice(5))?.readOnly)) return null;
  if (verb === "set") return a.length === 2 && (SET_KEYS.has(a[0]) ? /^[\w.][\w.\/:-]{0,79}$/.test(a[1]) : /^rule\.[\w.]{1,60}$/.test(a[0]) && /^(?!-)[^\x00-\x1f"<>`]{0,400}$/.test(a[1])) ? a : null; // up to 80 safe characters, so vendor/model:free passes; never a leading "-"
  return null;
}

// ---- logs: only from known folders ------------------------------------------------------------
function logFile(kind, id) {
  if (kind === "review" && reviewFile(cache.data?.watcher?.prs ?? [], id)) return join(WATCHER, "runs", id);
  let f = null;
  try { f = logPath(kind, id); } catch {}
  return f && existsSync(f) ? f : null;
}
function logPath(kind, id) {
  if (kind === "builder") return join(BUILDER, "builder.log");
  if (kind === "watcher") return join(WATCHER, "watcher.log");
  if (kind === "events") return join(AP, "events.jsonl");
  if (kind === "handoff" && /^[\w-]{1,40}(\.[a-z][a-z0-9-]{0,19})?\.(md|log)$/.test(id)) return join(AP, "handoffs", id);
  if (kind === "fix" && /^[\w.-]+\.log$/.test(id) && !id.includes("..")) return join(AP, "fixes", id);
  if (kind === "run" && /^[\w.-]+$/.test(id) && !id.includes("..")) return join(RUNS, id, "run.log");
  if (kind === "review" && /^\d{1,6}$/.test(id)) {
    const dir = join(WATCHER, "runs");
    const files = readdirSync(dir).filter((f) => new RegExp(`-[\\w.-]{1,40}-${id}\\.log$`).test(f)).sort();
    return files.length ? join(dir, files.at(-1)) : null;
  }
  return null;
}

// Review and build logs are Claude's stream-json: turn each event into one plain line.
function readableLog(lines) {
  const out = [];
  for (const l of lines) {
    let e; try { e = JSON.parse(l); } catch { out.push(l); continue; }
    if (e.type === "system") { if (e.subtype === "init") out.push(`▶ started (${e.model ?? "model ?"})`); continue; }
    if (e.type === "result") { out.push(`■ finished: ${e.subtype ?? ""}${e.duration_ms ? " after " + Math.round(e.duration_ms / 60000) + " min" : ""}`); if (e.result) out.push("  " + String(e.result).replace(/\s+/g, " ")); continue; }
    for (const c of e.message?.content ?? []) {
      if (c.type === "text" && c.text?.trim()) out.push((e.type === "assistant" ? "» " : "  ") + c.text.trim().replace(/\s+/g, " "));
      else if (c.type === "tool_use") { const i = c.input ?? {}; out.push(`  → ${c.name}: ${String(i.description ?? i.command ?? i.file_path ?? i.pattern ?? i.prompt ?? JSON.stringify(i)).replace(/\s+/g, " ").slice(0, 200)}`); }
      else if (c.type === "tool_result" && c.is_error) out.push(`  ✗ ${String(typeof c.content === "string" ? c.content : JSON.stringify(c.content)).replace(/\s+/g, " ").slice(0, 240)}`);
    }
  }
  return out;
}

// ---- http -------------------------------------------------------------------------------------
let PORT = BASE_PORT;
const PAGE = join(CODE, "index.html");
const HELP = join(CODE, "..", "docs", "how-it-works.md"); // the How it works page shows this file (the desktop app bundles it next to server/)
// Phone access (optional, config.json "phone"): the panel also listens on this PC's Tailscale address and
// asks `tailscale whois` who the caller is. Only the owner's own (untagged) devices get in; anyone else on
// the tailnet gets 403. Traffic on the tailnet is already encrypted by WireGuard.
const PH = CFG.phone ?? {};
const TS_IP = DEMO ? null : PH.tailscaleIp ?? null; // no phone door without it, and never in the demo
const TS_NAMES = new Set([TS_IP, ...(PH.hostNames ?? [])].filter(Boolean));
const OWNER = String(PH.ownerLogin ?? "").toLowerCase();
// The tailscale command: the Windows install path there, plain "tailscale" on PATH elsewhere (on a Mac without the
// command line tool set phone.tailscaleExe to /Applications/Tailscale.app/Contents/MacOS/Tailscale).
const TS_EXE = PH.tailscaleExe ?? (process.platform === "win32" ? "C:\\Program Files\\Tailscale\\tailscale.exe" : "tailscale");
const whoCache = new Map(); // ip -> { ok, at }
const whoBusy = new Map(); // ip -> promise, so a burst of requests asks tailscale once
// Asks tailscale who the caller is without blocking the event loop. A yes is remembered 10 minutes,
// a no or a failure only 15 seconds (so a slow or restarting tailscale does not lock the phone out for long).
function ownerDevice(ip) {
  const hit = whoCache.get(ip);
  if (hit && Date.now() - hit.at < (hit.ok ? 10 * 60_000 : 15_000)) return Promise.resolve(hit.ok);
  if (whoBusy.has(ip)) return whoBusy.get(ip);
  const p = new Promise((resolve) => {
    execFile(TS_EXE, ["whois", "--json", ip], { encoding: "utf8", timeout: 5000, windowsHide: true }, (err, out) => {
      let ok = false;
      if (!err) try { const w = JSON.parse(out); ok = String(w?.UserProfile?.LoginName ?? "").toLowerCase() === OWNER && !(w?.Node?.Tags?.length); } catch {}
      whoCache.set(ip, { ok, at: Date.now() });
      whoBusy.delete(ip);
      resolve(ok);
    });
  });
  whoBusy.set(ip, p);
  return p;
}
const viaTailnet = (req) => req.socket.localAddress === TS_IP;
const hostOnly = (h) => String(h ?? "").replace(/:\d+$/, "");
// HTTPS through `tailscale serve` (scripts/phone-https.mjs): serve proxies from 127.0.0.1, so the socket looks local. Such a request
// has a Host ending in .ts.net or a Tailscale-User-Login header, and is let in only when that login is the owner's (else 403).
const viaServe = (req) => !viaTailnet(req) && (/\.ts\.net$/i.test(hostOnly(req.headers.host)) || req.headers["tailscale-user-login"] !== undefined);
const serveOwner = (req) => OWNER !== "" && String(req.headers["tailscale-user-login"] ?? "").toLowerCase() === OWNER && /\.ts\.net$/i.test(hostOnly(req.headers.host));
const hostOk = async (req) => viaTailnet(req)
  ? TS_NAMES.has(hostOnly(req.headers.host)) && await ownerDevice(String(req.socket.remoteAddress ?? "").replace(/^::ffff:/, ""))
  : viaServe(req) ? serveOwner(req) : req.headers.host === `127.0.0.1:${PORT}`;
const originOk = (req) => viaTailnet(req) ? req.headers.origin === `http://${req.headers.host}` : viaServe(req) ? req.headers.origin === `https://${req.headers.host}` : req.headers.origin === `http://127.0.0.1:${PORT}`;
// Nobody may put the panel in a frame (clickjacking): both headers go on every response, the page and the API.
// No script-src: the page has inline script.
const SECURITY = { "x-frame-options": "DENY", "content-security-policy": "frame-ancestors 'none'" };
const send = (res, code, body, type = "application/json") => { res.writeHead(code, { ...SECURITY, "content-type": type + "; charset=utf-8", "cache-control": "no-store" }); res.end(typeof body === "string" ? body : JSON.stringify(body)); };
// A file kept in memory and read again when its modified time changes, so live edits to index.html still show.
const fileCache = new Map();
function cachedFile(file, encoding) {
  const m = statSync(file).mtimeMs, hit = fileCache.get(file);
  if (hit && hit.m === m) return hit.v;
  const v = readFileSync(file, encoding); fileCache.set(file, { m, v }); return v;
}
// Home-screen app (PWA): the manifest and the icons (made by scripts/make-web-icons.mjs into server/static/).
const STATIC = {
  "/favicon.png": ["favicon.png", "image/png"], "/apple-touch-icon.png": ["apple-touch-icon.png", "image/png"],
  "/icon-192.png": ["icon-192.png", "image/png"], "/icon-512.png": ["icon-512.png", "image/png"], "/icon-maskable-512.png": ["icon-maskable-512.png", "image/png"],
};
const MANIFEST = JSON.stringify({
  name: "Hever", short_name: "Hever", description: "Steer your background AI coding agents", start_url: "/#overview", scope: "/", display: "standalone",
  background_color: "#16191d", theme_color: "#16191d", // the page's dark colour (index.html theme-color)
  icons: [{ src: "/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" }, { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" }, { src: "/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" }],
});
const sendAsset = (res, type, body) => { res.writeHead(200, { ...SECURITY, "content-type": type, "cache-control": "public, max-age=86400" }); res.end(body); };

const server = http.createServer(async (req, res) => {
  try {
    if (!(await hostOk(req))) return send(res, 403, { error: "bad host" });
    const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
    if (req.method === "GET" && url.pathname === "/") return send(res, 200, cachedFile(PAGE, "utf8"), "text/html");
    if (req.method === "GET" && url.pathname === "/manifest.webmanifest") return sendAsset(res, "application/manifest+json; charset=utf-8", MANIFEST);
    if (req.method === "GET" && STATIC[url.pathname]) {
      let buf = null; try { buf = cachedFile(join(CODE, "static", STATIC[url.pathname][0])); } catch {}
      return buf ? sendAsset(res, STATIC[url.pathname][1], buf) : send(res, 404, { error: "icon not generated: run node scripts/make-web-icons.mjs" });
    }
    if (req.method === "GET" && url.pathname === "/api/help") { let md = null; try { md = cachedFile(HELP, "utf8"); } catch {} return send(res, 200, { md }); }
    if (req.method === "GET" && url.pathname === "/api/ping") return send(res, 200, { ok: true, port: PORT });
    if (url.pathname === "/api/efficiency") {
      if (req.method === "GET") return send(res,200,efficiencyState());
      if (req.method !== "POST") return send(res,405,{error:"Unsupported method"});
      if (!originOk(req)) return send(res,403,{error:"Invalid origin"});
      if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? "")) return send(res,415,{error:"JSON only"});
      let raw="";
      for await (const chunk of req) { raw+=chunk; if(raw.length>100) return send(res,413,{error:"Too large"}); }
      let body;
      try { body=JSON.parse(raw); } catch {}
      if (body?.resetTools === true && Object.keys(body).length === 1) resetTools(DATA,DEMO);
      else if (!setMode(body,DATA,DEMO)) return send(res,400,{error:"Choose Assist, Observe or Off"});
      if (DEMO && body.mode) demoMode=body.mode;
      efficiencyCache=null;
      return send(res,200,efficiencyState());
    }
    if (req.method === "GET" && url.pathname === "/api/state") { if (!cache.data) await refresh(); return send(res, 200, payload()); }
    if (req.method === "GET" && url.pathname === "/api/events") {
      res.writeHead(200, { ...SECURITY, "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
      res.write(`data: ${lastBody ?? JSON.stringify(payload())}\n\n`);
      sub.add(res);
      const ping = setInterval(() => { try { res.write(": keep\n\n"); } catch {} }, 25_000); // a comment line keeps proxies from closing a quiet connection
      req.on("close", () => { sub.delete(res); clearInterval(ping); });
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/activity") {
      const days = Math.min(30, Math.max(1, Number(url.searchParams.get("days")) || 7));
      if (DEMO) return send(res, 200, { days, rows: demo.activity(days) });
      const own = ownActivityAll;
      return send(res, 200, { days, rows: own ? own.filter((r) => Date.parse(r.t) >= Date.now() - days * 864e5).slice(0, 3000) : activity(days, 3000) });
    }
    // Fallback ladder (2026-12-03): what the router would pick for each kind of job now. The brain's `ladder --json`, cached 30 s.
    if (req.method === "GET" && url.pathname === "/api/ladder") {
      if (DEMO) return send(res, 200, demo.ladder());
      if (Date.now() - ladderCache.at > 30_000) {
        const r = await runAp(["ladder", "--json"], 30_000);
        try { ladderCache = { at: Date.now(), v: JSON.parse(r.output) }; } catch { if (!ladderCache.v) return send(res, 200, { error: r.noBrain ? "No brain is set." : "The brain gave no ladder." }); }
      }
      return send(res, 200, ladderCache.v);
    }
    // Where it went (2026-12-09): which jobs used each account's windows. The brain's `usage --json`, asked only when the
    // Accounts page is open, at most once a minute; the brain keeps its own 5 minute cache. A brain without it: no section.
    if (req.method === "GET" && url.pathname === "/api/usage") {
      if (DEMO) return send(res, 200, demo.usage());
      if ((url.searchParams.get("fresh") === "1" || Date.now() - usageCache.at > 60_000) && !usageCache.busy) {
        usageCache.busy = true;
        try {
          const r = await runAp(["usage", "--json"], 60_000);
          let v = null; try { v = JSON.parse(r.output)?.usageBreakdown ?? null; } catch {}
          if (v && Array.isArray(v.accounts)) usageCache.v = v;
          else if (!usageCache.v) usageCache.none = r.noBrain ? "No brain is set." : "The brain gives no usage breakdown.";
          usageCache.at = Date.now();
        } finally { usageCache.busy = false; }
      }
      return send(res, 200, usageCache.v ? { usageBreakdown: usageCache.v } : { error: usageCache.none ?? "Not read yet." });
    }
    if (req.method === "GET" && url.pathname === "/api/log") {
      const kind = url.searchParams.get("kind") ?? "", id = url.searchParams.get("id") ?? "";
      if (DEMO) return send(res, 200, demo.log(kind, id));
      if (id.includes("..")) return send(res, 404, { error: "No log yet." });
      const f = logFile(kind, id);
      if (!f && !BRAIN_DEFAULT && /^[a-z][\w-]{0,19}$/i.test(kind) && /^[\w.-]{0,80}$/.test(id)) { // a custom brain may print its own logs
        const r = await runAp(["log", kind, id], 30_000);
        try { const j = JSON.parse(r.output); return send(res, 200, { name: String(j.name ?? kind), lines: (j.lines ?? []).map(String).slice(-400) }); } catch {}
      }
      if (!f) return send(res, 404, { error: "No log yet." });
      const raw = tailLines(f, kind === "run" || kind === "review" || kind === "handoff" ? 600 : 200, 3_000_000); // a hand-off pack is read from the top: keep all of it
      const lines = (kind === "run" || kind === "review" ? readableLog(raw).slice(-250) : raw).map((l) => (l.length > 700 ? l.slice(0, 700) + " ..." : l));
      return send(res, 200, { name: basename(f), lines });
    }
    // Setup: only on this PC (never through the phone door), never in the demo.
    if (url.pathname === "/api/setup") {
      if (DEMO || !setup) return send(res, 404, { error: "no setup in the demo" });
      if (viaTailnet(req) || viaServe(req) || !/^(::ffff:)?127.0.0.1$/.test(String(req.socket.remoteAddress ?? ""))) return send(res, 403, { error: "Setup works only on this PC. Open the panel at 127.0.0.1 there." });
      if (req.method === "GET") return send(res, 200, await setup.status(url.searchParams.get("fresh") === "1"));
      if (req.method !== "POST") return send(res, 405, { error: "GET or POST" });
      if (!originOk(req)) return send(res, 403, { error: "bad origin" });
      if (!String(req.headers["content-type"] ?? "").startsWith("application/json")) return send(res, 415, { error: "json only" });
      let raw = ""; for await (const ch of req) { raw += ch; if (raw.length > 4000) return send(res, 413, { error: "too big" }); }
      let body; try { body = JSON.parse(raw); } catch { return send(res, 400, { error: "bad json" }); }
      if (!body || typeof body !== "object" || Array.isArray(body)) return send(res, 400, { error: "bad body" });
      const pick = {}; for (const k of ["repo", "assignee", "label", "checkout", "model", "branchPrefix", "trustedAuthors"]) if (typeof body[k] === "string") pick[k] = body[k].slice(0, 300);
      const r = await setup.handle(String(body.step ?? ""), pick);
      if(r.body?.ok && String(body.step).endsWith("Project"))void extraProjects.refresh();
      return send(res, r.code, r.body);
    }
    if (req.method === "POST" && url.pathname === "/api/do") {
      if (!originOk(req)) return send(res, 403, { error: "bad origin" });
      if (!String(req.headers["content-type"] ?? "").startsWith("application/json")) return send(res, 415, { error: "json only" });
      let raw = ""; for await (const ch of req) { raw += ch; if (raw.length > 4000) return send(res, 413, { error: "too big" }); }
      let body; try { body = JSON.parse(raw); } catch { return send(res, 400, { error: "bad json" }); }
      const args = argsFor(String(body.verb), body.args);
      if (!args) return send(res, 400, { ok: false, output: `not allowed: ${String(body.verb).slice(0, 20)}` });
      const r = DEMO ? demo.act(String(body.verb), args) : await runAp([String(body.verb), ...args], 330_000);
      // Start after any in-flight read so a pre-action snapshot cannot confirm the switch.
      const fresh = inflight ? inflight.then(() => refresh(true)) : refresh(true);
      if (r.ok && ["resume", "pause", "stop"].includes(body.verb)) {
        await fresh;
        return send(res, 200, { ...r, state: payload() });
      }
      fresh.catch(() => {});
      if (r.ok && body.verb === "set") wakeAfterSet(String(args[0] ?? ""));
      return send(res, 200, r);
    }
    send(res, 404, { error: "not found" });
  } catch (e) { send(res, 500, { error: String(e.message ?? e).slice(0, 200) }); }
});

// One server only. Two guards, because a busy server can be slow to answer for many seconds (2026-12-08: slow pings made
// every spare start think nothing was running, and they piled up).
// 1) A lock file in DATA: pid plus a heartbeat (the file's modified time). A live pid with a fresh heartbeat means a copy is
//    running, so this one exits. A dead pid or an old heartbeat is stale and is taken over.
// 2) The port check: a port that accepts the connection but answers slowly is still a Hever; only a clear "not Hever" moves on.
const LOCK = join(DATA, "server.lock"), LOCK_FRESH_MS = 3 * 60_000;
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };
function takeLock() {
  if (DEMO) return;
  for (let i = 0; i < 2; i++) {
    try { writeFileSyncReal(LOCK, String(process.pid), { flag: "wx" }); break; } catch (e) {
      if (e.code !== "EEXIST") return; // cannot lock (read-only folder): carry on without
      let pid = 0, fresh = false;
      try { pid = Number(readFileSync(LOCK, "utf8").trim()) || 0; fresh = Date.now() - statSync(LOCK).mtimeMs < LOCK_FRESH_MS; } catch {}
      if (pid && pid !== process.pid && fresh && alive(pid)) { console.error(`another Hever (pid ${pid}) holds ${LOCK}: exiting`); process.exit(0); }
      try { writeFileSyncReal(LOCK, String(process.pid)); break; } catch { return; } // stale: take it over
    }
  }
  const beat = setInterval(() => { try { const t = new Date(); utimesSync(LOCK, t, t); } catch {} }, 30_000); beat.unref();
  process.on("exit", () => { try { if (readFileSync(LOCK, "utf8").trim() === String(process.pid)) unlinkSync(LOCK); } catch {} });
}
// "yes" a Hever answered, "busy" the port took the connection but gave no answer in time, "no" anything else.
async function pitwallAt(p, tries = 3, timeoutMs = 6000) {
  let busy = false;
  for (let i = 0; i < tries; i++) {
    try { const r = await fetch(`http://127.0.0.1:${p}/api/ping`, { signal: AbortSignal.timeout(timeoutMs) }); if ((await r.json()).ok === true) return "yes"; busy = false; }
    catch (e) { busy = e?.name === "TimeoutError" || e?.name === "AbortError"; }
    if (i < tries - 1) await new Promise((r) => setTimeout(r, 500));
  }
  return busy ? "busy" : "no";
}
const isPitwall = async (p, tries, timeoutMs) => (await pitwallAt(p, tries, timeoutMs)) !== "no";
const savedPort = () => { try { return Number(readFileSync(join(DATA, "port.txt"), "utf8").trim()) || null; } catch { return null; } };
takeLock();
{ const p = !DEMO && savedPort(); if (p && await isPitwall(p)) process.exit(0); } // the port in port.txt already answers (or is just slow): nothing to do

function listen(port) {
  PORT = port;
  server.once("error", async (e) => {
    if (e.code !== "EADDRINUSE" || port >= BASE_PORT + 20) { console.error(e); process.exit(1); }
    // The configured port is taken: if that is a Hever (maybe just slow), this copy is a duplicate and exits.
    if (!DEMO && port === BASE_PORT && await isPitwall(port)) process.exit(0);
    listen(port + 1);
  });
  server.listen(port, "127.0.0.1", async () => {
    if (DEMO) console.log(`demo panel: http://127.0.0.1:${port}`);
    else {
      // Never overwrite port.txt while another live Hever is named in it.
      const other = savedPort();
      if (other && other !== port && await isPitwall(other, 2)) console.error(`another Hever answers on port ${other}: leaving port.txt alone`);
      else writeFileSync(join(DATA, "port.txt"), String(port));
    }
    loop(); if (!DEMO) listenTailnet();
  });
}
listen(BASE_PORT);
if(!DEMO){void extraProjects.refresh();setInterval(extraProjects.refresh,180000).unref()}

// Phone door: same handler on the Tailscale address (door.mjs): port 80 (http://<name>), else 47800, back to 80 when it frees.
// The state goes into the payload, and into door.json so ap.mjs --json can raise a needsYou entry.
let phoneDoor = { state: TS_IP && !DEMO ? "starting" : "off", url: null, port: null, holder: null, why: TS_IP ? null : "no phone settings in config.json", at: new Date().toISOString() };
function saveDoor(d) { phoneDoor = d; try { writeFileSync(join(DATA, "door.json"), JSON.stringify(d)); } catch {} }
function listenTailnet() {
  if (!TS_IP || !OWNER) return saveDoor(phoneDoor);
  startDoor({ ip: TS_IP, name: PH.name ?? [...TS_NAMES].find((n) => !/^\d/.test(n)) ?? TS_IP, handler: server.listeners("request")[0], onChange: saveDoor });
  setInterval(() => saveDoor({ ...phoneDoor, at: new Date().toISOString() }), 5 * 60_000); // heartbeat: ap.mjs ignores an old file
}
