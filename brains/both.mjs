#!/usr/bin/env node
// A Pitwall brain that runs the builder and the reviewer together. The panel runs one brain, so this one starts
// builder/brain.mjs and reviewer/brain.mjs, merges their state into one, and sends each button to the right part.
//
//   node brains/both.mjs [--builder-config file] [--reviewer-config file] --json
//   node brains/both.mjs pause|resume|stop builder|reviews|all
//   node brains/both.mjs build <issue>  |  note <text>          -> builder
//   node brains/both.mjs hold-merge <PR>  |  hold-keep <PR>     -> builder
//   node brains/both.mjs review <PR>  |  review-stop <PR>       -> reviewer
//   node brains/both.mjs set rule.builder.<key> <value>         -> builder
//   node brains/both.mjs set rule.reviewer.<key> <value>        -> reviewer
//   node brains/both.mjs defaults                               -> both: every setting back to its default
//
// Point Pitwall at it in config.json:
//   "brain": ["node", "/path/to/brains/both.mjs", "--builder-config", "/path/builder.config.json", "--reviewer-config", "/path/reviewer.config.json"]
// A config flag is optional: without it that part reads BUILDER_CONFIG / REVIEWER_CONFIG or the default file next to its tick.
// If one part fails to answer, the other still shows, with a card saying which one is broken. Never calls GitHub itself.
import { spawnSync } from "node:child_process";
import { lstatSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isReviewRun, mergeStates, newestReviewRun, route } from "./merge.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const PARTS = {
  builder: { script: join(HERE, "..", "builder", "brain.mjs"), flag: "builder-config", label: "Builder" },
  reviewer: { script: join(HERE, "..", "reviewer", "brain.mjs"), flag: "reviewer-config", label: "Reviewer" },
};

// Own flags (--builder-config / --reviewer-config, "--flag value" or "--flag=value") come out; the rest is the call.
const own = {};
const REST = [];
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  const m = REST.some((a) => a !== "--json") ? null : /^--(builder-config|reviewer-config)(?:=(.*))?$/.exec(argv[i]);
  if (!m) { REST.push(argv[i]); continue; }
  own[m[1]] = m[2] ?? argv[++i];
}
const argsFor = (name) => (own[PARTS[name].flag] ? ["--config", own[PARTS[name].flag]] : []);

function call(name, args, timeout) {
  const r = spawnSync(process.execPath, [PARTS[name].script, ...argsFor(name), ...args], { encoding: "utf8", timeout, windowsHide: true, maxBuffer: 64 << 20, env: process.env });
  return { ok: r.status === 0, out: String(r.stdout ?? "").trim(), err: String(r.stderr ?? "").trim() || (r.error ? String(r.error.message) : "") };
}

const broken = (name, why) => ({ severity: "high", owner: "you", text: `The ${PARTS[name].label.toLowerCase()} part did not answer.`, status: `${why || "no output"}. The other part still works; run "node ${PARTS[name].script.split(String.fromCharCode(92)).join("/")} --json" yourself to see the error.` });

async function showReviewLog(n) {
  let rc;
  try { rc = await import("../reviewer/common.mjs"); } catch (e) { console.log(`The reviewer part could not be loaded: ${String(e?.message ?? e).split(/\r?\n/)[0].slice(0, 200)}`); return 1; }
  const { loadConfig, tailText } = rc;
  const runsDir = loadConfig(own[PARTS.reviewer.flag]).runsDir;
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

function showBuilderLog(args) {
  const r = call("builder", ["log", ...args], 30_000);
  let j = null; try { j = JSON.parse(r.out); } catch {}
  if (r.ok && j && typeof j === "object" && Array.isArray(j.lines)) { console.log(r.out); return 0; }
  console.log(`The builder part could not show that log: ${(r.out || r.err || "it gave no answer").split(/\r?\n/)[0].slice(0, 200)}`);
  return 1;
}

// ---- main ----------------------------------------------------------------------------------------------------------------
{
  const [verb, ...args] = REST;
  if (!verb || verb === "--json") {
    const states = {}, problems = [];
    for (const name of ["builder", "reviewer"]) {
      const r = call(name, ["--json"], 110_000);
      try { states[name] = JSON.parse(r.out); }
      catch { states[name] = {}; problems.push(broken(name, r.err.split(/\r?\n/)[0].slice(0, 200))); }
    }
    const merged = mergeStates(states.builder, states.reviewer);
    merged.needsYou = [...problems, ...merged.needsYou];
    await new Promise((done) => process.stdout.write(JSON.stringify(merged) + "\n", done));
    process.exit(0);
  }
  const plan = route(verb, args);
  if (plan.say) { console.log(plan.say); process.exit(0); }
  if (plan.error) { console.log(plan.error); process.exit(1); }
  if (plan.log === "review") process.exitCode = await showReviewLog(plan.n);
  else if (plan.log === "builder") process.exitCode = showBuilderLog(plan.args);
  else {
    const results = plan.map((p) => ({ ...p, ...call(p.name, p.args, 5 * 60_000) }));
    console.log(results.map((x) => x.out || x.err || `${x.name} gave no answer`).join(" "));
    process.exit(results.every((x) => x.ok) ? 0 : 1);
  }
}
