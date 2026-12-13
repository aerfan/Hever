#!/usr/bin/env node
// A tiny working brain for the panel (contract: docs/state-schema.md).
// It watches one GitHub repository through the `gh` CLI: open PRs, their checks, and recent CI runs.
//
//   node examples/minimal-brain.mjs --json            prints the state
//   node examples/minimal-brain.mjs pause reviews     verbs: pause | resume | stop <part>, review <n>, meter
//
// Settings come from the environment:
//   BRAIN_REPO   owner/name to watch (required), e.g. cli/cli
//   BRAIN_STATE  where it keeps its own small state file (default: ~/.minimal-brain.json)
//
// The panel asks for --json every 10 seconds, so GitHub answers are cached for 60 seconds.
// The panel starts a brain without a shell: on Windows point it at `node` (or an .exe), not a .cmd file.
// "Paused" here means: keep showing the last answer, stop asking GitHub. Nothing is ever changed on GitHub.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";

const args = process.argv.slice(2);
const guided = /^[\w.-]+\/[\w.-]+$/.test(args[0]) && args.length >= 2;
const REPO = guided ? args.shift() : process.env.BRAIN_REPO;
const FILE = guided ? args.shift() : process.env.BRAIN_STATE || join(homedir(), ".minimal-brain.json");
const PARTS = ["reviews", "builder"]; // "reviews" = watching PRs, "builder" = watching CI runs
const load = () => { try { return JSON.parse(readFileSync(FILE, "utf8")); } catch { return {}; } };
const save = (s) => writeFileSync(FILE, JSON.stringify(s, null, 1));
const now = () => new Date().toISOString();
const say = (ok, output) => { console.log(output); process.exit(ok ? 0 : 1); };

const s = load();
s.control ??= Object.fromEntries(PARTS.map((p) => [p, { state: "on", since: now() }]));
s.mine ??= [];
const [verb, a] = args;

// ---- verbs -------------------------------------------------------------------------------------
if (verb && verb !== "--json") {
  const log = (text) => { s.mine.unshift({ t: now(), src: "actions", text }); s.mine = s.mine.slice(0, 200); };
  if (["pause", "resume", "stop"].includes(verb)) {
    const parts = a === "all" ? PARTS : PARTS.includes(a) ? [a] : null;
    if (!parts) say(false, `this brain has no part called ${a}`);
    for (const p of parts) s.control[p] = { state: verb === "resume" ? "on" : verb === "pause" ? "paused" : "stopped", since: now() };
    log(`${verb} ${a}`); save(s);
    say(true, `${a} is now ${s.control[parts[0]].state}`);
  }
  if (verb === "meter") { s.cache = null; log("meter"); save(s); say(true, "Will ask GitHub again on the next read."); }
  if (verb === "review") { log(`review ${a}`); save(s); say(true, `Noted PR ${a}. This brain only watches; it does not review.`); }
  say(false, `${verb} is not supported by this brain`); // build, fix and set are allowed by the panel, but optional
}

// ---- state -------------------------------------------------------------------------------------
if (!REPO) {
  console.log(JSON.stringify({ control: s.control, needsYou: [{ severity: "high", owner: "you", text: "Set BRAIN_REPO to the repository to watch, e.g. cli/cli.", status: "The brain has nothing to watch yet." }], health: [{ name: "GitHub", color: "r", text: "no repo set" }] }));
  process.exit(0);
}
const gh = (args) => JSON.parse(execFileSync("gh", args, { encoding: "utf8", timeout: 30_000, windowsHide: true }));
const watching = (p) => s.control[p]?.state === "on";
let error = null;
if (!s.cache || Date.now() - Date.parse(s.cache.at) > 60_000) {
  try {
    s.cache = {
      at: now(),
      prs: watching("reviews") || !s.cache ? gh(["pr", "list", "-R", REPO, "--limit", "30", "--json", "number,title,url,reviewDecision,isDraft,statusCheckRollup,createdAt"]) : s.cache.prs,
      runs: watching("builder") || !s.cache ? gh(["run", "list", "-R", REPO, "--limit", "100", "--json", "databaseId,displayTitle,conclusion,status,createdAt,updatedAt,event,url"]) : s.cache.runs,
    };
    // The gh calls are slow. A pause or resume may have been written while they ran, so read the file again
    // and keep its control and notes: only the cache is ours to write.
    const latest = load();
    if (latest.control) s.control = latest.control;
    if (latest.mine) s.mine = latest.mine;
    save(s);
  } catch (e) { error = String(e.message ?? e).split("\n")[0].slice(0, 200); }
}
const prs = s.cache?.prs ?? [], runs = s.cache?.runs ?? [];
const checks = (p) => {
  const c = p.statusCheckRollup ?? [];
  const bad = c.filter((x) => ["FAILURE", "ERROR", "TIMED_OUT", "CANCELLED"].includes(x.conclusion ?? x.state)).length;
  const busy = c.filter((x) => ["IN_PROGRESS", "QUEUED", "PENDING", "EXPECTED"].includes(x.status ?? x.state)).length;
  return { bad, busy, total: c.length };
};
const ageMin = (t) => Math.round((Date.now() - Date.parse(t)) / 60_000);

const needsYou = [];
for (const p of prs) {
  const c = checks(p);
  if (c.bad) needsYou.push({ severity: "high", owner: "you", text: `PR ${p.number} has ${c.bad} failing check(s): ${p.title}`, status: "CI failed on the latest push.", link: p.url, actions: [{ label: "Open PR", url: p.url }] });
  else if (!p.isDraft && p.reviewDecision === "REVIEW_REQUIRED" && ageMin(p.createdAt) > 48 * 60) needsYou.push({ severity: "medium", owner: "waiting", text: `PR ${p.number} has waited ${Math.round(ageMin(p.createdAt) / 1440)} days for a review: ${p.title}`, status: "Waiting on a reviewer.", link: p.url, actions: [{ label: "Open PR", url: p.url }] });
}
const active = prs.filter((p) => checks(p).busy);
const failedRuns = runs.filter((r) => ["failure", "timed_out"].includes(r.conclusion));
const out = {
  control: s.control,
  reviews: { state: s.control.reviews.state, headline: `${prs.length} open PRs · ${active.length} with CI running`, checkedMin: s.cache ? ageMin(s.cache.at) : null, held: 0 },
  monitoring: REPO, watcher: { prs: active.map((p) => ({ n: p.number, repo: REPO, title: p.title, status: "active", step: `CI running (${checks(p).busy} of ${checks(p).total} checks)`, elapsed: ageMin(p.createdAt) })) },
  builder: { state: s.control.builder.state, eligible: 0, checkedMin: s.cache ? ageMin(s.cache.at) : null },
  builderDetail: {
    openPrs: prs.filter((p) => p.reviewDecision === "APPROVED").map((p) => ({ n: p.number, title: p.title, decision: "APPROVED", wait: checks(p).busy ? "CI running" : "someone to merge it" })),
  },
  ci: { blocked: false },
  health: [
    { name: "GitHub", color: error ? "r" : "g", text: error ? "not reachable" : "ok" },
    { name: "Open PRs", color: "g", text: String(prs.length) },
    { name: "Failed CI runs (last 100)", color: failedRuns.length > 10 ? "a" : "g", text: String(failedRuns.length) },
  ],
  needsYou,
  extra: {
    verdicts: [],
    // CI runs fill the "Builder jobs per day" chart and the Recent jobs table.
    builds: runs.filter((r) => r.status === "completed").map((r) => ({ t: r.updatedAt, kind: "ci", target: r.databaseId, label: `run ${r.databaseId}`, url: r.url, outcome: r.conclusion === "success" ? "ok" : ["failure", "timed_out"].includes(r.conclusion) ? "failed" : r.conclusion, note: r.displayTitle, minutes: Math.max(0, Math.round((Date.parse(r.updatedAt) - Date.parse(r.createdAt)) / 60_000)) })),
    activity: [
      ...s.mine,
      ...runs.map((r) => ({ t: r.updatedAt, src: "builder", text: `${r.event} run "${r.displayTitle}": ${r.conclusion || r.status}` })),
      ...prs.map((p) => ({ t: p.createdAt, src: "reviews", text: `PR ${p.number} opened: ${p.title}` })),
    ].filter((r) => Date.parse(r.t) > Date.now() - 2 * 864e5).sort((x, y) => Date.parse(y.t) - Date.parse(x.t)),
  },
};
console.log(JSON.stringify(out));
