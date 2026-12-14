#!/usr/bin/env node
// A Hever brain for the issue builder (contract: ../docs/state-schema.md). It reads the builder's own files
// (state.json, builder.log, control.json) and never calls GitHub, so --json is fast.
//
//   node builder/brain.mjs --json
//   node builder/brain.mjs pause|resume|stop builder|all
//   node builder/brain.mjs build <issue number>
//   node builder/brain.mjs note <text>      steering note for the running job (it reads steer.md between steps)
//   node builder/brain.mjs set rule.builder.<key> <value>     the caps on the Settings page (see CATALOG)
//   node builder/brain.mjs hold-merge|hold-keep <PR>           the buttons of a held-merge card (Merge and track / Hold)
//   node builder/brain.mjs defaults                           every cap back to its default (settings.json is copied first)
//
// Point Hever at it in config.json:  "brain": ["node", "/path/to/builder/brain.mjs"]
// Use the same --config / BUILDER_CONFIG as the scheduled tick if your config is not next to tick.mjs.
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { readCache, readUsage } from "../core/meter.mjs";
import { loadRouteConfig } from '../core/config.mjs';
import { routingState } from '../core/route.mjs';
import { setRoleSetting, resetRoleSettings } from '../core/provider-settings.mjs';
import { ciRows, commandText } from "../core/citrigger.mjs";
import { limitCard } from "../core/ghlimit.mjs";
import { appendLog, gh, killTree, loadConfig, loadState, now, paths, pidUp, readJson, tailText, writeJsonAtomic } from "./common.mjs";

const cfg = loadConfig();
function builderRouting(usage) {
  const info = routingState({usage});
  if (cfg.setupRoute && info.roles) info.roles = {builder:info.roles.builder};
  return info;
}
const P = paths(cfg);
// --config, --repo and --assignee take a value: drop both the flag and its value (or the --flag=value form).
const REST = process.argv.slice(2).filter((a, i, all) => !/^--(config|repo|assignee)(=|$)/.test(a) && !/^--(config|repo|assignee)$/.test(all[i - 1] ?? ""));
const [verb, arg, arg2] = REST;
const control = readJson(P.control, {});
const state = loadState(cfg); // {} when state.json belongs to another repo
const say = (ok, text) => { console.log(text); process.exit(ok ? 0 : 1); };
const saveControl = (c) => { mkdirSync(cfg.dataDir, { recursive: true }); writeJsonAtomic(P.control, c); };

// ---- the settings the panel can change (Settings page, "rules") ------------------------------------------------------
// The generic caps of the config. A change is saved in <dataDir>/settings.json, which loadConfig merges over the file,
// so it applies from the next tick.
// When CI didn't run (core/citrigger.mjs ciRows): the method is a dropdown, and each method's own box shows under it
// (showWhen). The command is readOnly: set in the config file only; setRule refuses it, and so does the panel server.
const CI_KEY = "builder.ci.trigger.method";
const CI_ROWS = ciRows({ section: "CI that didn't run", keys: { method: CI_KEY, comment: "builder.ci.trigger.comment", workflow: "builder.ci.trigger.workflow", url: "builder.ci.trigger.url", command: "builder.ci.trigger.command", wait: "builder.ci.trigger.waitMinutes" },
  setIn: "the builder's config file, ci.trigger.command, for example [\"node\", \"start-ci.mjs\", \"{pr}\"]" });
const CATALOG = [
  { key: "builder.caps.jobMinutes.build", section: "Builder time limits", label: "Time cap for a build", help: "A build job is stopped after this long.", type: "num", default: 90, min: 5, max: 600, unit: "min" },
  { key: "builder.caps.jobMinutes.fix", section: "Builder time limits", label: "Time cap for a fix", help: "A fix job is stopped after this long.", type: "num", default: 45, min: 5, max: 600, unit: "min" },
  { key: "builder.caps.fixRoundsPer24h", section: "Builder caps", label: "Fix rounds per PR in 24 hours", help: "After this many fix rounds on one PR in a day, it waits for a person.", type: "num", default: 3, min: 1, max: 20, unit: "rounds" },
  { key: "builder.caps.buildsPer24h", section: "Builder caps", label: "Issues started in 24 hours", help: "No new issue is started once this many were started in the last 24 hours. Fixes on open PRs still run, under Job starts in 24 hours.", type: "num", default: 10, min: 1, max: 200, unit: "issues" },
  { key: "builder.caps.startsPer24h", section: "Builder caps", label: "Job starts in 24 hours", help: "No new job starts once this many started in the last 24 hours.", type: "num", default: 20, min: 1, max: 200, unit: "jobs" },
  { key: "builder.caps.triesPerHead", section: "Builder caps", label: "Tries before it waits", help: "Tries per PR commit (and per issue update) before the builder waits for something new.", type: "num", default: 2, min: 1, max: 10, unit: "tries" },
  ...CI_ROWS,
  { key: "builder.merge.foldStacked", section: "Merging", label: "Fold stacked PRs into their base", help: "Squash a green, clean stacked PR into its open base PR, then ask the base PR's human reviewers to look again. Requires merge.enabled in the local config file.", type: "bool", default: true },
  // When a merge is held (2.12): what happens to an approved, green PR that a change request still stops after a fix try.
  { key: "builder.merge.whenHeld", section: "Merging", label: "When a merge is held", help: "For a PR that someone approved, with every check green and no open thread, that a change request still stops after a fix was tried. Only with merge.enabled on in the config file.", type: "choice", dropdown: true, default: "hold",
    choices: ["hold", "ask", "ai"], choiceLabels: { hold: "Always hold", ask: "Always ask", ai: "AI decides" },
    choiceHelp: {
      hold: "The PR waits until the reviewer approves. No card.",
      ask: "A Needs you card shows the held point with Merge and track, Hold and Open PR. Nothing merges until you press one.",
      ai: "Claude reads the held point once per commit. Small (layout at one size, wording, naming, a docs answer that changes little, a follow-up): it opens or reuses a tracking issue, tells the reviewer, dismisses the change request and merges. Major (money, login and permissions, data loss, migrations, security, broken behaviour, a reviewer saying the change is wrong): it changes nothing and you get the card.",
    } },
  { key: "builder.caps.quietDeadMinutes", section: "Builder caps", label: "Quiet minutes before a job counts as dead", help: "A running job with no heartbeat for this long is ended and counted as failed.", type: "num", default: 10, min: 3, max: 120, unit: "min" },
];
function setRule(key, raw) {
  const k = String(key).replace(/^rule./, "");
  const r = CATALOG.find((x) => x.key === k);
  if (!r) say(false, `${key} is not a setting of this brain`);
  if (r.readOnly) say(false, `${r.label} is set in ${r.setIn ?? "the config file"}, never from the panel`);
  const text = String(raw ?? "");
  const TEXT_OK = { url: /^https?:\/\/[^\s"'<>`]{1,400}$/, phrase: /^[^\r\n"<>`]{1,80}$/ };
  let v;
  if (r.type === "bool") { if (!/^(true|false)$/.test(text)) say(false, `${k} is On or Off`); v = text === "true"; }
  else if (r.type === "choice") { v = text; if (!r.choices.includes(v)) say(false, `${k} is one of ${r.choices.join(", ")}`); }
  else if (r.type === "text") { v = text === "none" ? "" : text; if (v && !(TEXT_OK[r.textKind] ?? TEXT_OK.phrase).test(v)) say(false, r.textKind === "url" ? `${k} is a web address starting with http:// or https://` : `${k} is one line of up to 80 characters`); }
  else { v = Number(text); if (!Number.isInteger(v) || v < r.min || v > r.max) say(false, `${k} is a whole number from ${r.min} to ${r.max}`); }
  const saved = readJson(P.settings, {});
  let o = saved;
  const parts = k.replace(/^builder./, "").split(".");
  parts.slice(0, -1).forEach((p) => { o = o[p] = typeof o[p] === "object" && o[p] ? o[p] : {}; });
  o[parts.at(-1)] = v;
  mkdirSync(cfg.dataDir, { recursive: true });
  writeJsonAtomic(P.settings, saved);
  appendLog(cfg, `panel: set ${k} ${v}`);
  say(true, `${r.label}: ${v}`);
}

// "defaults": every setting back to its default. The saved changes are copied to settings.json.bak-<time> first,
// then only the keys of CATALOG are taken out of settings.json, so the file's other content stays. A value set in the
// config file itself is kept: the page then still shows it as changed.
function resetRules() {
  const saved = readJson(P.settings, {});
  const gone = [];
  for (const r of CATALOG.filter((x) => !x.readOnly)) {
    const parts = r.key.replace(/^builder./, "").split(".");
    const holder = parts.slice(0, -1).reduce((o, p) => (o && typeof o[p] === "object" ? o[p] : null), saved);
    if (holder && parts.at(-1) in holder) { delete holder[parts.at(-1)]; gone.push(r.label); }
  }
  if (!gone.length) say(true, "Every builder setting is already at its default.");
  const back = P.settings + ".bak-" + new Date().toISOString().replace(/[-:]/g, "").slice(0, 13);
  if (existsSync(P.settings)) copyFileSync(P.settings, back);
  mkdirSync(cfg.dataDir, { recursive: true });
  writeJsonAtomic(P.settings, saved);
  appendLog(cfg, `panel: defaults (${gone.length} back to default, copy in ${back})`);
  say(true, `${gone.length} builder setting${gone.length === 1 ? "" : "s"} back to default: ${gone.join(", ")}.`);
}

// ---- verbs --------------------------------------------------------------------------------------------------------
if (verb && verb !== "--json") {
  if (verb === 'set' && String(arg).startsWith('route.')) {
    try { say(true, setRoleSetting(loadRouteConfig(), arg, arg2)); } catch (e) { say(false, e.message); }
  }
  if (verb === 'defaults') resetRoleSettings();
  if (["pause", "resume", "stop"].includes(verb)) {
    if (arg !== "builder" && arg !== "all") say(false, `this brain has only the builder part, not "${arg}"`);
    const next = verb === "resume" ? "on" : verb === "pause" ? "paused" : "stopped";
    const c = { ...control, state: next, since: now() };
    if (verb === "stop") {
      c.stoppedAt = now();
      const j = state.job;
      if (j?.pid && pidUp(j.pid)) killTree(j.pid);
    }
    saveControl(c);
    appendLog(cfg, `panel: ${verb} builder`);
    say(true, verb === "stop" ? "Builder stopped; the running job was ended." : verb === "pause" ? "Builder paused: the running job finishes, nothing new starts." : "Builder is back on.");
  }
  if (verb === "build") {
    const n = Number(arg);
    if (!Number.isInteger(n) || n <= 0) say(false, "build needs an issue number");
    saveControl({ ...control, buildFirst: [...new Set([n, ...(control.buildFirst ?? []).map(Number)])] });
    appendLog(cfg, `panel: build ${n} next`);
    say(true, `Issue ${n} goes first on the next tick.`);
  }
  if (verb === "approve" || verb === "reply") {
    const n = Number(arg);
    if (!Number.isInteger(n) || n <= 0) say(false, `${verb} needs an issue number`);
    const text = verb === "approve" ? "approved" : REST.slice(2).join(" ").replace(/\s+/g, " ").trim();
    if (!text) say(false, "reply needs some text");
    if (text.length > 1500) say(false, `the reply is ${text.length} characters; the limit is 1500`);
    try { gh(["issue", "comment", String(n), "-R", cfg.repo, "--body", text]); }
    catch (e) { say(false, `Could not post on issue ${n}: ${String(e.message).split("\n")[0].slice(0, 200)}`); }
    saveControl({ ...control, buildFirst: [...new Set([n, ...(control.buildFirst ?? []).map(Number)])] });
    appendLog(cfg, `panel: ${verb === "approve" ? "approved" : "replied on"} issue ${n}`);
    say(true, verb === "approve" ? `Posted "approved" on issue ${n}. The builder picks it up first on its next check.` : `Your reply is on issue ${n}. The builder picks it up first on its next check.`);
  }
  if (verb === "collect-add") {
    const k = cfg.collect;
    if (!k.enabled || !k.repoDir || !k.base) say(false, "Collecting fixes is not set up in the builder config (collect.enabled, collect.base, collect.repoDir).");
    const g = (args) => execFileSync("git", ["-C", k.repoDir, ...args], { encoding: "utf8", windowsHide: true, timeout: 120_000, stdio: "pipe" }).trim();
    const errLine = (e) => String(e?.stderr || e?.message || e).split("\n").map((l) => l.trim()).filter(Boolean).slice(0, 3).join(" ").slice(0, 300);
    let current = "";
    try { current = g(["rev-parse", "--abbrev-ref", "HEAD"]); } catch (e) { say(false, `Could not read ${k.repoDir}: ${errLine(e)}`); }
    if (current !== k.base) say(false, `Your folder is on ${current}, not ${k.base}. Switch to ${k.base} first, then add the fixes.`);
    try { g(["fetch", "--quiet", cfg.checkout, `+refs/heads/${k.branch}:refs/heads/${k.branch}`]); } catch (e) { say(false, `Could not read ${k.branch} from the builder's folder: ${errLine(e)}`); }
    try { g(["merge", "--no-edit", k.branch]); }
    catch (e) { try { g(["merge", "--abort"]); } catch {} say(false, `Nothing changed. Git could not merge ${k.branch} into ${k.base}: ${errLine(e)}`); }
    saveControl({ ...control, collectAddedAt: now() });
    appendLog(cfg, `panel: added ${k.branch} to ${k.base}`);
    say(true, `The collected fixes are in ${k.base} now. Nothing was pushed; they go up with your next push or PR.`);
  }
  if (verb === "tell" || verb === "untell") {
    const n = Number(arg);
    if (!Number.isInteger(n) || n <= 0) say(false, `${verb} needs an issue number`);
    const text = REST.slice(2).join(" ").replace(/\s+/g, " ").trim();
    if (verb === "tell" && !text) say(false, "tell needs some text");
    if (text.length > 1500) say(false, `the guidance is ${text.length} characters; the limit is 1500`);
    const guide = { ...(control.guide ?? {}) };
    if (verb === "tell") guide[n] = { text, at: now() }; else delete guide[n];
    saveControl({ ...control, guide });
    appendLog(cfg, `panel: ${verb === "tell" ? "guidance saved for" : "guidance removed from"} issue ${n}`);
    say(true, verb === "tell" ? `Saved. Issue ${n}'s next job gets your guidance.` : `Guidance for issue ${n} removed.`);
  }
  if (verb === "note") {
    const text = REST.slice(1).join(" ").split("").map((c) => (c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127 ? " " : c)).join("").replace(/\s+/g, " ").trim();
    if (!text) say(false, "note needs some text");
    if (text.length > 500) say(false, `the note is ${text.length} characters; the limit is 500`);
    const j = state.job;
    if (!j?.runDir || !j.pid || !pidUp(j.pid)) say(false, "No job is running, so there is nobody to read a note. Try again while one runs.");
    appendFileSync(`${j.runDir}/steer.md`, `## ${now()} (note from the owner)

${text}

`);
    appendLog(cfg, `panel: note to ${j.kind} ${j.target}`);
    say(true, `Note sent to the ${j.kind} job for ${j.target}. It reads it between steps.`);
  }
  // Held-merge card buttons: they act only on the commit the card was raised for. The tick re-checks approval, green
  // checks, open threads and the head before it starts the held job.
  if (verb === "hold-merge" || verb === "hold-keep") {
    if (!/^\d{1,6}$/.test(arg ?? "")) say(false, `${verb} needs a PR number`);
    const head = state.prs?.[arg]?.holdCard?.head;
    if (!head) say(false, `PR ${arg} has no held-merge card right now.`);
    const [k, other] = verb === "hold-merge" ? ["holdGo", "holdKeep"] : ["holdKeep", "holdGo"];
    const c = { ...control, [k]: { ...(control[k] ?? {}), [arg]: head } };
    if (c[other]?.[arg]) { c[other] = { ...c[other] }; delete c[other][arg]; }
    saveControl(c);
    appendLog(cfg, `panel: PR ${arg} ${verb === "hold-merge" ? "merge and track" : "keep holding"} (${head.slice(0, 7)})`);
    say(true, verb === "hold-merge" ? `PR ${arg}: the builder tracks the held point in an issue and merges on its next tick.` : `PR ${arg} keeps waiting for its reviewer. The card comes back only on a new commit.`);
  }
  if (verb === "order") {
    if (arg !== "build") say(false, `this brain orders only builds (order build <n,n,...|none>), not "${String(arg ?? "").replace(/\s+/g, " ").slice(0, 40)}"`);
    if (REST.length !== 3) say(false, "order build needs one list: issue numbers separated by commas, or none");
    const list = String(arg2);
    let nums = [];
    if (list !== "none") {
      if (!/^[1-9]\d{0,5}(,[1-9]\d{0,5})*$/.test(list)) say(false, `order build takes issue numbers separated by commas, or none, not "${list.slice(0, 60)}"`);
      nums = list.split(",").map(Number);
      if (nums.length > 50) say(false, `order build takes at most 50 issues, not ${nums.length}`);
      const twice = nums.find((n, i) => nums.indexOf(n) !== i);
      if (twice !== undefined) say(false, `issue ${twice} is in the list twice`);
      const known = new Set([...(control.buildFirst ?? []).map(Number), ...(state.lastReport ?? []).filter((r) => r?.issue != null).map((r) => Number(r.issue))]);
      const unknown = nums.filter((n) => !known.has(n));
      if (unknown.length) say(false, `${unknown.length === 1 ? "issue" : "issues"} ${unknown.join(", ")} ${unknown.length === 1 ? "is" : "are"} not queued: not an open issue assigned to you at the last check, and not in your picks`);
    }
    saveControl({ ...control, buildFirst: nums });
    appendLog(cfg, `panel: build order ${nums.length ? nums.join(",") : "none"}`);
    say(true, nums.length ? `Build order saved: ${nums.join(", ")}.` : "Your build picks are cleared.");
  }
  if (verb === "set") setRule(arg, arg2 ?? "");
  if (verb === "defaults") resetRules();
  if (verb === "meter") {
    if (!cfg.router) say(true, "This brain has no usage meters.");
    const u = await readUsage({ force: true });
    const bad = Object.values(u?.accounts ?? {}).filter((a) => a.error).length;
    say(!bad, bad ? `Limits read, ${bad} account could not be read.` : "Limits read.");
  }
  say(false, `${verb} is not supported by this brain`);
}

// ---- state --------------------------------------------------------------------------------------------------------
const min = (t) => (t ? Math.max(0, Math.round((Date.now() - Date.parse(t)) / 60_000)) : null);
const issueUrl = (n) => `https://github.com/${cfg.repo}/issues/${n}`;
const prUrl = (n) => `https://github.com/${cfg.repo}/pull/${n}`;

// Only the end of the file is read (the panel polls this), never the whole log.
const tailLines = (file, maxBytes = 65_536) => tailText(file, maxBytes).split(/\r?\n/).filter(Boolean);
// What the running job is doing: the last tool call or sentence in its run.log (stream-json).
function step(j) {
  const lines = tailLines(j.log, 60_000).reverse();
  for (const l of lines) {
    try {
      const m = JSON.parse(l);
      if (m.type !== "assistant") continue;
      for (const part of [...(m.message?.content ?? [])].reverse()) {
        if (part.type === "tool_use") return `${part.name}${part.input?.command ? `: ${String(part.input.command).slice(0, 80)}` : part.input?.file_path ? `: ${part.input.file_path}` : ""}`;
        if (part.type === "text" && part.text?.trim()) return part.text.trim().replace(/\s+/g, " ").slice(0, 100);
      }
    } catch {
      if (["other", "cli"].includes(j.builder) && l.trim()) return l.trim().replace(/\s+/g, " ").slice(0, 100);
    }
  }
  return ["other", "cli"].includes(j.builder) ? `${j.provider ?? j.tool ?? "CLI provider"} is running; see log` : "starting";
}

// builder.log: "<ISO> <kind> <n> ended: <outcome>[ (PR n)][: note][ after <m> min]" is one finished job.
const logLines = tailLines(P.log, 256 * 1024); // about the last 2 000 lines
const builds = [], activity = [];
for (const l of logLines) {
  const m = /^(\S+Z) (build|fix|merge|held) (\d+) ended: (\S+)(.*?)(?: after (\d+) min)?$/.exec(l);
  if (m) {
    const pr = /^ \(PR (\d+)\)/.exec(m[5]);
    builds.push({ t: m[1], kind: m[2], target: Number(m[3]), outcome: m[4].replace(/:$/, ""), note: m[5].replace(/^ \(PR \d+\)/, "").replace(/^[:\s]+/, "").slice(0, 300), minutes: m[6] == null ? null : Number(m[6]), label: `${m[2] === "build" ? "issue" : "PR"} ${m[3]}`, url: m[2] === "build" ? (pr ? prUrl(pr[1]) : issueUrl(m[3])) : prUrl(m[3]) });
  }
  const t = /^(\S+Z) (.*)$/.exec(l);
  if (t && Date.parse(t[1]) > Date.now() - 2 * 864e5) activity.push({ t: t[1], src: "builder", text: t[2].slice(0, 200) });
}
builds.sort((a, b) => Date.parse(b.t) - Date.parse(a.t));
activity.sort((a, b) => Date.parse(b.t) - Date.parse(a.t));

const running = state.job?.pid && existsSync(state.job.log ?? "") && pidUp(state.job.pid) ? state.job : null;
const heartbeat = running ? readJson(`${running.runDir}/heartbeat.json`, null) : null;
const ctl = control.state ?? "on";
const report = state.lastReport ?? [];
const eligible = report.filter((r) => r.pick).length;
const issueRows = report.filter((r) => r?.issue != null);
const busyIssue = running && (running.kind === "build" || running.checkOf === "build") ? String(running.target) : null;
const pickWhy = `Assigned to ${cfg.assignee}${cfg.label ? ` with the label "${cfg.label}"` : ""}, no open PR.`;
const queue = issueRows.filter((r) => r.pick && String(r.issue) !== busyIssue).map((r) => ({ kind: "build", target: String(r.issue), title: r.title ?? "", why: pickWhy }));
const skipped = issueRows.filter((r) => !r.pick).map((r) => ({ issue: Number(r.issue), title: r.title ?? "", reason: String(r.reason ?? ""), group: "waiting" }));
const rowOf = new Map(issueRows.map((r) => [Number(r.issue), r]));
const runningWhy = running ? `Waits for the job running now (${running.kind === "check" ? `check of a ${running.checkOf}` : running.kind}, ${running.kind === "build" || running.checkOf === "build" ? "issue" : "PR"} ${running.target}).` : null;
const PICK_CANNOT_OVERRIDE = /^(opened by |labelled as blocked$|open PR \d+ mentions it$|built as PR \d+$)/;
const reasonText = (r) => String(r.reason || "skipped at the last check").replace(/\s+/g, " ").trim().slice(0, 200).replace(/[.\s]+$/, "");
const pickLine = (n) => {
  const r = rowOf.get(n);
  if (String(n) === busyIssue) return { why: "Running now.", stuck: false };
  if (r && !r.pick && PICK_CANNOT_OVERRIDE.test(String(r.reason ?? ""))) return { why: `Won't start: ${reasonText(r)}.`, stuck: true };
  if (!r && issueRows.length) return { why: `Won't start: not an open issue assigned to ${cfg.assignee}${cfg.label ? ` with the label "${cfg.label}"` : ""} at the last check.`, stuck: true };
  if (ctl !== "on") return { why: `The builder is ${ctl}; it starts after you resume it.`, stuck: false };
  if (runningWhy) return { why: runningWhy, stuck: false };
  if (r && !r.pick) return { why: `Your pick overrides the last check's skip (${reasonText(r)}); the next check looks again.`, stuck: false };
  return { why: state.waiting ?? "Starts on the next tick.", stuck: false };
};
const upNext = { build: (control.buildFirst ?? []).map(Number).map((n) => ({ n, title: rowOf.get(n)?.title ?? "", ...pickLine(n) })) };
const openPrs = Object.entries(state.prs ?? {}).filter(([, p]) => !p.mergedAt && !p.closedAt).map(([n, p]) => ({ n: Number(n), issue: p.issue, title: p.title ?? `PR ${n}`, decision: p.decision ?? "REVIEW_REQUIRED", wait: p.wait ?? null, held: null }));

const needsYou = Object.entries(state.alerts ?? {}).filter(([, a]) => Date.now() - Date.parse(a.at) < 2 * 864e5).map(([k, a]) => ({
  severity: "high", owner: "you", text: a.text, status: "The builder stopped on this and waits for you.", since: a.at,
  actions: (/(?:issue|run-build)-(\d+)/.exec(k) ? [{ label: "Open issue", url: issueUrl(/(\d+)/.exec(k)[1]) }] : (/-(\d+)-/.exec(k) ? [{ label: "Open PR", url: prUrl(/-(\d+)-/.exec(k)[1]) }] : [])),
}));
// Held merges (merge.whenHeld): a card per PR the builder left a holdCard on, unless you pressed Hold for that commit.
for (const [n, p] of Object.entries(state.prs ?? {})) {
  const hc = p.holdCard;
  if (!hc?.head || p.mergedAt || p.closedAt || control.holdKeep?.[n] === hc.head) continue;
  const lead = hc.level === "major" ? "is held on a major point" : hc.level === "failed" ? "was judged small, but the track-and-merge did not finish" : "is approved and green but held";
  if (control.holdGo?.[n] === hc.head) needsYou.push({ severity: "medium", owner: "auto", text: `PR ${n} ${lead}: ${hc.point}`, status: "You chose Merge and track: the builder opens or reuses a tracking issue, tells the reviewer, dismisses the change request and merges on its next tick.", since: hc.at, actions: [{ label: "Open PR", url: prUrl(n) }] });
  else needsYou.push({ severity: "high", owner: "you", text: `PR ${n} ${lead}: ${hc.point}`, since: hc.at,
    status: `Approved, every check green, no open thread. ${hc.level === "major" ? "The selected model judged the held point major, so it did not merge." : hc.level === "ask" ? "When a merge is held is set to Always ask." : "The builder log says what stopped it."} Merge and track opens a tracking issue, tells the reviewer, dismisses the change request and merges. Hold leaves it for the reviewer.`,
    actions: [{ label: "Merge and track", verb: "hold-merge", args: [String(n)] }, { label: "Hold", verb: "hold-keep", args: [String(n)] }, { label: "Open PR", url: prUrl(n) }] });
}
const checkedMin = min(state.checkedAt);
const configProblem = !cfg.repo || !cfg.assignee;
if (configProblem) needsYou.unshift({ severity: "high", owner: "you", text: `Set "repo" and "assignee" in ${cfg.configFile}.`, status: "The builder has nothing to watch yet." });
{ const card = limitCard(); if (card) needsYou.push(card); }
const replyAction = (n) => ({ label: "Reply", verb: "reply", args: [String(n)], input: { title: `Reply on issue #${n}`, label: "Your answer. It is posted on the issue as you, and the builder reads it on its next try.", yes: "Post reply" } });
const approveAction = (n) => ({ label: "Approve", verb: "approve", args: [String(n)], primary: true, confirm: `Posts "approved" on issue ${n} as you. The builder then follows the plan it posted there.` });
const asking = Object.entries(state.issues ?? {}).filter(([n, r]) => r?.status === "answered" && String(n) !== busyIssue);
const inbox = { asks: [], ready: null, pen: null };
for (const [n, r] of asking) inbox.asks.push({ n: Number(n), title: rowOf.get(Number(n))?.title ?? "", note: String(r.note ?? "The builder posted a question or a plan on the issue.").slice(0, 300), since: r.at,
  actions: [approveAction(n), replyAction(n), { label: "Open issue", url: issueUrl(n) }] });
const askingSet = new Set(asking.map(([n]) => String(n)));
for (let i = needsYou.length - 1; i >= 0; i--) {
  const c = needsYou[i], open = (c.actions ?? []).find((a) => a.label === "Open issue" && /\/issues\/(\d+)$/.test(a.url ?? ""));
  if (!open || /failed \d+ builds/.test(c.text ?? "")) continue;
  const n = /(\d+)$/.exec(open.url)[1];
  needsYou.splice(i, 1);
  if (!askingSet.has(n)) inbox.asks.push({ n: Number(n), title: rowOf.get(Number(n))?.title ?? "", note: String(c.text ?? "").replace(/^Issue \d+ \([^)]*\):\s*/, "").slice(0, 300), since: c.since, actions: [replyAction(n), { label: "Open issue", url: issueUrl(n) }] });
}
inbox.asks.sort((a, b) => Date.parse(b.since ?? 0) - Date.parse(a.since ?? 0));
const collected = (state.collected ?? []).filter((x) => !control.collectAddedAt || Date.parse(x.at) > Date.parse(control.collectAddedAt));
if (cfg.collect.enabled && collected.length) inbox.ready = { branch: cfg.collect.branch, base: cfg.collect.base, items: collected.map((x) => ({ kind: x.kind, n: Number(x.target), title: x.title ?? "", commit: String(x.commit ?? "").slice(0, 7), at: x.at })),
  actions: [{ label: `Add to my ${cfg.collect.base} branch`, verb: "collect-add", args: [], primary: true, confirm: `Merges ${collected.length} collected fix${collected.length === 1 ? "" : "es"} from ${cfg.collect.branch} into ${cfg.collect.base} in ${cfg.collect.repoDir}. Nothing is pushed. Your uncommitted files are kept; if a fix touches one of them, nothing changes and you are told which.` }] };
if (state.skippedByTitle?.length) {
  const list = state.skippedByTitle, nums = list.map((x) => `#${x.n}`);
  inbox.pen = { count: list.length, text: `${list.length} assigned issue${list.length === 1 ? " is" : "s are"} skipped as pen file work: ${nums.slice(0, 12).join(", ")}${list.length > 12 ? ` and ${list.length - 12} more` : ""}`,
    status: "The builder does not start these. Do them yourself, or let it try one anyway: it does the parts it can and lists the pen file work for you.",
    actions: [{ label: "Try one anyway", verb: "build", args: [], input: { title: "Let the builder try a pen issue", label: `Issue number, for example ${list[0].n}`, yes: "Put it first", number: true } },
      ...list.slice(0, 2).map((x) => ({ label: `Open #${x.n}`, url: issueUrl(x.n) })) ] };
}

// What the running job was given (receipt.json, written by tick.mjs) and how many steering notes it has.
const extras = (dir) => {
  const o = {};
  const r = readJson(`${dir}/receipt.json`, null);
  if (r) o.receipt = { chars: r.totalChars ?? null, lessons: (r.lessons ?? []).length, parts: r.parts ?? null, model: r.model ?? null };
  try { o.notes = (readFileSync(`${dir}/steer.md`, "utf8").match(/^## /gm) ?? []).length; } catch { o.notes = 0; }
  return o;
};

// Limits row on Overview: with "router": true, the usage meter's cache (core/meter.mjs, refreshed by the tick's router
// call) is shown as accounts. Cache only: this script stays fast and never starts claude.
const meterAccounts = () => {
  const u = readCache();
  if (!cfg.router || !u?.accounts) return undefined;
  const list = Object.entries(u.accounts).map(([key, a]) => ({
    key, dir: a.configDir, role: "builder", doingNow: running?.account === key ? [`${running.kind} ${running.target}`] : [],
    fiveHour: a.error ? null : a.fiveHour ?? null, week: a.error ? null : a.week ?? null, fiveResets: a.fiveResets ?? null, weekResets: a.weekResets ?? null,
    readAt: a.readAt ?? u.at, ...(a.error ? { usageError: a.error, ...(a.loginExpired ? { login: "expired" } : {}) } : {}),
  }));
  return list.length ? list : undefined;
};
const accounts = meterAccounts();

const out = {
  ...(cfg.router ? { providerRouting: builderRouting({ ...readCache(), providerPauses: state.providerPauses }) } : {}),
  control: { builder: { state: ctl, since: control.since ?? null } },
  builder: { state: ctl, eligible, checkedMin, buildFirst: (control.buildFirst ?? []).map(Number), guides: control.guide ?? {}, pausedUntil: state.pausedUntil && Date.parse(state.pausedUntil) > Date.now() ? state.pausedUntil : null, waiting: state.waiting ?? null },
  builderDetail: {
    job: running ? { kind: running.kind, target: running.target, title: running.title, builder: running.builder ?? "claude", provider: running.provider ?? running.account ?? null, model: running.model ?? null, account: running.account ?? null, tool: running.tool ?? null, step: step(running), elapsed: min(running.startedAt), quietMin: Math.round(min(heartbeat?.at ?? running.startedAt) ?? 0), runDir: running.runDir, ...extras(running.runDir) } : null,
    openPrs,
    queue,
    skipped,
  },
  upNext,
  builderInbox: inbox,
  health: [
    { name: "Builder tick", color: checkedMin == null ? "a" : checkedMin > 30 ? "r" : "g", text: checkedMin == null ? "no tick yet" : `${checkedMin} min ago` },
    { name: "Job starts (24 h)", color: "g", text: `${(state.starts ?? []).filter((t) => Date.now() - Date.parse(t) < 864e5).length} of ${cfg.caps.startsPer24h}` },
  ],
  needsYou,
  rules: { reset: true, catalog: CATALOG, values: Object.fromEntries(CATALOG.map((r) => [r.key, r.key === "builder.ci.trigger.command" ? commandText(cfg.ci.trigger.command) : r.key === CI_KEY && cfg.ci.trigger.method === "rerun" ? "actions" : r.key.replace(/^builder./, "").split(".").reduce((o, p) => o?.[p], cfg)])) },
  ...(accounts ? { accounts, usage: { at: readCache()?.at ?? null } } : {}),
  extra: { builds: builds.slice(0, 300), activity },
};
console.log(JSON.stringify(out));
