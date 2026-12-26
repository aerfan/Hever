// The starter PR reviewer: one tick, run from a scheduler every few minutes. No model runs in this script. It asks
// GitHub which PRs need a review, picks a lane and a model for each, and starts at most `maxParallel` review runs.
//
//   node reviewer/tick.mjs [--config file]
//   node reviewer/tick.mjs --plan     read GitHub, print what it would start and why each PR is skipped, start nothing
//
// By default it is a dry run: a finished review is written to <dataDir>/runs/<run>/review.md and nothing is posted.
// Set "post": true in the config to post it as a plain PR comment.
import { clashTask, versionClashes } from "./clash.mjs";
import { ownDiff } from "./owndiff.mjs";
import { packOld } from "./archive.mjs";
import { scheduleWake, wakeAt } from "./wake.mjs";
import { hint, recordRun, recorded, runKey } from "../core/efficiency.mjs";
import { shrinkLongLines } from "./diffshrink.mjs";
import { partsIndex, splitDiff } from "./diffparts.mjs";
import { codexLimit, familyName, limitInfo, limitedModel, modelPausedUntil, observeClaude, quotaLimit } from '../core/auto.mjs';
import { spawn, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { ANSWERS_RULE, OTHERS_RULE, readOthers } from "./others.mjs";
import { codeCopy, codePlan } from "./code.mjs";
import { appendLog, gh, ghJson, hasFlag, killTree, loadConfig, now, paths, pidUp, prKey, readJson, readText, resetOf, runName, slash, tailText, writeJsonAtomic } from "./common.mjs";
import { backoffMin, claudeSecond, codexDecision, composeReview, earlierTasks, finalVerdict, waitsIn, eligibility, fallbackDecision, orderDecision, pauseIsOver, fallbackIds, fallbackSecond, laneSecond, secondBackups, heldAction, EARLIER_RULE, PREVIOUS_RULE, previousFor, mergeReview, mapDecision, modelFor, MAX_RETRIES, parseReview, parseRun, publishReview, withdrawStale, reviewMode, secondBlocks, onlyNotBlocking, settleTests, splitVerdict } from "./plan.mjs";
import { filesFromDiff, filterDiff, matcher, riskyFiles, triage } from "./triage.mjs";
import { assemble, readFixed, runHeader } from "./prompt.mjs";
import { readCodexStatus, readCodexWeek } from "./codexmeter.mjs";
import { readAgyStatus } from "./agymeter.mjs";
import { startMap } from "./prmap.mjs";
import { keepAwake } from "./awake.mjs";
import { hasCommit, startFetch, waitText } from "./prfetch.mjs";
import { routeNow } from "../core/route.mjs";
import { readUsage } from "../core/meter.mjs";
import { loadRouteConfig, ownClaudeDir } from "../core/config.mjs";
import { missingToolsPrompt, providersFor } from "../core/providers.mjs";
import { activeLimit, clearLimit, hhmm, isLimitError, noteLimit } from "../core/ghlimit.mjs";
import { keepRecent, prStates } from "./prstate.mjs";
import { pairOf } from "./quality.mjs";

// A scheduler (cron) starts us with a minimal PATH. Add the usual folders so gh, git and claude are found.
if (process.platform !== "win32") {
  const extra = ["/opt/homebrew/bin", "/usr/local/bin", join(homedir(), ".local/bin"), join(homedir(), ".npm-global/bin"), dirname(process.execPath)];
  const have = (process.env.PATH || "").split(delimiter);
  process.env.PATH = [...extra.filter((d) => !have.includes(d)), ...have].filter(Boolean).join(delimiter);
}

const PLAN = hasFlag("plan") || hasFlag("dry");
const cfg = loadConfig();
const P = paths(cfg);
const HERE = dirname(fileURLToPath(import.meta.url));
const DAY_MS = 24 * 3600_000;
const MAX_DIFF_CHARS = 400_000;
const log = (l) => appendLog(cfg, l, PLAN);
const oneLine = (s) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, 300);

if (!cfg.repos.length || !cfg.trustedAuthors.length) {
  console.error(`reviewer: set "repos" (owner/name list) and "trustedAuthors" (logins whose PRs may be reviewed) in ${cfg.configFile}.`);
  process.exit(1);
}

const state = readJson(P.state, {});
state.prs ??= {}; state.jobs ??= []; state.history ??= []; state.alerts ??= {}; state.starts ??= [];
const save = () => { if (!PLAN) { mkdirSync(cfg.dataDir, { recursive: true }); writeJsonAtomic(P.state, state); } };
state.dismissedAlerts ??= {};
const alert = (key, text, extra = {}) => { if (state.alerts[key] || state.dismissedAlerts[key]) return; state.alerts[key] = { at: now(), text, ...extra }; log(`ALERT ${key}: ${text}`); };
const LIMIT_WHY = "provider usage or API limit", LIMIT_TRIES = 6;
const control = readJson(P.control, {});
const stops = control.stopPr ?? [], first = control.reviewFirst ?? [];
const consumed = new Set(), completedRepos = new Set();
const matches = (list, repo, n, head) => list.includes(`${prKey(repo,n)}@${head}`) || list.includes(prKey(repo, n)) ||
  (cfg.repos.length === 1 && list.includes(n));
const QUIET_MIN = cfg.caps.quietDeadMinutes; // a running review with no heartbeat for this long counts as dead

// A used-up GitHub limit ends the tick cleanly: note it (core/ghlimit.mjs), log one line, save, exit 0. Every GitHub
// call that can fail passes its error here (or rethrows it) so a limit is never swallowed as "post failed" or a skip.
function limitStop(e) {
  if (!isLimitError(e) || PLAN) return;
  const lim = noteLimit(e, "reviewer");
  if (state.ghLimitLogged !== lim.until) log(`GitHub limit (${lim.bucket}) used up: checks paused until ${hhmm(lim.until)}`);
  state.ghLimitLogged = lim.until;
  save(); process.exit(0);
}

const SHELL_READ = "\n\nHow to read here: use read-only shell commands such as cat, sed -n, head, ls and rg on the files named above and in your working folder. They are allowed, and they are the only way to read in this run; the rule against running commands covers commands that write, install or go online. Do not use GitHub or other online tools: the repository is private, so they answer 404. A review that read no file is thrown away and run again.";

// ---- one tick at a time -------------------------------------------------------------------------------------------
if (!PLAN) {
  mkdirSync(cfg.dataDir, { recursive: true });
  const l = readJson(P.lock, null);
  if (l?.pid && pidUp(l.pid) && Date.now() - l.at < 15 * 60_000) process.exit(0);
  writeFileSync(P.lock, JSON.stringify({ pid: process.pid, at: Date.now() }));
  keepAwake({ on: cfg.keepAwake, pid: process.pid });
  process.on("exit", () => { try { if (readJson(P.lock, {}).pid === process.pid) writeFileSync(P.lock, "{}"); } catch {} });
}

// ---- 1. running jobs: still going, over the limit, or done ----------------------------------------------------------
let me = null, askedMe = false;
function myLogin() {
  if (state.me || askedMe) return state.me ?? me;
  askedMe = true;
  try { me ??= gh(["api", "user", "--jq", ".login"]).trim() || null; } catch {}
  if (/^[A-Za-z0-9-]{1,39}$/.test(me ?? "") && !PLAN) state.me = me;
  return me;
}
const took = (ms) => (ms < 60_000 ? "under 1 min" : `${Math.round(ms / 60_000)} min`);
function finish(j, done) {
  const key = prKey(j.repo, j.number);
  const st = (state.prs[key] ??= {});
  const end = Date.parse(done?.endedAt ?? "");
  const ms = Math.max(0, (Number.isFinite(end) ? end : Date.now()) - Date.parse(j.startedAt)) || 0;
  const minutes = Math.round(ms / 60_000), hitMs = Number.isFinite(end) ? end : Date.now();
  const advice = readJson(join(j.runDir, "guidance.json"), null);
  if (advice && ["received","skipped","failed","timeout","oversize"].includes(advice.state))
    log("Guidance for " + (j.target ?? j.number) + " from " + oneLine(String(advice.provider)) + " " + oneLine(String(advice.model)) + " " + advice.state);
  const output = tailText(join(j.runDir, "run.log"), 400_000);
  if (cfg.router && j.provider === "claude") {
    try { observeClaude(loadRouteConfig(), j.provider, output); } catch {}
  }
  const parsed = parseRun(output);
  const primary = done.primary ?? done.claude;
  const ok = primary?.reason === "ok" && parsed.result && !parsed.error;
  if (ok) {
    const answer = splitVerdict(parsed.result), testsOptional = { optional: cfg.testsOptional !== false };
    const { text: body, ids: testIds } = settleTests(answer.body, testsOptional);
    const first = answer.verdict === "BLOCKERS" && testIds.length && !secondBlocks(body) ? "CONCERNS" : answer.verdict;
    let second = null;
    const backups = Number(j.backups) || 0, sname = done.second?.name ?? j.secondName ?? j.second;
    if (done.codex?.reason === "ok") { const t = readText(join(j.runDir, "codex.md")).trim(); if (t && !/^nothing further\.?$/i.test(t)) second = t; }
    else if (done.second?.reason === "ok") {
      if (j.codex) log(`${key}: the Codex second look did not finish (${done.codex?.reason ?? "not run"}); ${sname} gave it instead`);
      else if (done.second.provider && done.second.provider !== j.second) log(`${key}: the ${j.secondName ?? j.second} second look did not finish; ${sname} gave it instead`);
      const t = readText(join(j.runDir, "second.md")).replace(/^\s*VERDICT:[^\n]*\n?/i, "").trim(); if (t && !/^[`*\s]*nothing further\.?[`*\s]*$/i.test(t)) second = t;
    }
    else if (j.codex && !backups) log(`${key}: the Codex second look did not finish (${done.codex?.reason ?? "not run"}); the review stands without it`);
    else if (j.second || backups) {
      const tried = (done.second?.tried ?? []).map((x) => `${x.name} (${x.reason})`).join(", ") || `${sname} (${done.second?.reason ?? "not run"})`;
      log(`${key}: no second look finished: ${j.codex ? `Codex (${done.codex?.reason ?? "not run"}), ` : ""}${tried}; the review stands without it`);
      for (const x of done.second?.tried ?? [{ provider: j.second, name: sname, reason: done.second?.reason }]) {
        if (x.reason !== "error" || !x.provider) continue;
        const logName = (done.second?.tried ?? []).indexOf(x) > 0 ? `second-${(done.second.tried.indexOf(x)) + 1}.log` : "second.log";
        const slog = readText(join(j.runDir, logName)), mlim = limitInfo(slog, hitMs);
        if (mlim?.family) { const id = limitedModel(mlim, x.model ?? null); log(`${id} is at its usage limit until ${hhmm(pauseModel(id, mlim))}${resetWords(id)}; its second looks wait until then`); continue; }
        const q = x.provider === "codex" ? codexLimit(slog, readCodexStatus(), hitMs) : mlim?.resetsAt ? mlim : quotaLimit(slog, hitMs);
        if (q) log(`${x.name} ${limitWords(pauseProvider(x.provider, q), x.provider)}`);
      }
    }
    if (second) { const s = settleTests(second, testsOptional); second = s.text; testIds.push(...s.ids); }
    if (testIds.length) log(`${key}: ${testIds.length} point${testIds.length === 1 ? " asks" : "s ask"} only for a missing test, so ${testIds.length === 1 ? "it is" : "they are"} optional`);
    const secondBy = done.codex?.reason === "ok" ? "Codex" : done.second?.reason === "ok" ? sname : j.codex ? "Codex" : sname ?? "Codex";
    const soft = onlyNotBlocking(first, body, { optional: cfg.approveOptional !== false });
    if (soft) log(`${key}: the review found only points that need not hold the merge, so it counts as LOOKS_GOOD`);
    const base = soft ? "LOOKS_GOOD" : first;
    if (j.codex && done.codex?.reason === "error") {
      const lim = codexLimit(tailText(join(j.runDir, "codex.log"), 100_000), readCodexStatus(), hitMs);
      if (lim) log(`Codex ${limitWords(pauseProvider("codex", lim), "codex")}`);
    }
    const verdict = finalVerdict({ base, body, second, optional: cfg.approveOptional !== false }), waitsOn = [...new Set([...waitsIn(body), ...waitsIn(second)])];
    if (waitsOn.length) log(`${key}: a point waits on ${waitsOn.map((n) => `#${n}`).join(", ")}${verdict === "LOOKS_GOOD" ? "; nothing here has to change, so it does not hold the approval" : ""}`);
    if (base === "LOOKS_GOOD" && secondBlocks(second)) log(`${key}: the ${secondBy} second look found something to fix before merge, so the review is posted as CONCERNS, not approved`);
    const run = String(j.runDir ?? "").split(/[\\/]/).filter(Boolean).pop() ?? "";
    if (verdict === "CONCERNS" || verdict === "BLOCKERS") { try { me ??= gh(["api", "user", "--jq", ".login"]).trim() || null; } catch {} }
    const notes = [];
    if (cfg.clashes !== false && cfg.checkouts[j.repo]) {
      try {
        const open = (state.lastReport ?? []).filter((r) => r.key?.startsWith(`${j.repo}#`)).map((r) => Number(r.key.split("#")[1]));
        const found = versionClashes({ dir: cfg.checkouts[j.repo], number: j.number, head: j.head, open }).filter((c) => !new RegExp(`#${c.pr}\\b`).test(`${body}\n${second ?? ""}`));
        const t = clashTask(found);
        if (t) { notes.push(t); log(`${key}: ${found.length} version number${found.length === 1 ? " is" : "s are"} also taken by an older open PR`); }
      } catch (e) { log(`${key}: could not check for taken version numbers: ${oneLine(e.message)}`); }
    }
    const text = composeReview({ notes, earlier: earlierTasks(readText(join(j.runDir, "input/previous.md"))), head: j.head, mode: j.mode, lane: j.lane, model: j.model, body, second, run, replaces: cfg.post === true ? j.previous ?? "" : "", base, verdict, author: j.author ?? "", me: me ?? "" });
    const file = join(j.runDir, "review.md");
    writeFileSync(file, text);
    const looked = done.codex?.reason === "ok" || done.second?.reason === "ok";
    const hold = (reason) => {
      const tried = [...new Set([...(st.held?.head === j.head ? st.held.tried ?? [] : []), ...(done.second?.tried ?? []).map((x) => x.provider).filter(Boolean), ...(j.codex && done.codex?.reason !== "ok" ? ["codex"] : [])])];
      st.held = { head: j.head, reason, at: now(), runDir: j.runDir, verdict: first, body, second, secondBy: looked ? secondBy : null, model: j.model, provider: j.provider ?? null, builder: j.builder ?? "claude", fallback: Boolean(j.fallback), lane: j.lane, mode: j.mode, tried, ...(j.previous ? { previous: j.previous } : {}), ...(j.queued ? { queued: true } : {}) };
      delete st.retry;
      state.history = keepRecent([{ at: now(), repo: j.repo, number: j.number, title: j.title, author: j.author ?? null, head: j.head, verdict, lane: j.lane, mode: j.mode, model: j.model, provider: j.provider ?? null, builder: j.builder ?? "claude", second: null, secondOk: looked, tried, posted: false, held: reason === "moved" ? "carry" : "second", file, minutes }, ...state.history]);
    };
    if (cfg.bothLooks !== false && cfg.post === true && !looked) {
      hold("no second look");
      log(`review ${key}: no second look finished, so the first review is not posted alone; it is kept and only the second look runs again`);
      return;
    }
    let pub;
    const secondMissing = Boolean(j.second || backups || j.codex) && done.second?.reason !== "ok" && done.codex?.reason !== "ok";
    try { pub = publishReview({ cfg: j.fallback && (!cfg.fallback.approve || secondMissing) ? { ...cfg, approve: false } : cfg, repo: j.repo, number: j.number, head: j.head, file, ghFn: gh, verdict, run }); }
    catch (e) {
      if (isLimitError(e)) { noteLimit(e, "reviewer"); log(`review ${key} is finished but GitHub's limit is used up: posting waits until it refills`); return "defer"; }
      return failed(j, st, "post failed", oneLine(e.message), ms);
    }
    if (!pub.posted && /moved/.test(pub.why ?? "")) {
      hold("moved");
      log(`review ${key} ended: ${verdict} after ${took(ms)}, not posted because the PR moved; it is carried into the next review of the newest commit`);
      return;
    }
    st.lastHead = j.head;
    delete st.held;
    st.lastReview = { at: now(), verdict, lane: j.lane, mode: j.mode, model: j.model, provider: j.provider ?? null, builder: j.builder ?? "claude", file, posted: pub.posted, approved: Boolean(pub.approved), requested: Boolean(pub.requested), second: Boolean(second), minutes, ...(waitsOn.length ? { waitsOn } : {}) };
    delete st.retry;
    for (const k of Object.keys(state.alerts)) if (k.startsWith(`${key}-`)) delete state.alerts[k];
    const ran = readJson(join(j.runDir, "job.json"), null), codexOk = done.codex?.reason === "ok", secOk = done.second?.reason === "ok";
    const gaveBy = codexOk ? { provider: "codex", name: "Codex", model: ran?.codex?.model ?? null, ok: true } : done.second?.provider ? { provider: done.second.provider, name: sname, model: done.second.model ?? null, ok: secOk } : j.codex ? { provider: "codex", name: "Codex", model: ran?.codex?.model ?? null, ok: false } : j.second ? { provider: j.second, name: sname, model: ran?.second?.model ?? null, ok: secOk } : { provider: null, name: null, model: null, ok: null };
    state.history = keepRecent([{ at: now(), repo: j.repo, number: j.number, title: j.title, author: j.author ?? null, head: j.head, verdict, lane: j.lane, mode: j.mode, model: j.model, provider: j.provider ?? null, builder: j.builder ?? "claude", second: gaveBy.provider, secondName: gaveBy.name, secondModel: gaveBy.model, secondOk: gaveBy.ok, tried: (done.second?.tried ?? []).map((x) => x.provider), posted: pub.posted, approved: Boolean(pub.approved), requested: Boolean(pub.requested), ...(waitsOn.length ? { waitsOn } : {}), ...(j.merged ? { leftOut: j.leftOut ?? 0 } : {}), pair: looked ? pairOf({ first: base, firstTasks: parseReview(body).tasks, secondTasks: parseReview(second).tasks, secondBlocks: secondBlocks(second) }) : null, file, minutes }, ...state.history]);
    if (j.fallback && verdict === "LOOKS_GOOD" && cfg.approve && pub.posted) log(pub.approved ? `${key}: approved by a fallback review${codexOk || secOk ? ` with ${secondBy}'s finished second look` : ", with no second look (no provider had room)"}` : !cfg.fallback.approve ? `${key}: posted as a comment, not approved: fallback reviews cannot approve (Settings: Fallback reviews can approve)` : secondMissing ? `${key}: posted as a comment, not approved: a fallback review approves only when a second look finishes, and none did` : `${key}: posted as a comment, not approved`);
    log(`review ${key} ended: ${verdict} (${j.lane} lane, ${j.mode}, ${j.model})${pub.approved ? " [approved]" : pub.requested ? " [changes requested]" : pub.posted ? "" : ` [not posted: ${pub.why}]`} after ${took(ms)}`);
    return;
  }
  const lim = primary?.reason !== "stopped" ? limitInfo(output, hitMs) : null;
  if (lim?.family) {
    const id = limitedModel(lim, j.model), until = pauseModel(id, lim);
    log(`${id} is at its usage limit until ${hhmm(until)}${resetWords(id)}; its reviews wait until then`);
    return;
  }
  const limitKey = j.provider || (cfg.router ? null : "claude");
  const reset = limitKey && primary?.reason !== "stopped" && (lim || (j.provider && primary?.reason === "error" ? (limitKey === "codex" && codexLimit(output, readCodexStatus(), hitMs)) || quotaLimit(output, hitMs) : null));
  if (reset) {
    const until = pauseProvider(limitKey, reset);
    log(`Review ${key} starts again when there is room. ${limitKey} ${limitWords(until, limitKey)}`);
    return;
  }
  const why = primary?.reason === "timeout" ? "hard time limit" : primary?.reason === "silence" ? `silent for ${cfg.caps.silenceMinutes} minutes` : primary?.reason === "stopped" ? "stopped" : parsed.limit ? LIMIT_WHY : parsed.error ? "provider error" : "no review came back";
  failed(j, st, why, "", ms);
}
function noteReset(id, was, { until, resetsAt }) {
  const old = Date.parse(was) || 0;
  if (until > old) (state.limitResets ??= {})[id] = { resetsAt: resetsAt ? new Date(resetsAt).toISOString() : null, retryAt: new Date(until).toISOString(), hitAt: now() };
  return new Date(Math.max(old, until)).toISOString();
}
function resetWords(id) {
  const at = state.limitResets?.[id]?.resetsAt;
  return at ? ` (it resets at ${hhmm(at)})` : "";
}
function limitWords(until, id) {
  return `is at its usage limit${resetWords(id) || " (no reset time given)"}; it is tried again at ${hhmm(until)}`;
}
function pauseModel(id, lim) {
  const at = noteReset(id, state.modelPauses?.[id], lim);
  (state.modelPauses ??= {})[id] = at;
  return at;
}
function pauseProvider(id, lim) {
  const at = noteReset(id, state.providerPauses?.[id], lim);
  (state.providerPauses ??= {})[id] = at;
  return at;
}
async function liftPauses() {
  const ids = Object.keys(state.providerPauses ?? {}).filter((id) => Date.parse(state.providerPauses[id]) > Date.now() && state.limitResets?.[id]?.hitAt);
  if (!ids.length) return;
  const others = ids.some((id) => id !== "claude") ? fallbackOptions() : [];
  for (const id of ids) {
    const status = id === "claude" ? await claudeStatus() : others.find((o) => o.id === id)?.status;
    const { hitAt } = state.limitResets[id], pausedUntil = state.providerPauses[id];
    if (!pauseIsOver({ pausedUntil, hitAt, lastLift: state.pauseLifts?.[id]?.at, status })) continue;
    (state.pauseLifts ??= {})[id] = { at: now(), was: pausedUntil };
    delete state.providerPauses[id];
    delete state.limitResets[id];
    log(`${{ claude: "Claude", codex: "Codex", agy: "Antigravity" }[id] ?? id} has room again (week at ${Math.round(status.week * 100)}%), so its pause until ${hhmm(pausedUntil)} is lifted early`);
  }
}
async function claudeStatus() {
  const all = Object.values((await readUsage().catch(() => null))?.accounts ?? {}).filter((a) => !a.error);
  if (!all.length || all.some((a) => typeof a.week !== "number")) return null;
  return { at: all.map((a) => a.readAt).sort()[0], week: Math.max(...all.map((a) => a.week)), five: Math.max(...all.map((a) => a.fiveHour ?? 0)), blocked: null };
}
function failed(j, st, why, extra, ms) {
  const key = prKey(j.repo, j.number);
  if (why === "stopped") { st.skipHead = j.head; log(`review ${key} ended: stopped after ${took(ms)}`); return; }
  const same = st.retry?.head === j.head, limits = (same ? Number(st.retry.limits) || 0 : 0) + 1;
  if (why === LIMIT_WHY && limits <= LIMIT_TRIES) {
    st.retry = { head: j.head, n: same ? st.retry.n ?? 0 : 0, limits, until: new Date(Date.now() + backoffMin(limits) * 60_000).toISOString(), reason: "a usage limit, tried again later", ...(j.queued ? { queued: true } : {}) };
    log(`review ${key} ended: hit a usage limit after ${took(ms)}; not counted as a failed try, it starts again in ${backoffMin(limits)} min`);
    return;
  }
  const keepLimits = why === LIMIT_WHY;
  if (keepLimits) why = `a usage or API limit ${LIMIT_TRIES} times in a row`;
  const n = (st.retry?.head === j.head ? st.retry.n : 0) + 1;
  st.retry = { head: j.head, n, until: new Date(Date.now() + backoffMin(n) * 60_000).toISOString(), reason: why, ...(keepLimits ? { limits } : {}), ...(j.queued ? { queued: true } : {}) };
  log(`review ${key} ended: failed (${why}${extra ? `: ${extra}` : ""}) after ${took(ms)}, retry ${n} of ${MAX_RETRIES} in ${backoffMin(n)} min`);
  if (n >= MAX_RETRIES) alert(`${key}-${String(j.head).slice(0, 7)}`, `The review of ${key} failed ${n} times on its latest push (${why}). It waits for a new push.`, { pr: key, head: j.head, why, n });
}

const stillRunning = [];
for (const j of state.jobs) {
  let done = readJson(join(j.runDir, "done.json"), null);
  const key = prKey(j.repo, j.number);
  if (!PLAN && matches(stops, j.repo, j.number, j.head)) {
    if (!done && pidUp(j.pid)) killTree(j.pid);
    (state.prs[key] ??= {}).skipHead = j.head;
    consumed.add(`${key}@${j.head}`);
    consumed.add(j.number);
    continue;
  }
  if (!done) {
    const quiet = (Date.now() - Date.parse(readJson(join(j.runDir, "heartbeat.json"), null)?.at ?? j.startedAt)) / 60_000;
    const over = (Date.now() - Date.parse(j.startedAt)) / 60_000 > j.minutes + ((j.codex || j.second ? 1 : 0) + (Number(j.backups) || 0)) * (j.secondMinutes ?? cfg.codex.minutes ?? 15) + 5;

    const stopAll = Date.parse(control.stoppedAt ?? 0) > Date.parse(j.startedAt);
    if (PLAN) { stillRunning.push(j); continue; }
    if (pidUp(j.pid) && quiet <= QUIET_MIN && !over && !stopAll) { stillRunning.push(j); continue; }
    if (pidUp(j.pid)) killTree(j.pid);
    done = { primary: { code: null, reason: stopAll ? "stopped" : over ? "timeout" : quiet > QUIET_MIN ? "silence" : "error" } };
    if (!pidUp(j.pid) && !stopAll && !over && quiet <= QUIET_MIN) done.primary.reason = "error";
  }
  if (PLAN) continue;
  // A finished review that must be posted waits while GitHub's limit is used up (nothing is lost: done.json stays).
  if (cfg.post && (done.primary ?? done.claude)?.reason === "ok" && activeLimit()) { stillRunning.push(j); continue; }
  if (finish(j, done) === "defer") stillRunning.push(j);
}
if (!PLAN) { state.jobs = stillRunning; save(); }

// A used-up GitHub limit pauses new checks until it refills, logged once (core/ghlimit.mjs). Running reviews were
// already finished or kept above.
{
  const lim = activeLimit();
  if (lim) {
    if (state.ghLimitLogged !== lim.until) { log(`GitHub limit (${lim.bucket}) used up: checks paused until ${hhmm(lim.until)}`); state.ghLimitLogged = lim.until; }
    save(); process.exit(0);
  }
}

const dismissNow = (control.dismissAlerts ?? []).filter((k) => typeof k === "string"), againNow = (control.retryAlerts ?? []).filter((k) => typeof k === "string");
const ALERT_KEY = /^([\w.-]+\/[\w.-]+)#(\d+)-([0-9a-f]{7})$/;
{
  for (const k of [...dismissNow, ...againNow]) delete state.alerts[k];
  for (const k of dismissNow) state.dismissedAlerts[k] = now();
  for (const k of againNow) {
    const m = ALERT_KEY.exec(k), st = m && state.prs[`${m[1]}#${m[2]}`];
    if (!st) continue;
    if (st.retry && String(st.retry.head).startsWith(m[3])) delete st.retry;
    if (st.skipHead && String(st.skipHead).startsWith(m[3])) delete st.skipHead;
  }
  let dropped = 0, cleared = 0;
  for (const [k, a] of Object.entries(state.alerts)) if (String(a?.text ?? "").includes(`(${LIMIT_WHY})`)) { delete state.alerts[k]; dropped++; }
  for (const st of Object.values(state.prs)) if (st?.retry?.reason === LIMIT_WHY) { delete st.retry; cleared++; }
  if (dropped || cleared) log(`usage limit failures are no longer alerts: dropped ${dropped} alert${dropped === 1 ? "" : "s"} and cleared ${cleared} retry wait${cleared === 1 ? "" : "s"}, so those PRs are reviewed again`);
  for (const [k, at] of Object.entries(state.dismissedAlerts)) if (Date.now() - Date.parse(at) > 30 * DAY_MS) delete state.dismissedAlerts[k];
}

// ---- 2. which PRs need a review -----------------------------------------------------------------------------------------
const report = [];
const openHeads = new Map();
const candidates = [];
const wouldWithdraw = [];
function withdrawOnPush(repo, pr) {
  const key = prKey(repo, pr.number), st = state.prs[key];
  if (cfg.post !== true || cfg.withdrawOnPush === false || !st?.lastReview?.posted || !st.lastHead || st.lastHead === pr.headRefOid || st.withdrawnFor === pr.headRefOid) return;
  if (PLAN) return wouldWithdraw.push({ key, head: pr.headRefOid, lastHead: st.lastHead });
  let r;
  try {
    me ??= gh(["api", "user", "--jq", ".login"]).trim();
    if (!me) throw new Error("cannot verify the posting identity");
    r = withdrawStale({ repo, number: pr.number, head: pr.headRefOid, ghFn: gh, me, isLimit: isLimitError });
  } catch (e) { limitStop(e); st.withdrawnFor = pr.headRefOid; return log(`${key}: could not withdraw older reviews after a push: ${oneLine(e.message)}`); }
  st.withdrawnFor = pr.headRefOid;
  if (r.withdrawn) log(`${key}: withdrew ${r.withdrawn} older review${r.withdrawn === 1 ? "" : "s"} after the push to ${String(pr.headRefOid).slice(0, 7)}`);
  if (r.error) log(`${key}: could not withdraw an older review after a push: ${oneLine(r.error.message)}`);
}
for (const repo of cfg.repos) {
  let prs;
  try { prs = ghJson(["pr", "list", "-R", repo, "--state", "open", "--limit", "10000", "--json", "number,title,author,isDraft,headRefOid,updatedAt,labels,url"]); }
  catch (e) {
    limitStop(e);
    log(`could not list PRs of ${repo}: ${oneLine(e.message)}`); report.push({ repo, error: oneLine(e.message) }); continue;
  }
  if (!PLAN) { const was = clearLimit(); if (was) log(`GitHub limit over: checks running again (paused since ${hhmm(was.since)})`); }
  if (prs.length < 10000) completedRepos.add(repo);
  else report.push({ repo, error: "Showing first 10,000 open PRs. Some work may be hidden." });
  for (const pr of prs) {
    const key = prKey(repo, pr.number);
    openHeads.set(key, pr.headRefOid);
    const st = state.prs[key];
    if (!PLAN && st?.seen?.head !== pr.headRefOid) (state.prs[key] ??= {}).seen = { head: pr.headRefOid, at: now() };
    withdrawOnPush(repo, pr);
    if (state.jobs.some((j) => j.repo === repo && j.number === pr.number)) { report.push({ key, why: "a review is running" }); continue; }
    if (matches(stops, repo, pr.number, pr.headRefOid) && !PLAN) { (state.prs[key] ??= {}).skipHead = pr.headRefOid; report.push({ key, why: "skipped from the panel until the next push" }); continue; }
    let e = eligibility(pr, state.prs[key] ?? st, cfg, Date.now(), { picked: matches(first, repo, pr.number, pr.headRefOid) }); // Do next beats a retry wait
    const asked = matches(first, repo, pr.number, pr.headRefOid) || [state.prs[key]?.held, state.prs[key]?.retry].some((x) => x?.queued && x.head === pr.headRefOid);
    if ((e.ok || e.coolingUntil) && !asked && cfg.ownPrs !== true && String(pr.author?.login ?? "").toLowerCase() === String(myLogin() ?? "").toLowerCase()) e = { ok: false, why: "you opened this PR" };
    report.push({ key, head: pr.headRefOid, title: oneLine(pr.title), author: pr.author?.login ?? null, ok: e.ok, why: e.why, ...(e.coolingUntil ? { coolingUntil: e.coolingUntil } : {}) });
    if (e.ok && !PLAN && state.prs[key]?.skipHead === pr.headRefOid) delete state.prs[key].skipHead;
    if (e.ok) candidates.push({ repo, pr, st });
  }
}
{
  const ps = readJson(join(cfg.dataDir, "pr-states.json"), null)?.prs ?? {};
  let gone = 0, moved = 0;
  for (const k of Object.keys(state.alerts)) {
    const m = ALERT_KEY.exec(k);
    if (!m) continue;
    const pk = `${m[1]}#${m[2]}`, ended = ["MERGED", "CLOSED"].includes(ps[pk]?.state), head = openHeads.get(pk);
    if (ended || (completedRepos.has(m[1]) && !head)) { delete state.alerts[k]; gone++; }
    else if (head && !head.startsWith(m[3])) { delete state.alerts[k]; moved++; }
  }
  if (gone || moved) log(`cleared ${gone + moved} alert${gone + moved === 1 ? "" : "s"}: ${gone} for merged or closed PRs, ${moved} for commits that a newer push replaced`);
}
const picked = c => matches(first, c.repo, c.pr.number, c.pr.headRefOid);
const queuedHead = (repo, pr) => { const s = state.prs[prKey(repo, pr.number)]; return matches(first, repo, pr.number, pr.headRefOid) || [s?.held, s?.retry].some((x) => x?.queued && x.head === pr.headRefOid); };
const pickRank = (c) => { if (!picked(c)) return Infinity; const i = first.findIndex((x) => matches([x], c.repo, c.pr.number, c.pr.headRefOid)); return i < 0 ? first.length : i; };
const byPick = (a, b) => { const x = pickRank(a), y = pickRank(b); return x === y ? 0 : x - y; };
candidates.sort((a, b) => byPick(a, b) || Date.parse(a.pr.updatedAt) - Date.parse(b.pr.updatedAt));
candidates.forEach((c, i) => { const row = report.find((r) => r.key === prKey(c.repo, c.pr.number)); if (row) row.turn = i; });

// ---- 3. prepare and start ---------------------------------------------------------------------------------------------
// Everything a run needs, decided here: the diff (full, or only what changed since the last reviewed head), the lane,
// the model, whether Codex and the PR map take part.
const fallbackSeen = new Map();
function dayStatus(id) {
  const since = Date.now() - 864e5, cap = Number(cfg.fallback?.caps?.[id]?.dayReviews ?? 10);
  const n = (state.history ?? []).filter((h) => (h.provider === id || h.second === id || h.tried?.includes(id)) && Date.parse(h.at) > since).length + (state.jobs ?? []).filter((j) => j.provider === id || j.second === id).length;
  return { five: null, week: null, day: n, dayCap: cap, blocked: n >= cap ? `daily cap of ${cap} reviews reached` : null };
}
function backfillEfficiency(limit = 60) {
  const have = recorded(), since = Date.now() - 30 * 864e5;
  let n = 0;
  for (const d of readdirSync(cfg.runsDir)) {
    if (n >= limit) break;
    const dir = slash(join(cfg.runsDir, d)), done = readJson(join(dir, "done.json"), null);
    if (!done) continue;
    const job = readJson(join(dir, "job.json"), null), repo = job?.repo ?? String(readJson(join(dir, "receipt.json"), null)?.pr ?? "").split("#")[0];
    if (!job || !/^[\w.-]+\/[\w.-]+$/.test(repo)) continue;
    for (const [f, model, ok] of [["run.log", job.model, (done.primary ?? done.claude)?.reason === "ok"], ["second.log", job.second?.model, done.second?.reason === "ok"], ["codex.log", job.codex ? job.codex.model || "codex" : null, done.codex?.reason === "ok"]]) {
      const log = slash(join(dir, f));
      if (!model || have.has(runKey(log)) || !existsSync(log) || statSync(log).mtimeMs < since) continue;
      if (recordRun({ repo, kind: "review", model, logFile: log, ok, assisted: f === "run.log" && !!job.assisted })) n++;
    }
  }
  return n;
}

function atOnce(id) { return Math.max(1, Math.floor(Number(cfg.fallback?.caps?.[id]?.atOnce ?? 1)) || 1); }
function hasRoom(id) { return state.jobs.filter((j) => !j.secondOnly && (j.provider ?? "claude") === id).length < atOnce(id); }
function checkoutSlot(repo) {
  const base = cfg.checkouts[repo], used = new Set(state.jobs.filter((j) => j.repo === repo && j.checkout).map((j) => j.checkoutDir ?? base));
  for (let i = 0; i < Math.max(1, cfg.maxParallel); i++) { const dir = i ? `${base}-${i + 1}` : base; if (!used.has(dir)) return dir; }
  return null;
}
function secondOrder(options) {
  const since = Date.now() - 3 * 3600_000, recent = (id) => (state.history ?? []).filter((h) => Date.parse(h.at) > since && (h.second === id || h.tried?.includes(id))).slice(0, 3);
  const flaky = (id) => recent(id).filter((h) => h.second !== id || h.secondOk === false).length >= 2;
  return [...options.filter((o) => !flaky(o.id)), ...options.filter((o) => flaky(o.id))];
}

function fallbackOptions() {
  let providers = [];
  try { providers = providersFor(loadRouteConfig()); } catch {}
  return fallbackIds(cfg.fallback).filter((id) => id !== "claude").map((id) => {
    const provider = providers.find((x) => x.id === id) ?? null;
    if (!fallbackSeen.has(id)) {
      const exe = (provider?.command ?? []).find((a) => !/(^|[\\/])(node|quiet-run\.mjs|opencode-run\.mjs)(\.exe)?$/.test(a)) ?? "", bin = String(exe).split(/[\\/]/).pop().replace(/\.exe$/, "");
      fallbackSeen.set(id, bin === "codex" ? readCodexStatus() : bin === "agy" ? readAgyStatus({ command: exe }) : provider?.daily === true ? dayStatus(id) : null);
    }
    return { id, provider, status: fallbackSeen.get(id), pausedUntil: state.providerPauses?.[id], modelPauses: state.modelPauses };
  });
}

async function prepare({ repo, pr, st }) {
  const files = ghJson(["pr", "view", String(pr.number), "-R", repo, "--json", "files"]).files.map((f) => ({ path: f.path, additions: f.additions, deletions: f.deletions }));
  let { mode, since } = reviewMode(st, pr.headRefOid, true);
  let diff = "", deltaFiles = null, own = null;
  if (mode === "delta") {
    own = ownDiff({ dir: cfg.checkouts[repo], since, head: pr.headRefOid });
    if (own) diff = own.diff;
    else try { diff = gh(["api", "-H", "Accept: application/vnd.github.diff", `repos/${repo}/compare/${since}...${pr.headRefOid}`]); } catch (e) { if (isLimitError(e)) throw e; ({ mode, since } = reviewMode(st, pr.headRefOid, false)); }
    if (mode === "delta" && !diff.trim()) { own = null; ({ mode, since } = reviewMode(st, pr.headRefOid, false)); }
  }
  if (mode === "full") {
    try { diff = gh(["pr", "diff", String(pr.number), "-R", repo]); }
    catch (e) { if (isLimitError(e)) throw e; return { skip: `GitHub could not give the diff (${oneLine(e.message)})` }; }
  }
  if (mode === "delta") deltaFiles = filesFromDiff(diff);
  const t = triage(files, cfg.triage, mode === "delta" ? { lines: triage(deltaFiles, cfg.triage).lines, changed: deltaFiles } : {});
  const laneHold = t.base && !cfg.router ? modelPausedUntil(state.modelPauses, modelFor(cfg, t.lane)) : null;
  if (laneHold) {
    t.reasons = [...t.base.reasons, `${t.reasons[0]}, but ${familyName(modelFor(cfg, t.lane))} is at its limit until ${hhmm(laneHold)}`];
    t.lane = t.base.lane;
  }
  let risky = t.riskyFiles;
  if (t.huge && mode === "delta") risky = riskyFiles(deltaFiles.filter((f) => !matcher(cfg.triage.ignorePaths)(f.path)), cfg.triage);
  let useDiff = shrinkLongLines(t.huge ? filterDiff(diff, risky) : diff);
  if (useDiff.length > MAX_DIFF_CHARS) useDiff = `${useDiff.slice(0, MAX_DIFF_CHARS)}\n\n[the diff was cut here at ${MAX_DIFF_CHARS} characters]\n`;
  const busy = new Set(state.jobs.map((j) => j.provider ?? "claude").filter((id) => !hasRoom(id)));
  if (!cfg.router && Date.parse(state.providerPauses?.claude) > Date.now()) busy.add("claude");
  const fb = !cfg.router ? orderDecision({ cfg, lane: t.lane, claudeFull: claudeFull || busy.has("claude"), claudeWeekPct: busy.has("claude") ? 100 : weekUsed, claudeFivePct: busy.has("claude") ? 100 : fiveUsed, options: fallbackOptions().filter((o) => !busy.has(o.id)) }) : null;
  const held = state.prs[prKey(repo, pr.number)]?.held ?? null, act = heldAction(held, pr.headRefOid);
  let route = fb ? (fb.use ? fb.route : { hold: true, why: fb.why, waitUntil: null }) : cfg.router ? await routeNow({ kind: "review", size: t.lane }, { running: state.jobs.length, providerPauses: state.providerPauses }).catch((e) => ({ hold: true, why: `provider routing failed: ${oneLine(e.message)}`, waitUntil: null })) : null;
  if (act === "second") route = held.provider ? { kind: "review", size: t.lane, provider: held.provider, account: held.provider, builder: held.builder, model: held.model, fallback: held.fallback } : null;
  const model = act === "second" ? held.model : route?.model || modelFor(cfg, t.lane);
  const modelHold = act === "second" ? null : modelPausedUntil(state.modelPauses, model);
  if (modelHold) return { wait: `waits: ${familyName(model)} at its usage limit until ${hhmm(modelHold)}`, waitModel: model, waitUntil: modelHold, waitLane: t.lane };
  const week = cfg.codex.enabled ? readCodexWeek() : null;
  const cx = codexDecision({ lane: t.lane, cfg, weekUsedPct: week?.weekUsedPct ?? null, primaryBuilder: route?.builder ?? "claude" });
  if (act === "second" && cx.use && held.tried?.includes("codex")) { cx.use = false; cx.why = "Codex already failed this second look"; }
  // An explicitly configured second look keeps its own spend policy.
  if (route?.advisor?.provider === "codex" && cfg.codex.enabled) delete route.advisor;
  if (cx.use && Date.parse(state.providerPauses?.codex) > Date.now()) {
    cx.use = false;
    cx.why = "Codex is waiting for its quota reset";
  }
  const mp = mapDecision({ cfg });
  const primaryId = route?.provider ?? "claude";
  const pref = laneSecond({ cfg, lane: t.lane, primary: primaryId, primaryModel: route?.model ?? null, options: secondOrder(fallbackOptions()) });
  if (pref && cx.use) { cx.use = false; cx.why = pref.why; }
  const skipBase = [...(primaryId === "claude" && !pref ? ["codex"] : []), ...(act === "second" ? held.tried ?? [] : [])];
  const claudeModel = modelFor(cfg, t.lane), claudeBusy = busy.has("claude") || state.jobs.filter((j) => (!j.secondOnly && (j.provider ?? "claude") === "claude") || j.second === "claude").length >= atOnce("claude");
  const fromClaude = pref || cx.use || (act === "second" && held.tried?.includes("claude")) ? null : claudeSecond({ cfg, lane: t.lane, primary: primaryId, on: fallbackIds(cfg.fallback).includes("claude"), busy: claudeBusy, full: claudeFull, pausedUntil: modelPausedUntil(state.modelPauses, claudeModel), name: familyName(claudeModel) });
  const second = pref ?? fromClaude ?? (cx.use ? { use: false, why: "Codex gives the second look" } : fallbackSecond({ cfg, lane: t.lane, primary: primaryId, primaryModel: route?.model ?? null, options: secondOrder(fallbackOptions()), skip: skipBase }));
  const backups = secondBackups({ cfg, lane: t.lane, primary: primaryId, primaryModel: route?.model ?? null, options: secondOrder(fallbackOptions()), skip: [...skipBase, ...(second.use ? [second.provider] : [])] });
  if (act === "second" && !cx.use && !second.use && !backups.length) {
    if (!PLAN && held.tried?.length) held.tried = [];
    return { skip: "the first review is kept and waits for a second look with room", holdSecond: true };
  }
  return { repo, pr, st, files, mode, since, merged: Boolean(own?.merged), leftOut: own?.leftOut ?? 0, partial: Boolean(t.huge || useDiff.length > MAX_DIFF_CHARS), tri: { ...t, riskyFiles: risky }, diff: useDiff, route, model, codex: cx, second, backups, map: act === "second" ? { use: false, why: "second look only" } : mp, secondOnly: act === "second" ? held : null, earlier: act === "carry" ? held : null };
}

let codeNow;
const codeFor = () => codeNow !== undefined ? codeNow : (codeNow = codeCopy({ code: cfg.code, state, log, plan: PLAN, run: (args) => execFileSync("git", args, { timeout: 90_000, encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "pipe"] }) }));
const routeList = () => { try { return providersFor(loadRouteConfig()); } catch { return []; } };
const codexFastOn = () => Boolean(cfg.codex?.fast) && (!cfg.codex.fastUntil || Date.now() <= Date.parse(`${cfg.codex.fastUntil}T23:59:59`));
function startJob(p) {
  const { repo, pr, tri } = p;
  const key = prKey(repo, pr.number);
  const co = p.slot ?? (cfg.checkouts[repo] || "");
  if (co && !existsSync(co)) execFileSync("git", ["-C", cfg.checkouts[repo], "worktree", "add", "--quiet", "--detach", co], { timeout: 120_000, windowsHide: true });
  if (co) { // a throwaway clone: put it on the PR head
    execFileSync("git", ["-C", co, "checkout", "--quiet", "--force", "--detach", pr.headRefOid], { timeout: 120_000, windowsHide: true });
  }
  let runDir = join(cfg.runsDir, runName(repo, pr.number, pr.headRefOid));
  for (let i = 2; existsSync(runDir); i++) runDir = join(cfg.runsDir, `${runName(repo, pr.number, pr.headRefOid)}-${i}`);
  runDir = slash(runDir);
  const inputDir = `${runDir}/input`;
  mkdirSync(inputDir, { recursive: true });
  writeFileSync(`${inputDir}/diff.patch`, p.diff);
  const parts = splitDiff(p.diff);
  mkdirSync(`${inputDir}/parts`, { recursive: true });
  for (const part of parts) writeFileSync(`${inputDir}/parts/${part.name}`, part.text);
  writeFileSync(`${inputDir}/files.txt`, partsIndex(parts));
  let commits = "", answersFile = null;
  try { commits = gh(["api", `repos/${repo}/pulls/${pr.number}/commits?per_page=100`, "--jq", '.[] | .sha[0:12] + " " + (.commit.message | split("\\n")[0])']).trim(); } catch {}
  if (commits) writeFileSync(`${inputDir}/commits.txt`, `${commits}\n`);
  let othersFile = null;
  if (cfg.others?.enabled) {
    try {
      me ??= gh(["api", "user", "--jq", ".login"]).trim();
      const { notes, answers } = readOthers({ ghJson, repo, number: pr.number, head: pr.headRefOid, me, author: pr.author?.login ?? "" });
      if (answers) { answersFile = `${inputDir}/answers.md`; writeFileSync(answersFile, `${answers}\n`); }
      if (notes) { othersFile = `${inputDir}/others.md`; writeFileSync(othersFile, `${notes}\n`); }
    } catch (e) { log(`${key}: could not read the other reviewers' points: ${oneLine(e.message)}`); }
  }
  writeFileSync(`${runDir}/settings.json`, JSON.stringify({ disableAllHooks: true })); // headless runs never run your hooks
  const hdrArgs = { repo, number: pr.number, head: pr.headRefOid, lane: tri.lane, mode: p.mode, since: p.since, merged: p.merged, diffFile: `${inputDir}/diff.patch`, inputDir, noShell: !p.route || (p.route.builder ?? "claude") === "claude", commitsFile: commits ? `${inputDir}/commits.txt` : "", diffBig: p.diff.length > 80_000, diffLines: tri.lines, huge: tri.huge, riskyFiles: tri.riskyFiles ?? [], fileCount: p.files.length, checkout: Boolean(co), checkoutDir: co || null, mapFile: p.map.use ? `${inputDir}/map.md` : "", title: pr.title, files: p.files };
  if (othersFile) hdrArgs.othersRule = OTHERS_RULE(othersFile);
  if (answersFile) hdrArgs.answersRule = ANSWERS_RULE(answersFile);
  const code = codeFor();
  const cp = codePlan({ code, route: p.route, providers: code ? routeList() : [], second: p.second?.use ? p.second.provider : null, backups: (p.backups ?? []).map((b) => b.provider), noShell: cfg.fallback.noShell ?? [], secondOnly: Boolean(p.secondOnly) });
  const codeRule = cp.rule, primaryCode = cp.primary;
  if (p.earlier) {
    const e = p.earlier, f = `${inputDir}/earlier.md`;
    writeFileSync(f, [`Earlier review of ${String(e.head).slice(0, 7)} (${e.model}), not posted because the PR moved:`, "", `VERDICT: ${e.verdict}`, "", mergeReview({ body: e.body, second: e.second, base: e.verdict }), ""].join("\n"));
    hdrArgs.earlierRule = EARLIER_RULE(f, e.head);
  }
  const last = state.prs[key], prevHead = previousFor({ cfg, st: last, head: pr.headRefOid, earlier: p.earlier, secondOnly: p.secondOnly });
  const again = !prevHead && p.secondOnly?.previous && last?.lastReview?.posted === true && last.lastHead === p.secondOnly.previous ? p.secondOnly.previous : null;
  const prevText = prevHead || again ? readText(last.lastReview.file).replace(/^\s*<!--.*?-->\s*$/gm, "").trim() : "";
  const previous = prevText ? prevHead ?? again : p.secondOnly?.previous ?? null;
  let secondArgs = hdrArgs;
  if (prevText) {
    const f = `${inputDir}/previous.md`;
    writeFileSync(f, `${prevText}\n`);
    hdrArgs.previousRule = PREVIOUS_RULE(f, previous);
    secondArgs = { ...hdrArgs, previousRule: PREVIOUS_RULE(f, previous, true) };
  }
  const baseHeader = runHeader(hdrArgs), secondHeader = runHeader(secondArgs);
  let header = primaryCode ? runHeader({ ...hdrArgs, codeRule }) : baseHeader;
  const fixed = readFixed("review.md");
  if (p.route?.provider) header += `\n\n${missingToolsPrompt(loadRouteConfig(), p.route, `${fixed}\n${header}`)}`;
  if (p.route?.builder === "cli") header += `\n\nReturn the final review as plain text beginning with VERDICT: on stdout. If the local command captures a final-answer file, its path is ${runDir}/primary.md. Progress messages do not count as a review.`;
  if (p.route?.fallback && (cfg.fallback.noShell ?? []).includes(p.route.provider)) header += "\n\nRead files only with your file-reading tools. Do not run terminal or shell commands: they are not allowed here and would end the review with no answer.";
  else if (p.route?.builder === "cli") header += SHELL_READ;
  const tip = hint(repo, "review");
  header += tip;
  const prompt = assemble(fixed, header);
  writeFileSync(`${runDir}/prompt.md`, prompt.text);
  if (p.codex.use) writeFileSync(`${runDir}/codex-prompt.md`, assemble(readFixed("second-look.md"), runHeader({ ...secondArgs, noShell: false, codeRule }) + tip + SHELL_READ).text);
  if (p.second?.use || p.backups?.length) {
    mkdirSync(`${runDir}/second`, { recursive: true });
    const tail = "\n\nAnswer with your tasks only, in the task shape, or exactly: Nothing further. Do not write a VERDICT line or an opening line.";
    writeFileSync(`${runDir}/second/prompt.md`, assemble(readFixed("second-look.md"), secondHeader + tip + SHELL_READ + tail).text);
    if (codeRule) writeFileSync(`${runDir}/second/prompt-code.md`, assemble(readFixed("second-look.md"), runHeader({ ...secondArgs, codeRule }) + tip + SHELL_READ + tail).text);
    writeFileSync(`${runDir}/second/prompt-noshell.md`, assemble(readFixed("second-look.md"), secondHeader + tip + "\n\nRead files only with your file-reading tools. Do not run terminal or shell commands: they are not allowed here and would end the review with no answer." + tail).text);
  }
  const secMin = cfg.caps.minutes[tri.lane] ?? cfg.codex.minutes ?? 20;
  const job = { configFile: cfg.configFile, together: cfg.together !== false, codexFast: codexFastOn(), repo, assisted: !!tip, advisor: p.codex.use ? null : p.route?.advisor ?? null, model: p.model, effort: p.route ? undefined : cfg.efforts?.[tri.lane] || cfg.effort, provider: p.route?.provider ?? null, builder: p.route?.builder ?? "claude", kind: "review", size: tri.lane, cwd: co || inputDir, addDir: co ? inputDir : "", codeDir: cp.claudeDir, claudeCommand: cfg.claudeCommand, minutes: cfg.caps.minutes[tri.lane] ?? 20, silenceMinutes: cfg.caps.silenceMinutes, codex: p.codex.use ? { command: cfg.codex.command, model: cfg.codex.models?.[tri.lane] || cfg.codex.model, effort: cfg.codex.efforts?.[tri.lane] || cfg.codex.effort, minutes: secMin } : null, second: p.second?.use ? { provider: p.second.provider, model: p.second.model, name: p.second.name, size: tri.lane, minutes: secMin, noShell: p.second.provider === "claude" || (cfg.fallback.noShell ?? []).includes(p.second.provider), code: p.second.provider === "claude" ? false : cp.second, ...(p.second.effort ? { effort: p.second.effort } : {}) } : null, backups: (p.backups ?? []).map((b, i) => ({ ...b, size: tri.lane, minutes: secMin, noShell: (cfg.fallback.noShell ?? []).includes(b.provider), code: cp.backups[i] })) };
  if (p.secondOnly) {
    job.secondOnly = true;
    writeFileSync(`${runDir}/run.log`, `${JSON.stringify({ type: "result", is_error: false, result: `VERDICT: ${p.secondOnly.verdict}\n\n${p.secondOnly.body}` })}\n`);
  }
  writeJsonAtomic(`${runDir}/job.json`, job);
  writeJsonAtomic(`${runDir}/receipt.json`, { at: now(), pr: key, head: pr.headRefOid, lane: tri.lane, advisor: job.advisor, reasons: tri.reasons, mode: p.mode, since: p.since, model: p.model, provider: job.provider, builder: job.builder, account: p.route?.account ?? null, fixedChars: prompt.fixedChars, fixedSha1: createHash("sha1").update(fixed.trimEnd()).digest("hex").slice(0, 12), headerChars: header.length, diffChars: p.diff.length, codex: p.codex.why, second: p.second?.why ?? null, map: p.map.why, code: code ? { sha: code.sha, branch: code.branch, primary: primaryCode, codex: Boolean(job.codex), second: Boolean(job.second?.code), backups: job.backups.filter((b) => b.code).map((b) => b.provider) } : null });
  if (p.map.use) { try { startMap({ runDir, inputDir, diffFile: `${inputDir}/diff.patch`, prmap: { ...cfg.prmap, codexCommand: cfg.codex.command, fast: codexFastOn() } }); } catch (e) { log(`${key}: could not start the PR map: ${oneLine(e.message)}`); } }
  const env = { ...process.env };
  if (env.HEVER_ROUTE_CONFIG) env.HEVER_ROUTE_CONFIG = resolve(env.HEVER_ROUTE_CONFIG);
  if (ownClaudeDir(p.route?.configDir)) env.CLAUDE_CONFIG_DIR = p.route.configDir;
  if (p.route?.tokenEnv && process.env[p.route.tokenEnv]) env.CLAUDE_CODE_OAUTH_TOKEN = process.env[p.route.tokenEnv];
  const child = spawn(process.execPath, [join(HERE, "runner.mjs"), runDir], { detached: true, stdio: "ignore", windowsHide: true, env });
  child.unref();
  keepAwake({ on: cfg.keepAwake, pid: child.pid });
  state.jobs.push({ repo, number: pr.number, title: pr.title, author: pr.author?.login ?? null, head: pr.headRefOid, fallback: Boolean(p.route?.fallback), lane: tri.lane, mode: p.mode, ...(p.merged ? { merged: true, leftOut: p.leftOut } : {}), ...(p.partial ? { partial: true } : {}), model: p.model, provider: job.provider, builder: job.builder, account: p.route?.account ?? null, runDir, pid: child.pid, startedAt: now(), minutes: job.minutes, codex: Boolean(job.codex), second: job.second?.provider ?? null, secondName: p.second?.use ? p.second.name : null, backups: (p.backups ?? []).length, secondMinutes: secMin, checkout: Boolean(co), checkoutDir: co || null, log: `${runDir}/run.log`, ...(previous ? { previous } : {}), ...(p.secondOnly ? { secondOnly: true } : {}), ...(queuedHead(repo, pr) ? { queued: true } : {}) });
  state.starts.push(now());
  if (p.merged) log(`${key}: the push also merged the main branch; ${p.leftOut} file${p.leftOut === 1 ? "" : "s"} changed only there ${p.leftOut === 1 ? "is" : "are"} left out of the review`);
  if (p.secondOnly) log(`${key}: the first review is kept; only the second look runs again`);
  log(`started review ${key} (${p.mode}, ${tri.lane} lane: ${tri.reasons.join("; ")}) with ${p.model}${p.route?.account ? ` on ${p.route.account}` : ""}; Codex: ${p.codex.why}${p.second?.use ? `; second look: ${p.second.name}` : ""}${p.backups?.length ? `, then ${p.backups.map((b) => b.name).join(", then ")} if it does not finish` : ""}; map: ${p.map.why}${code ? `; code check at ${code.sha}` : ""} -> ${runDir}`);
}

state.starts = state.starts.filter((t) => Date.now() - Date.parse(t) < DAY_MS);
const paused = (control.state ?? "on") !== "on";
const MANUAL_WAIT = "manual mode: add it with Queue a PR to review it";
state.waiting = null;
let heldBy = null;
if (!cfg.router && !paused) await liftPauses();
const claudePause = !cfg.router && Date.parse(state.providerPauses?.claude) > Date.now() ? state.providerPauses.claude : null;
let slots = cfg.maxParallel - state.jobs.length;
const weekCap = Number(cfg.caps.weekPct ?? 100);
const claudeAccounts = (weekCap < 100 || cfg.fallback.enabled) && !paused && candidates.some((c) => !cfg.manualOnly || queuedHead(c.repo, c.pr)) ? Object.values((await readUsage().catch(() => null))?.accounts ?? {}) : [];
const weekUsed = weekCap < 100 ? Math.max(-1, ...claudeAccounts.map((a) => (typeof a.week === "number" ? a.week * 100 : -1))) : -1;
const fiveUsed = cfg.fallback.enabled ? Math.max(-1, ...claudeAccounts.map((a) => (typeof a.fiveHour === "number" ? a.fiveHour * 100 : -1))) : -1;
const claudeFull = weekUsed >= weekCap || (cfg.fallback.enabled && fiveUsed >= Number(cfg.fallback.claudeFivePct ?? 95));
const plans = [];
const missing = new Map();
const fetchFile = (repo) => join(cfg.dataDir, `fetch-${repo.replace(/[^\w.-]/g, "-")}.json`);
const needsFiles = (c) => {
  const base = cfg.checkouts[c.repo];
  if (PLAN || !base || hasCommit(base, c.pr.headRefOid)) return false;
  missing.set(c.repo, [...(missing.get(c.repo) ?? []), c.pr.number]);
  return true;
};
if (paused && !PLAN) state.waiting = control.state === "stopped" ? "stopped from the panel" : "paused from the panel";
else for (const c of candidates) {
  if (cfg.manualOnly && !queuedHead(c.repo, c.pr)) { report.find((r) => r.key === prKey(c.repo, c.pr.number)).wait = MANUAL_WAIT; continue; }
  if (slots <= 0) { needsFiles(c); report.find((r) => r.key === prKey(c.repo, c.pr.number)).wait = "waits for a free slot"; continue; }
  if (weekUsed >= weekCap && !cfg.fallback.enabled && fallbackIds(cfg.fallback).indexOf("claude") <= 0) { state.waiting = `Claude week at ${Math.round(weekUsed)}%, the reviewer cap is ${weekCap}%: waits`; break; }
  if (state.starts.length >= cfg.caps.startsPer24h) { state.waiting = `${cfg.caps.startsPer24h} reviews started in 24 hours: waits`; break; }
  const slot = cfg.checkouts[c.repo] ? checkoutSlot(c.repo) : undefined;
  if (slot === null) { report.find((r) => r.key === prKey(c.repo, c.pr.number)).wait = "every review checkout is busy"; continue; }
  const cst = state.prs[prKey(c.repo, c.pr.number)], mw = cst?.modelWait;
  const mwUntil = mw?.head === c.pr.headRefOid && mw.lane && (cfg.router || modelFor(cfg, mw.lane) === mw.model) ? modelPausedUntil(state.modelPauses, mw.model) : null;
  if (mwUntil) { report.find((r) => r.key === prKey(c.repo, c.pr.number)).wait = `waits: ${familyName(mw.model)} at its usage limit until ${hhmm(mwUntil)}`; continue; }
  if (mw) delete cst.modelWait;
  if (needsFiles(c)) { report.find((r) => r.key === prKey(c.repo, c.pr.number)).wait = waitText(fetchFile(c.repo), c.pr.number); continue; }
  let p;
  try { p = await prepare(c); } catch (e) { limitStop(e); log(`${prKey(c.repo, c.pr.number)}: could not prepare (${oneLine(e.message)})`); continue; }
  const row = report.find((r) => r.key === prKey(c.repo, c.pr.number));
  if (p.wait) {
    row.wait = p.wait;
    (state.prs[prKey(c.repo, c.pr.number)] ??= {}).modelWait = { head: c.pr.headRefOid, model: p.waitModel, lane: p.waitLane };
    if ((state.modelWaitLogged ??= {})[p.waitModel] !== p.waitUntil) { log(`${p.waitModel} is at its usage limit until ${hhmm(p.waitUntil)}; reviews on it wait, other lanes go ahead`); state.modelWaitLogged[p.waitModel] = p.waitUntil; }
    continue;
  }
  if (!p.skip && slot !== undefined) p.slot = slot;
  const by = p.route?.provider ?? "claude";
  if (!p.skip && !p.secondOnly && !p.route?.hold && !hasRoom(by)) { row.wait = `waits: ${by === "claude" ? "Claude" : by} is already reviewing ${atOnce(by) > 1 ? `${atOnce(by)} PRs` : "another PR"}`; continue; }
  if (p.skip) {
    row.why = p.skip;
    if (p.holdSecond) row.wait = "First review done; waits for a second look from Codex, Fable or Antigravity";
    continue;
  }
  if (p.route?.hold && p.tri.lane === "critical" && cfg.fallback.strongCritical !== false) {
    row.wait = "big or risky: waits for Claude or Codex, smaller PRs go ahead";
    if (state.holdLoggedFor !== `critical:${row.key}`) { log(`${row.key}: ${row.wait} (${p.route.why})`); state.holdLoggedFor = `critical:${row.key}`; }
    continue;
  }
  if (p.route?.hold) {
    state.waiting = claudePause ? `Claude is at its usage limit until ${hhmm(claudePause)}; ${p.route.why}` : p.route.why;
    heldBy = state.waiting;
    if (state.holdLoggedFor !== p.route.waitUntil) { log(`${state.waiting} (${p.route.why})`); state.holdLoggedFor = p.route.waitUntil; }
    break;
  }
  Object.assign(row, { lane: p.tri.lane, mode: p.mode, model: p.model, provider: p.route?.provider ?? null, builder: p.route?.builder ?? "claude", lines: p.tri.lines, huge: p.tri.huge, codex: p.codex.why, second: p.second?.why ?? null, map: p.map.why });
  if (PLAN) { plans.push({ ...row, slot: p.slot ?? null }); state.jobs.push({ repo: c.repo, number: c.pr.number, provider: p.route?.provider ?? null, checkout: Boolean(p.slot), checkoutDir: p.slot ?? null }); slots--; continue; }
  try { startJob(p); slots--; save(); }
  catch (e) { log(`${prKey(c.repo, c.pr.number)}: could not start (${oneLine(e.message)})`); }
}

{
  for (const [repo, numbers] of missing) startFetch({ dir: cfg.checkouts[repo], numbers: numbers.slice(0, 12), statusFile: fetchFile(repo), configFile: cfg.configFile, awake: cfg.keepAwake });
  const retries = [...Object.values(state.providerPauses ?? {}), ...Object.values(state.modelPauses ?? {})].filter((t) => Date.parse(t) > Date.now()).map((t) => ({ coolingUntil: t }));
  if (!PLAN && !paused) {
    const cooling = cfg.manualOnly ? [] : report.filter((r) => r.coolingUntil);
    if (cooling.length) keepAwake({ on: cfg.keepAwake, seconds: 330 });
    scheduleWake({ at: wakeAt([...cooling, ...retries]), file: join(cfg.dataDir, "wake.json"), configFile: cfg.configFile });
  }
  const live = Object.entries(state.providerPauses ?? {}).filter(([, t]) => Date.parse(t) > Date.now()).sort((a, b) => Date.parse(a[1]) - Date.parse(b[1]));
  const models = Object.entries(state.modelPauses ?? {}).filter(([, t]) => Date.parse(t) > Date.now()).sort((a, b) => Date.parse(a[1]) - Date.parse(b[1]));
  if (state.modelPauses) state.modelPauses = Object.fromEntries(models);
  if (state.limitResets) state.limitResets = Object.fromEntries(Object.entries(state.limitResets).filter(([, r]) => Date.parse(r.retryAt) > Date.now()));
  state.modelLimits = models.length ? models.map(([model, until]) => ({ model, until })) : null;
  state.reviewCapacity = live.length ? { count: live.length, limited: live.map(([id, until]) => ({ id, until, resetsAt: resetOf(state, id, until) })), blocked: Boolean(heldBy) && (Boolean(claudePause) || /quota reset|usage limit/i.test(heldBy)), until: live[0][1], why: heldBy } : null;
  const jobKeys = new Set(state.jobs.map((j) => prKey(j.repo, j.number)));
  const waitingRows = report.filter((r) => r.ok && r.key && !jobKeys.has(r.key) && !(cfg.manualOnly && r.wait === MANUAL_WAIT));
  if (state.waiting) for (const r of waitingRows) if (!r.wait) r.wait = `waits: ${state.waiting}`;
  const cut = waitingRows.map((r) => r.wait).find((w) => w && w !== "waits for a free slot");
  state.reviewSlots = !paused && waitingRows.length && state.jobs.length < cfg.maxParallel && cut ? { set: cfg.maxParallel, now: state.jobs.length, why: String(cut).replace(/^waits:\s*/, "").replace(/:\s*waits$/, "") } : null;
}
state.checkedAt = now();
state.lastReport = report;
save();
if (!PLAN) { try { backfillEfficiency(); } catch {} }
if (!PLAN && Number(cfg.logs?.packDays) > 0 && !(Date.now() - Date.parse(state.packedAt) < DAY_MS)) {
  const packed = packOld({ runsDir: cfg.runsDir, days: Number(cfg.logs.packDays), keep: [...state.jobs.map((j) => j.runDir), ...Object.values(state.prs).map((s) => s?.held?.runDir)] });
  if (!packed.more) state.packedAt = now();
  if (packed.files || packed.failed) log(`compressed ${packed.files} review files older than ${cfg.logs.packDays} days, ${Math.round(packed.freed / 1048576)} MB freed${packed.failed ? `, ${packed.failed} could not be compressed` : ""}`);
  save();
}
if (!PLAN && !activeLimit()) { try { const r = prStates({ history: state.history, file: join(cfg.dataDir, "pr-states.json"), ghFn: gh }); let dropped = false; for (const [k, s] of Object.entries(state.prs ?? {})) { const ps = r.states?.[k]?.state; if ((ps === "MERGED" || ps === "CLOSED") && (s.held || s.retry)) { delete s.held; delete s.retry; dropped = true; log(`${k}: the PR was ${ps.toLowerCase()}, so its kept review and retries are dropped`); } } if (dropped) save(); if (r.error) log(`could not read whether reviewed PRs are open, merged or closed: ${oneLine(r.error)}`); } catch {} }
// Acknowledge only after persisting the skip and only for repositories we could read.
if (!PLAN && (stops.length || first.length || dismissNow.length || againNow.length)) {
  const latest = readJson(P.control, {});
  const scanned = x => completedRepos.has(typeof x === "string" ? x.split("#")[0] : cfg.repos[0]);
  latest.stopPr = (latest.stopPr ?? []).filter(x => !stops.includes(x) || (!consumed.has(x) && !scanned(x)));
  latest.reviewFirst = (latest.reviewFirst ?? []).filter(x => !first.includes(x) || !scanned(x) ||
    (candidates.some(c => matches([x], c.repo, c.pr.number, c.pr.headRefOid)) &&
      !state.jobs.some(j => matches([x], j.repo, j.number, j.head))));
  if (latest.dismissAlerts) latest.dismissAlerts = latest.dismissAlerts.filter((k) => !dismissNow.includes(k));
  if (latest.retryAlerts) latest.retryAlerts = latest.retryAlerts.filter((k) => !againNow.includes(k));
  writeJsonAtomic(P.control, latest);
}
if (PLAN) console.log(JSON.stringify({ post: cfg.post, wouldStart: plans, wouldWithdraw, report, waiting: state.waiting }, null, 2));
