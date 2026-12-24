// Hever server. Plain node, no npm. 127.0.0.1 only.
// A "brain" command is the one source of truth: this server reads `<brain> --json` and runs whitelisted
// `<brain> <verb> ...` calls (contract: docs/state-schema.md). It never writes the brain's own files.
// `--demo` (or HEVER_DEMO=1) serves a made-up state instead, and writes no files.
import http from "node:http";
import { execFile } from "node:child_process";
import { readFileSync, writeFileSync as writeFileSyncReal, appendFileSync as appendFileSyncReal, existsSync, statSync, utimesSync, unlinkSync, openSync, readSync, closeSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { loadRouteConfig } from "../core/config.mjs";
import { dataDir } from "../core/paths.mjs";
import { validateRoleSetting } from "../core/provider-settings.mjs";

const DEMO = process.argv.includes("--demo") || process.env.HEVER_DEMO === "1";
const wakeTimers = {};
function wakeAfterSet(ms = 10_000) {
  if (DEMO || process.platform !== "darwin") return;
  clearTimeout(wakeTimers.reviewer);
  wakeTimers.reviewer = setTimeout(() => execFile("launchctl", ["kickstart", `gui/${process.getuid()}/com.hever.reviewer`], () => {}), ms);
}
// The demo never touches disk: these stand-ins make every write below a no-op.
const writeFileSync = DEMO ? () => {} : writeFileSyncReal;
const appendFileSync = DEMO ? () => {} : appendFileSyncReal;

// Code lives in this repo; runtime data (port.txt, history) and config.json live in DATA.
const CODE = dirname(fileURLToPath(import.meta.url)); // import.meta.dirname needs Node 20.11, this works on every 20.x
const DATA = process.env.HEVER_DATA || (DEMO ? join(tmpdir(), "hever-demo") : dataDir());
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
const argPort = (() => { const i = process.argv.indexOf("--port"); return i > 0 ? Number(process.argv[i + 1]) || null : null; })();
const BASE_PORT = argPort ?? (DEMO ? 47810 : CFG.port ?? 47800);
// The brain: a command that prints the state JSON with --json and accepts the whitelisted verbs.
let BRAIN = null;
function setBrain(b) {
  BRAIN = Array.isArray(b) && b.length ? b.map(String) : [process.execPath, join(CODE, "..", "reviewer", "brain.mjs")];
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
if (DEMO) Object.assign(UI, demo.UI, CFG.ui ?? {});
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

// ---- state: the brain's --json plus extras, refreshed in the background ---------------------------
let cache = { at: 0, data: null, error: null };
let ownActivityAll = null;
setBrain(CFG.brain);
let inflight = null;
const sub = new Set();

function runAp(args, timeout = 90_000) {
  return new Promise((resolve) => {
    if (!BRAIN) return resolve({ ok: false, noBrain: true, output: "No brain is set. Add a brain to config.json." });
    // A plain execFile timeout ends only the brain's own process and leaves what it started alive, so the timer
    // kills the whole tree: taskkill /T on Windows, the process group elsewhere (the child is its own group leader).
    // The promise settles once, even if a grandchild keeps the output pipe open after the kill.
    let timer = null, grace = null, done = false, timedOut = false;
    const WIN = process.platform === "win32";
    const finish = (r) => { if (done) return; done = true; clearTimeout(timer); clearTimeout(grace); resolve(r); };
    const slow = () => ({ ok: false, cantStart: false, timedOut: true, output: `the brain took longer than ${Math.round(timeout / 1000)} s and was stopped` });
    const child = execFile(BRAIN[0], [...BRAIN.slice(1), ...args], { encoding: "utf8", windowsHide: true, detached: !WIN, env: { ...process.env, HEVER_DATA: DATA }, maxBuffer: 20_000_000 }, (err, stdout, stderr) => {
      // Killed by our own timer (taskkill exits the child with code 1): that is a slow brain, never "it can't start".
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
// ---- v2 extras: daily stats, usage history, first-seen times for Needs you --------------------
const HIST = join(DATA, "usage-history.jsonl");
const localDay = (ms) => new Date(ms + UI.tzOffsetHours * 3600e3).toISOString().slice(0, 10); // a day in the panel's time zone
function stats(vs) {
  const days = [];
  for (let i = 13; i >= 0; i--) days.push(localDay(Date.now() - i * 864e5));
  const row = Object.fromEntries(days.map((d) => [d, { approve: 0, changes: 0, comment: 0 }]));
  for (const v of vs) { if (v.posted === false || v.event === "SAVED") continue; const r = row[localDay(Date.parse(v.t))]; if (r) r[v.event === "APPROVE" ? "approve" : v.event === "REQUEST_CHANGES" ? "changes" : "comment"]++; }
  return days.map((d) => ({ day: d, ...row[d] }));
}
let lastHist = (() => { const l = tailLines(HIST, 1)[0]; try { return JSON.parse(l).at; } catch { return null; } })();
function recordUsage(ap) {
  const at = ap?.usage?.at;
  if (!at || at === lastHist) return;
  const acc = Object.fromEntries((ap.accounts ?? []).map((a) => [a.key, a.usageError ? null : { week: a.week, five: a.fiveHour }]));
  const row = { at, primary: acc.primary ?? acc[Object.keys(acc).find((k) => k !== "review")] ?? null, review: acc.review ?? null, codex: ap.usage.codex?.week ?? null, agy: ap.usage.agy?.week ?? null,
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
    // A slow or failing brain that worked before keeps the last good panel with the "data is old" mark.
    brainFail = ap ? null : r.noBrain ? "none" : !cache.data && (r.cantStart || r.ok) ? "fails" : null;
    if (brainFail === "fails") brainFail = { reason: "fails", detail: r.output.slice(0, 400) };
    else if (brainFail === "none") brainFail = { reason: "none" };
  }
  if (ap) {
    if (!DEMO) recordUsage(ap);
    const own = ap.extra ?? {};
    ownActivityAll = Array.isArray(own.activityAll) ? own.activityAll.filter((r) => r && typeof r === "object" && Number.isFinite(Date.parse(r.t))).map((r) => ({ t: String(r.t), src: String(r.src ?? "").slice(0, 40), text: String(r.text ?? "").slice(0, 1000) })).sort((a, b) => Date.parse(b.t) - Date.parse(a.t)).slice(0, 5000) : null;
    const vs = own.verdicts ?? [];
    const extra = { verdicts: vs.slice(0, 500), prStatesAt: own.prStatesAt ?? null, me: typeof own.me === "string" ? own.me : null, quality: own.quality && typeof own.quality === "object" ? own.quality : null, stats: own.stats ?? stats(vs), usageHistory: own.usageHistory ?? usageHistory(), activity: own.activity ?? [],
      at: new Date().toISOString(), port: PORT };
    cache = { at: Date.now(), data: { ...ap, needsYou: DEMO ? ap.needsYou : stampNeeds(ap.needsYou), extra }, error: null };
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
const payload = () => ({ ...(cache.data ?? {}), ui: UI, demo: DEMO, setup: DEMO ? null : brainFail, stale: cache.error, servedAt: new Date().toISOString() });
function refresh(force = false) { if (force) forcePush = true; return (inflight ??= build().finally(() => { inflight = null; })); }
async function loop() { for (;;) { await refresh().catch(() => {}); await new Promise((r) => setTimeout(r, POLL_MS)); } } // actions still refresh at once
const POLL_MS = 10_000; // how often the brain's --json is read (docs/state-schema.md says the same)

// ---- actions ------------------------------------------------------------------------------------
const SET_KEYS = new Set(["review.slots", "review.model", "review.criticalModel",
  "route.primary.mode", "route.primary.weekCap", "route.primary.fiveCap", "route.review.mode", "route.review.weekCap", "route.review.fiveCap", "route.codex.weekCap",
  ...(Array.isArray(CFG.setKeys) ? CFG.setKeys.map(String).filter((k) => /^[\w.-]{1,48}$/.test(k)) : [])]); // a custom brain can allow more keys
function argsFor(verb, args) {
  const a = (Array.isArray(args) ? args : []).map(String);
  if (verb === "pr-states") return a.length === 0 ? a : null;
  if (["pause", "resume"].includes(verb)) return a.length === 1 && ["reviews", "all"].includes(a[0]) ? a : null;
  if (verb === "stop") return a.length === 1 && ["reviews", "all"].includes(a[0]) ? a : null;
  if (["review", "review-stop", "approve"].includes(verb) && a.length === 1 && /^[\w.-]+\/[\w.-]+#[1-9]\d{0,8}@[a-f0-9]{40}$/.test(a[0])) return a;
  if (verb === "review" && a.length === 1 && /^[\w.-]+\/[\w.-]+#[1-9]\d{0,8}$/.test(a[0])) return a;
  if (["review", "review-stop"].includes(verb)) return a.length === 1 && /^\d{1,6}$/.test(a[0]) ? a : null;
  if (verb === "alert-dismiss" || verb === "alert-retry") return a.length >= 1 && a.length <= 200 && a.every((k) => /^\w[\w.-]*\/\w[\w.-]*#[1-9]\d{0,8}-[a-f0-9]{7}$/.test(k)) ? a : null;
  if (verb === "order") return a.length === 2 && a[0] === "review" && /^(none|\d{1,6}(,\d{1,6}){0,49})$/.test(a[1]) ? a : null;
  if (verb === "defaults") return a.length === 0 ? a : null;
  if (verb === "meter") return a.length === 0 ? a : null;
  // rule.* keys are the brain's rules catalog (Hever Settings > Rules); the brain checks each against its catalog.
  // A brain's own rule.* setting may hold a comment ("/check", "jenkins rebuild") or a web address with {placeholders}
  // (2026-12-10, CI trigger): one line, no leading "-", up to 400 characters. The brain checks it against its catalog;
  // execFile passes it as one argument with no shell, so spaces and & are safe.
  // A setting that runs something on this PC (a command line) is never set from the panel:
  // refuse any rule key the brain marks readOnly, and any whose last part names a command, whatever the
  // brain says (2026-12-10, CI trigger "Run a command"; the brain refuses it too).
  if (verb === "set" && a.length === 2 && /^route\.roles(?:\.|$)/.test(a[0])) {
    try {
      validateRoleSetting(DEMO ? demo.routeConfig() : loadRouteConfig(), a[0], a[1]);
      return a;
    }
    catch { return null; }
  }
  // Provider definitions and executable/path fields are local-only, even if a custom brain lists them in setKeys.
  if (verb === "set" && a.length === 2 && /(^|\.)(providers?|roles|command|argv|args|executable|shell|cwd|configDir|paths?|meters?|tools|models|timeoutMs|timeoutSeconds|stdin|input|reviewMcpConfig|reviewAllowedTools|engine|capability|checkedBy|jobCost)(\.|$)/i.test(a[0])) return null;
  if (verb === "set" && a.length === 2 && /^rule\./.test(a[0]) && (/command$/i.test(a[0].split(".").at(-1)) || cache.data?.rules?.catalog?.find?.((r) => r?.key === a[0].slice(5))?.readOnly)) return null;
  if (verb === "set") return a.length === 2 && (SET_KEYS.has(a[0]) ? /^[\w.][\w.\/:-]{0,79}$/.test(a[1]) : /^rule\.[\w.]{1,60}$/.test(a[0]) && /^(?!-)[^\x00-\x1f"<>`]{0,400}$/.test(a[1])) ? a : null; // up to 80 safe characters, so vendor/model:free passes; never a leading "-"
  return null;
}

// ---- http -------------------------------------------------------------------------------------
let PORT = BASE_PORT;
const PAGE = join(CODE, "index.html");
const HELP = join(CODE, "..", "docs", "how-it-works.md"); // the How it works page shows this file (the desktop app bundles it next to server/)
const hostOk = (req) => req.headers.host === `127.0.0.1:${PORT}`;
const originOk = (req) => req.headers.origin === `http://127.0.0.1:${PORT}`;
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
  name: "Hever", short_name: "Hever", description: "Steer your background AI coding agents", start_url: "/#reviews", scope: "/", display: "standalone",
  background_color: "#16191d", theme_color: "#16191d", // the page's dark colour (index.html theme-color)
  icons: [{ src: "/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" }, { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" }, { src: "/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" }],
});
const sendAsset = (res, type, body) => { res.writeHead(200, { ...SECURITY, "content-type": type, "cache-control": "public, max-age=86400" }); res.end(body); };

const server = http.createServer(async (req, res) => {
  try {
    if (!hostOk(req)) return send(res, 403, { error: "bad host" });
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
      return send(res, 200, { days, rows: own ? own.filter((r) => Date.parse(r.t) >= Date.now() - days * 864e5).slice(0, 3000) : [] });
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
      if (!BRAIN || id.includes("..") || !/^[a-z][\w-]{0,19}$/i.test(kind) || !/^[\w.-]{0,80}$/.test(id)) return send(res, 404, { error: "No log yet." });
      const r = await runAp(["log", kind, id], 30_000);
      try { const j = JSON.parse(r.output); return send(res, 200, { name: String(j.name ?? kind), lines: (j.lines ?? []).map(String).slice(-400) }); } catch {}
      return send(res, 404, { error: "No log yet." });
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
        if (body.verb === "resume") wakeAfterSet(1_000);
        await fresh;
        return send(res, 200, { ...r, state: payload() });
      }
      fresh.catch(() => {});
      if (r.ok && body.verb === "set") wakeAfterSet();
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
async function heverAt(p, tries = 3, timeoutMs = 6000) {
  let busy = false;
  for (let i = 0; i < tries; i++) {
    try { const r = await fetch(`http://127.0.0.1:${p}/api/ping`, { signal: AbortSignal.timeout(timeoutMs) }); if ((await r.json()).ok === true) return "yes"; busy = false; }
    catch (e) { busy = e?.name === "TimeoutError" || e?.name === "AbortError"; }
    if (i < tries - 1) await new Promise((r) => setTimeout(r, 500));
  }
  return busy ? "busy" : "no";
}
const isHever = async (p, tries, timeoutMs) => (await heverAt(p, tries, timeoutMs)) !== "no";
const savedPort = () => { try { return Number(readFileSync(join(DATA, "port.txt"), "utf8").trim()) || null; } catch { return null; } };
takeLock();
{ const p = !DEMO && savedPort(); if (p && await isHever(p)) process.exit(0); } // the port in port.txt already answers (or is just slow): nothing to do

function listen(port) {
  PORT = port;
  server.once("error", async (e) => {
    if (e.code !== "EADDRINUSE" || port >= BASE_PORT + 20) { console.error(e); process.exit(1); }
    // The configured port is taken: if that is a Hever (maybe just slow), this copy is a duplicate and exits.
    if (!DEMO && port === BASE_PORT && await isHever(port)) process.exit(0);
    listen(port + 1);
  });
  server.listen(port, "127.0.0.1", async () => {
    if (DEMO) console.log(`demo panel: http://127.0.0.1:${port}`);
    else {
      // Never overwrite port.txt while another live Hever is named in it.
      const other = savedPort();
      if (other && other !== port && await isHever(other, 2)) console.error(`another Hever answers on port ${other}: leaving port.txt alone`);
      else writeFileSync(join(DATA, "port.txt"), String(port));
    }
    loop();
  });
}
listen(BASE_PORT);
