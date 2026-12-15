#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { lstatSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isReviewRun, newestReviewRun, route, tidyState } from "./merge.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REVIEWER = join(HERE, "..", "reviewer", "brain.mjs");

const own = {};
const REST = [];
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  const m = REST.some((a) => a !== "--json") ? null : /^--(builder-config|reviewer-config)(?:=(.*))?$/.exec(argv[i]);
  if (!m) { REST.push(argv[i]); continue; }
  own[m[1]] = m[2] ?? argv[++i];
}
const reviewerArgs = own["reviewer-config"] ? ["--config", own["reviewer-config"]] : [];

function call(args, timeout) {
  const r = spawnSync(process.execPath, [REVIEWER, ...reviewerArgs, ...args], { encoding: "utf8", timeout, windowsHide: true, maxBuffer: 64 << 20, env: process.env });
  return { ok: r.status === 0, out: String(r.stdout ?? "").trim(), err: String(r.stderr ?? "").trim() || (r.error ? String(r.error.message) : "") };
}

const broken = (why) => ({ severity: "high", owner: "you", text: "The reviewer did not answer.", status: `${why || "no output"}. Run "node ${REVIEWER.split(String.fromCharCode(92)).join("/")} --json" yourself to see the error.` });

async function showReviewLog(n) {
  let rc;
  try { rc = await import("../reviewer/common.mjs"); } catch (e) { console.log(`The reviewer could not be loaded: ${String(e?.message ?? e).split(/\r?\n/)[0].slice(0, 200)}`); return 1; }
  const { loadConfig, tailText } = rc;
  const runsDir = loadConfig(own["reviewer-config"]).runsDir;
  let names = [];
  try { names = readdirSync(runsDir, { withFileTypes: true }).filter((d) => d.isDirectory() && isReviewRun(d.name, n)).map((d) => d.name); } catch {}
  const runs = [];
  for (const name of names) { try { const st = lstatSync(join(runsDir, name, "run.log")); if (st.isFile()) runs.push({ name, t: st.mtimeMs }); } catch {} }
  const name = newestReviewRun(runs, n);
  if (!name) { console.log(`No review log for PR ${n} yet (looked in ${runsDir}).`); return 1; }
  const lines = tailText(join(runsDir, name, "run.log"), 3_000_000).split(/\r?\n/).filter(Boolean).slice(-400);
  console.log(JSON.stringify({ name: `${name}/run.log`, lines }));
  return 0;
}

{
  const [verb, ...args] = REST;
  if (!verb || verb === "--json") {
    const r = call(["--json"], 110_000);
    let state = {}, problem = null;
    try { state = JSON.parse(r.out); } catch { problem = broken(r.err.split(/\r?\n/)[0].slice(0, 200)); }
    const out = tidyState(state);
    if (problem) out.needsYou = [problem, ...out.needsYou];
    await new Promise((done) => process.stdout.write(JSON.stringify(out) + "\n", done));
    process.exit(0);
  }
  const plan = route(verb, args);
  if (plan.say) { console.log(plan.say); process.exit(0); }
  if (plan.error) { console.log(plan.error); process.exit(1); }
  if (plan.log === "review") process.exitCode = await showReviewLog(plan.n);
  else {
    const results = plan.map((p) => ({ ...p, ...call(p.args, 5 * 60_000) }));
    console.log(results.map((x) => x.out || x.err || "the reviewer gave no answer").join(" "));
    process.exit(results.every((x) => x.ok) ? 0 : 1);
  }
}
