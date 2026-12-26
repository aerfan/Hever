#!/usr/bin/env node
// A Hever brain for the starter reviewer (contract: ../docs/state-schema.md). It reads the reviewer's own files
// (state.json, reviewer.log, control.json, settings.json) and never calls GitHub, so --json is fast.
//
//   node reviewer/brain.mjs --json
//   node reviewer/brain.mjs pause|resume|stop reviews|all
//   node reviewer/brain.mjs review <PR number>          put this PR first on the next tick
//   node reviewer/brain.mjs review-stop <PR number>     end its running review, or skip it until its next push
//   node reviewer/brain.mjs approve <owner/repo#N@commit>  approve this PR on GitHub at this commit
//   node reviewer/brain.mjs set rule.reviewer.<key> <value>
//   node reviewer/brain.mjs log review <PR number>       the newest run log of this PR
//   node reviewer/brain.mjs defaults                         every setting back to its default (settings.json is copied first)
//
// Point Hever at it in config.json:  "brain": ["node", "/path/to/reviewer/brain.mjs"]
// Use the same --config / REVIEWER_CONFIG as the scheduled tick if your config is not next to tick.mjs.
import { hhmm } from "../core/ghlimit.mjs";
import { copyFileSync, existsSync, mkdirSync, statSync } from "node:fs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readCache, readUsage } from "../core/meter.mjs";
import { loadRouteConfig } from '../core/config.mjs';
import { routingState } from '../core/route.mjs';
import { setRoleSetting, resetRoleSettings } from '../core/provider-settings.mjs';
import { activeLimit, limitCard } from "../core/ghlimit.mjs";
import { probeCodex, readCodexStatus } from "./codexmeter.mjs";
import { readAgyCached } from "./agymeter.mjs";
import { fallbackIds, queueTimes, waitingFor as waitingOn } from "./plan.mjs";
import { modelFamily } from "../core/auto.mjs";
import { providersFor } from "../core/providers.mjs";
import { dataDir } from "../core/config.mjs";
import { join } from "node:path";
import { appendLog, DEFAULTS, gh, killTree, loadConfig, now, paths, pidUp, readJson, readText, resetOf, tailText, writeJsonAtomic } from "./common.mjs";
import { manualApproval, prStates } from "./prstate.mjs";
import { reviewQuality } from "./quality.mjs";
import { approvePr, noteApproval, TARGET } from "./approve.mjs";
import { reviewLog } from "./runlog.mjs";

const cfg = loadConfig();
const P = paths(cfg);
const REST = process.argv.slice(2).filter((a, i, all) => a !== "--config" && all[i - 1] !== "--config" && !/^--config=/.test(a));
const [verb, arg, arg2] = REST;
const control = readJson(P.control, {});
const routeProviders = (() => { try { return providersFor(loadRouteConfig()); } catch { return []; } })();
const modelsOf = (id) => (routeProviders.find((p) => p.id === id)?.models ?? []).filter((m) => !m.kinds || m.kinds.includes("review")).map((m) => m.id);
const withCurrent = (list, cur) => [...new Set([...list, ...[cur].flat().filter((x) => typeof x === "string" && x)])];
const LANES = ["words", "light", "screens", "critical"];
const LANE_TEXT = { words: "docs-only PRs", light: "small code PRs", screens: "PRs that change screens", critical: "big or risky PRs" };
const CLAUDE_MODELS = ["claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5", "claude-opus-5-6", "claude-fable-5-2"];
const EFFORTS = ["low", "medium", "high", "xhigh", "max"];
const NAMES = { claude: "Claude", codex: "Codex", agy: "Antigravity", nvidia: "NVIDIA (free)" };
const DAILY = routeProviders.filter((p) => p.kind === "cli" && p.daily === true && NAMES[p.id]).map((p) => p.id);
const fallbackItems = ["claude", ...routeProviders.filter((p) => p.kind === "cli" && modelsOf(p.id).length && NAMES[p.id]).map((p) => p.id)];
const fallbackChoices = fallbackItems.length > 1 ? [fallbackIds(cfg.fallback).join(",")] : [];
const nameList = (v) => String(v).split(",").map((id) => NAMES[id] ?? id).join(", then ");
const agyCommand = (routeProviders.find((p) => p.id === "agy")?.command ?? []).find((a) => /(^|[\\/])agy(\.exe)?$/.test(a)) ?? "agy";
const state = readJson(P.state, {});
const say = (ok, text) => { console.log(text); process.exit(ok ? 0 : 1); };
const saveControl = (c) => { mkdirSync(cfg.dataDir, { recursive: true }); writeJsonAtomic(P.control, c); };
const numOfKey = (k) => Number(String(k).split("#")[1]);
const ALERT_KEY = /^([\w.-]+\/[\w.-]+)#(\d+)-([0-9a-f]{7})$/;
const repoOfKey = (k) => String(k).split("#")[0];
const picks = [...new Set((control.reviewFirst ?? []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
const jobKeys = new Set((state.jobs ?? []).map((j) => `${j.repo}#${j.number}`));
const queued = (state.lastReport ?? []).filter((r) => r.ok && r.key && !jobKeys.has(r.key));
const MAX_PICKS = 50;

// ---- the settings the panel can change (Settings page, "rules") ------------------------------------------------------
const CATALOG = [
  { key: "reviewer.ownPrs", section: "Reviewer", label: "Review PRs I opened", help: "Off: your own PRs are skipped, unless you add one with Queue a PR.", type: "bool", default: DEFAULTS.ownPrs },
  { key: "reviewer.manualOnly", section: "Reviewer", label: "Review only PRs I queue", help: "On: automatic reviews stop, and only the PRs you add with Queue a PR are reviewed.", type: "bool", default: DEFAULTS.manualOnly },
  { key: "reviewer.post", section: "Reviewer", label: "Post reviews to GitHub", help: "Off: each review is saved to a file and nothing is posted. On: it is posted as a comment.", type: "bool", default: false },
  { key: "reviewer.codex.fast", section: "Reviewer", label: "Codex fast mode", help: "On: Codex runs about twice as fast. Turns itself off after 31 December 2026, when free fast mode ends.", type: "bool", default: false },
  { key: "reviewer.cooldown.enabled", section: "Reviewer", label: "Wait for a quiet PR", help: "On: a review starts only once a PR has had no new push for a while. Do next skips the wait.", type: "bool", default: true },
  { key: "reviewer.cooldown.minutes", section: "Reviewer", label: "Quiet PR time", help: "How long a PR must go without a new push before its review starts.", type: "num", default: 10, min: 1, max: 10, unit: "min" },
  { key: "reviewer.others.enabled", section: "Reviewer", label: "Check other reviewers' points", help: "On: after its own review, the model also checks other reviewers' comments and the author's answers, and keeps only what it confirms.", type: "bool", default: true },
  { key: "reviewer.code.enabled", section: "Reviewer", label: "Check names against the code", help: "On: names in the PR are looked up in a read-only copy of the code. Mismatches are notes, never blockers.", type: "bool", default: false },
  { key: "reviewer.code.path", section: "Reviewer", label: "Code copy folder", help: "Your local copy of the code. The reviewer updates it and only reads it.", type: "text", readOnly: true, setIn: "the reviewer's config file, code.path", showWhen: { key: "reviewer.code.enabled", is: [true] }, default: DEFAULTS.code.path },
  { key: "reviewer.code.branch", section: "Reviewer", label: "Code branch", help: "The branch the copy follows.", type: "text", readOnly: true, setIn: "the reviewer's config file, code.branch", showWhen: { key: "reviewer.code.enabled", is: [true] }, default: DEFAULTS.code.branch },
  { key: "reviewer.approve", section: "Reviewer", label: "Approve when it looks good", help: "On: a review that finds nothing is posted as an approval. Your own PRs only get a comment.", type: "bool", default: false },
  { key: "reviewer.approveOptional", section: "Reviewer", label: "Approve when only optional points remain", help: "On: a review with nothing to fix before merge approves the PR and lists its optional points, also points that wait on another PR. Off: it is posted as a comment.", type: "bool", default: DEFAULTS.approveOptional, showWhen: { key: "reviewer.approve", is: [true] } },
  { key: "reviewer.testsOptional", section: "Reviewer", label: "Missing tests are optional", help: "On: when a rule or its code is already right and only a test for it is missing or too thin, the point is optional and does not hold the merge. A wrong test still does. Off: the reviewer decides each time.", type: "bool", default: DEFAULTS.testsOptional },
  { key: "reviewer.requestChanges", section: "Reviewer", label: "Request changes when it finds problems", help: "On: a review that finds problems blocks merging until a newer one clears it. Your own PRs only get a comment.", type: "bool", default: false },
  { key: "reviewer.requestChangesOn", section: "Reviewer", label: "Request changes for", help: "Blockers only: must fix (F) points block merging, and should fix (S) points are a comment. Blockers and concerns: any point blocks.", type: "choice", choices: ["blockers", "concerns"], choiceLabels: { blockers: "Blockers only", concerns: "Blockers and concerns" }, showWhen: { key: "reviewer.requestChanges", is: [true] }, default: DEFAULTS.requestChangesOn },
  { key: "reviewer.withdrawOnPush", section: "Reviewer", label: "Withdraw old reviews on a new push", help: "On: new commits clear this reviewer's older approvals and change requests right away.", type: "bool", default: DEFAULTS.withdrawOnPush },
  { key: "reviewer.maxParallel", section: "Reviewer", label: "Reviews at once", help: "How many PRs are reviewed side by side. Each provider's own limit still applies.", type: "num", default: 2, min: 1, max: 6 },
  { key: "reviewer.caps.quietDeadMinutes", section: "Reviewer", label: "Quiet minutes before a review counts as dead", help: "A running review with no heartbeat for this long is ended and retried.", type: "num", default: 10, min: 3, max: 120, unit: "min" },
  { key: "reviewer.clashes", section: "Reviewer", label: "Check for taken version numbers", help: "On: a review says when an older open PR already takes the same document version. It never blocks the merge.", type: "bool", default: DEFAULTS.clashes },
  { key: "reviewer.logs.packDays", section: "Reviewer", label: "Compress review logs after", help: "Older logs and saved diffs are compressed to save disk space. Nothing is deleted.", type: "num", default: DEFAULTS.logs.packDays, min: 1, max: 90, unit: "days" },
  { key: "reviewer.together", section: "Reviewer", label: "Run both looks at the same time", help: "On: both looks start together, so a review ends sooner. If the first fails, the second is stopped and its usage is lost.", type: "bool", default: DEFAULTS.together },
  ...(process.platform === "darwin" ? [{ key: "reviewer.keepAwake", section: "Reviewer", label: "Keep the Mac awake during reviews", help: "On: the Mac stays awake while a review runs or a PR waits for quiet. Closing the lid still puts it to sleep.", type: "bool", default: DEFAULTS.keepAwake }] : []),
  { key: "reviewer.triage.riskyDocsOn", section: "Reviewer lanes", label: "Treat money documents as risky", help: `On: any change to these documents counts as big or risky. Documents: ${(cfg.triage.riskyDocs ?? []).map((p) => String(p).split("/").pop().replace(/^implementation-|-module\.md$|\.md$/g, "")).join(", ") || "none set in the config file"}.`, type: "bool", default: DEFAULTS.triage.riskyDocsOn },
  { key: "reviewer.triage.criticalMinLines", section: "Reviewer lanes", label: "Critical from this many lines", help: "A PR this big goes in the critical lane even without a risky path.", type: "num", default: 800, min: 50, max: 20000, unit: "lines" },
  { key: "reviewer.triage.hugeLines", section: "Reviewer lanes", label: "Huge from this many lines", help: "A PR this big is reviewed on its riskiest files only.", type: "num", default: 2000, min: 100, max: 100000, unit: "lines" },
  { key: "reviewer.codex.enabled", section: "Reviewer second look", label: "Codex gives second looks", help: "On: Codex gives the second look while it has room. Off: the next provider with room gives it.", type: "bool", default: false },
  { key: "reviewer.codex.weekCap", section: "Codex limits", label: "Codex weekly cap for second looks", help: "Once the Codex week is this full, only big or risky PRs get its second look.", type: "num", default: 60, min: 0, max: 100, unit: "%" },
  { key: "reviewer.prmap.enabled", section: "Reviewer PR map", label: "PR map from a cheap model", help: "A cheap model writes a short map of the changes to guide the reviewer.", type: "bool", default: false },
  ...LANES.map((l) => ({ key: `reviewer.claudeModel.${l}`, path: `models.${l}`, section: "Reviewer models", label: `Claude for ${LANE_TEXT[l]}`, help: `The Claude model that reviews ${LANE_TEXT[l]} (the ${l} lane).`, type: "choice", dropdown: true, choices: withCurrent(CLAUDE_MODELS, [cfg.models?.[l], DEFAULTS.models[l]]), default: DEFAULTS.models[l] })),
  { key: "reviewer.effort", section: "Reviewer models", label: "Claude effort", help: "How hard Claude thinks on each review. Empty uses the model's own default.", type: "choice", dropdown: true, choices: withCurrent(["", ...EFFORTS], cfg.effort), choiceLabels: { "": "Model default" }, default: DEFAULTS.effort },
  ...LANES.map((l) => ({ key: `reviewer.claudeEffort.${l}`, path: `efforts.${l}`, section: "Reviewer models", label: `Claude effort for ${LANE_TEXT[l]}`, help: `How hard Claude thinks on ${LANE_TEXT[l]}. Empty follows Claude effort.`, type: "choice", dropdown: true, choices: withCurrent(["", ...EFFORTS], cfg.efforts?.[l]), choiceLabels: { "": `Claude effort setting (${cfg.effort || "default"})` }, default: "" })),
  ...(modelsOf("codex").length ? LANES.flatMap((l) => [
    { key: `reviewer.codex.laneModel.${l}`, path: `codex.models.${l}`, section: "Reviewer models", label: `Codex for ${LANE_TEXT[l]}`, help: `The Codex model for the second look, and for a fallback review, on ${LANE_TEXT[l]}.`, type: "choice", dropdown: true, choices: withCurrent(["", ...modelsOf("codex")], cfg.codex?.models?.[l]), choiceLabels: { "": "Codex default" }, default: "" },
    { key: `reviewer.codex.laneEffort.${l}`, path: `codex.efforts.${l}`, section: "Reviewer models", label: `Codex effort for ${LANE_TEXT[l]}`, help: `How hard Codex thinks on ${LANE_TEXT[l]}.`, type: "choice", dropdown: true, choices: withCurrent(["", "low", "medium", "high", "xhigh"], cfg.codex?.efforts?.[l]), choiceLabels: { "": `Codex effort setting (${cfg.codex?.effort || "default"})` }, default: "" },
  ]) : []),
  { key: "reviewer.fallback.enabled", section: "Reviewer fallback", label: "Fall back when Claude is full", help: "On: when Claude is at its limit, the next provider reviews instead of waiting. Those reviews are comments.", type: "bool", default: false },
  ...(fallbackChoices.length ? [{ key: "reviewer.fallback.order", path: "fallback.providers", list: true, section: "Reviewer fallback", label: "Review order", help: "Who reviews first while it has room. The next one with room gives the second look.", type: "choice", order: true, items: fallbackItems, itemLabels: Object.fromEntries(fallbackItems.map((id) => [id, NAMES[id] ?? id])), choices: fallbackChoices, choiceLabels: Object.fromEntries(fallbackChoices.map((c) => [c, nameList(c)])), default: "claude,codex" }] : []),
  { key: "reviewer.bothLooks", section: "Reviewer second look", label: "Post only when both looks are done", help: "On: a review posts only with its second look. If that fails, the first review is kept and only the second runs again.", type: "bool", default: true },
  { key: "reviewer.fallback.strongBackup", path: "fallback.strongBackup", section: "Reviewer second look", label: "Backup second look", help: "Tried next when a second look fails, before the rest of the order.", type: "choice", dropdown: true, choices: withCurrent(["", ...fallbackItems.filter((id) => id !== "claude")], cfg.fallback?.strongBackup), choiceLabels: { "": "The review order", ...Object.fromEntries(fallbackItems.map((id) => [id, NAMES[id] ?? id])) }, default: "" },
  ...LANES.map((l) => ({ key: `reviewer.fallback.secondFirst.${l}`, path: `fallback.secondFirst.${l}`, section: "Reviewer second look", label: `Second look on ${LANE_TEXT[l]}`, help: `Who gives the second look on ${LANE_TEXT[l]} while it has room. Otherwise the usual order applies.`, type: "choice", dropdown: true, choices: withCurrent(["", ...fallbackItems.filter((id) => id !== "claude")], cfg.fallback?.secondFirst?.[l]), choiceLabels: { "": "Codex, then the review order", ...Object.fromEntries(fallbackItems.map((id) => [id, NAMES[id] ?? id])) }, default: "" })),
  ...fallbackItems.map((id) => ({ key: `reviewer.fallback.${id}AtOnce`, path: `fallback.caps.${id}.atOnce`, section: "Reviewer fallback", label: `${(NAMES[id] ?? id).replace(/ \(free\)$/, "")} reviews at once`, help: `How many PRs ${NAMES[id] ?? id} reviews side by side. More is faster but uses its limits sooner.`, type: "num", default: 1, min: 1, max: 6, unit: "reviews" })),
  ...(modelsOf("agy").length ? ["words", "light", "critical"].map((l) => ({ key: `reviewer.fallback.agyModel.${l}`, path: `fallback.models.agy.${l}`, section: "Reviewer fallback", label: `Antigravity for ${LANE_TEXT[l]}`, help: `The Antigravity model when it reviews ${LANE_TEXT[l]}. Screens PRs never go to it.`, type: "choice", dropdown: true, choices: withCurrent(["", ...modelsOf("agy")], cfg.fallback?.models?.agy?.[l]), choiceLabels: { "": "First listed model" }, default: "" })) : []),
  ...DAILY.flatMap((id) => [
    ...["words", "light", "critical"].map((l) => ({ key: `reviewer.fallback.${id}Model.${l}`, path: `fallback.models.${id}.${l}`, section: "Reviewer fallback", label: `${NAMES[id].replace(/ \(free\)$/, "")} for ${LANE_TEXT[l]}`, help: `The ${NAMES[id]} model when it reviews ${LANE_TEXT[l]}. Screens PRs never go to it.`, type: "choice", dropdown: true, choices: withCurrent(modelsOf(id), cfg.fallback?.models?.[id]?.[l]), choiceLabels: Object.fromEntries(modelsOf(id).map((m) => [m, m.replace(/^[^/]+\//, "")])), default: modelsOf(id)[0] })),
    { key: `reviewer.fallback.${id}SecondModel`, path: `fallback.secondModels.${id}`, section: "Reviewer fallback", label: `${NAMES[id].replace(/ \(free\)$/, "")} for second looks`, help: `The ${NAMES[id]} model for second looks.`, type: "choice", dropdown: true, choices: withCurrent(["same", ...modelsOf(id)], cfg.fallback?.secondModels?.[id]), choiceLabels: { same: "Same as its review model", ...Object.fromEntries(modelsOf(id).map((m) => [m, m.replace(/^[^/]+\//, "")])) }, default: "same" },
    { key: `reviewer.fallback.${id}DayCap`, path: `fallback.caps.${id}.dayReviews`, section: `${NAMES[id].replace(/ \(free\)$/, "")} limits`, label: `${NAMES[id].replace(/ \(free\)$/, "")} fallback reviews per day`, help: `The most ${NAMES[id]} reviews and second looks in 24 hours.`, type: "num", default: 10, min: 1, max: 500, unit: "reviews" },
  ]),
  ...(modelsOf("agy").length ? [{ key: "reviewer.fallback.agyWeekCap", path: "fallback.caps.agy.weekCap", section: "Antigravity limits", label: "Antigravity weekly cap", help: "Antigravity takes no fallback review once its week is this full.", type: "num", default: 90, min: 1, max: 100, unit: "%" }] : []),
  { key: "reviewer.fallback.approve", section: "Reviewer fallback", label: "Fallback reviews can approve", help: "On: a fallback review can approve when its second look finds nothing. Off: it is always a comment.", type: "bool", default: false },
  { key: "reviewer.caps.weekPct", section: "Claude limits", label: "Claude weekly cap for reviews", help: "No new Claude review once its week is this full. With fallback on, the next provider takes it.", type: "num", default: DEFAULTS.caps.weekPct, min: 1, max: 100, unit: "%" },
  { key: "reviewer.caps.startsPer24h", section: "Reviewer caps", label: "Reviews started in 24 hours", help: "No new review once this many started in the last 24 hours.", type: "num", default: DEFAULTS.caps.startsPer24h, min: 1, max: 500, unit: "reviews" },
  ...LANES.map((l) => ({ key: `reviewer.caps.minutes.${l}`, section: "Reviewer caps", label: `Time cap for ${LANE_TEXT[l]}`, help: `For ${LANE_TEXT[l]}: how long each look may run before it is stopped.`, type: "num", default: DEFAULTS.caps.minutes[l], min: 2, max: 180, unit: "min" })),
  { key: "reviewer.codex.effort", section: "Reviewer second look", label: "Codex default effort", help: "How hard Codex thinks when a lane has no effort of its own.", type: "choice", dropdown: true, choices: withCurrent(["low", "medium", "high", "xhigh"], cfg.codex?.effort), default: DEFAULTS.codex.effort },
  { key: "reviewer.fallback.strongCritical", section: "Reviewer fallback", label: "Big or risky PRs wait for Claude or Codex", help: "On: only Claude or Codex review big or risky PRs, and those PRs wait when both are full.", type: "bool", default: true },
  { key: "reviewer.fallback.claudeFivePct", section: "Claude limits", label: "Fall back when Claude 5 h reaches", help: "The next provider takes over once Claude's 5 hour limit is this full.", type: "num", default: 95, min: 50, max: 100, unit: "%" },
  ...(modelsOf("agy").length ? [{ key: "reviewer.fallback.agyFivePct", path: "fallback.caps.agy.fivePct", section: "Antigravity limits", label: "Antigravity 5 h cap", help: "Antigravity takes no fallback review once its 5 hour limit is this full.", type: "num", default: 95, min: 1, max: 100, unit: "%" }] : []),
  ...(modelsOf("codex").length ? [
    { key: "reviewer.fallback.codexWeekCap", path: "fallback.caps.codex.weekCap", section: "Codex limits", label: "Codex weekly cap for fallback reviews", help: "Codex takes no fallback review once its week is this full.", type: "num", default: 90, min: 1, max: 100, unit: "%" },
    { key: "reviewer.fallback.codexFivePct", path: "fallback.caps.codex.fivePct", section: "Codex limits", label: "Codex 5 h cap for fallback reviews", help: "Codex takes no fallback review once its 5 hour limit is this full.", type: "num", default: 95, min: 1, max: 100, unit: "%" },
  ] : []),
  { key: "reviewer.prmap.model", section: "Reviewer PR map", label: "PR map model", help: "GPT models run through Codex and use its limits. NVIDIA models are free but slower.", type: "choice", dropdown: true, choices: withCurrent([...new Set([...Object.values(cfg.codex?.models ?? {}), ...modelsOf("nvidia"), "nvidia/nvidia/nemotron-3-ultra-550b-a55b"])], cfg.prmap?.model), choiceLabels: Object.fromEntries([...new Set([...Object.values(cfg.codex?.models ?? {}), ...modelsOf("nvidia"), "nvidia/nvidia/nemotron-3-ultra-550b-a55b"])].map((m) => [m, /^gpt-/i.test(m) ? `${m} (Codex)` : m.replace(/^[^/]+\//, "")])), default: "nvidia/nvidia/nemotron-3-ultra-550b-a55b" },
];
const SECTION_ORDER = ["Reviewer", "Reviewer lanes", "Reviewer models", "Reviewer second look", "Reviewer fallback", "Reviewer caps", "Claude limits", "Codex limits", "Antigravity limits", "Reviewer PR map"];
CATALOG.sort((a, b) => (SECTION_ORDER.indexOf(a.section) + 1 || 99) - (SECTION_ORDER.indexOf(b.section) + 1 || 99));

function wakeTick() {
  if (process.env.HEVER_NO_WAKE) return false;
  try { spawn(process.execPath, [fileURLToPath(new URL("./tick.mjs", import.meta.url)), "--config", cfg.configFile], { detached: true, stdio: "ignore", env: process.env }).unref(); return true; } catch { return false; }
}

function setRule(key, raw) {
  const k = String(key).replace(/^rule\./, "");
  const r = CATALOG.find((x) => x.key === k);
  if (!r) say(false, `${key} is not a setting of this brain`);
  if (r.readOnly) say(false, `${r.label} is set in ${r.setIn}, never from the panel`);
  let v;
  if (r.type === "bool") { if (!/^(true|false)$/.test(raw)) say(false, `${k} is On or Off`); v = raw === "true"; }
  else if (r.order) { const ids = String(raw ?? "").split(",").filter(Boolean); if (!ids.length || new Set(ids).size !== ids.length || !ids.every((x) => r.items.includes(x))) say(false, `${k} is a list of ${r.items.join(", ")}, each once`); v = ids; }
  else if (r.type === "choice") { v = String(raw ?? ""); if (!r.choices.includes(v)) say(false, `${k} is one of ${r.choices.join(", ")}`); if (r.list) v = v ? v.split(",") : []; }
  else { v = Number(raw); if (!Number.isFinite(v) || v < r.min || v > r.max) say(false, `${k} is a number from ${r.min} to ${r.max}`); }
  const saved = readJson(P.settings, {});
  let o = saved;
  const parts = (r.path ?? k.replace(/^reviewer\./, "")).split(".");
  parts.slice(0, -1).forEach((p) => { o = o[p] = typeof o[p] === "object" && o[p] ? o[p] : {}; });
  o[parts.at(-1)] = v;
  mkdirSync(cfg.dataDir, { recursive: true });
  writeJsonAtomic(P.settings, saved);
  appendLog(cfg, `panel: set ${k} ${v}`);
  if (k === "reviewer.maxParallel" && v > cfg.maxParallel && wakeTick()) say(true, `${r.label}: ${v}. Waiting reviews start now.`);
  if (k === "reviewer.manualOnly") { const woke = v !== cfg.manualOnly && wakeTick(); say(true, v ? `Manual mode on: only PRs you queue are reviewed.${woke ? " Up next updates now." : ""}` : `Manual mode off: automatic reviews are back.${woke ? " Waiting reviews start now." : ""}`); }
  say(true, k === "reviewer.requestChanges" ? (v ? `Reviews that find ${cfg.requestChangesOn === "concerns" ? "blockers or concerns" : "blockers"} will be posted as change requests.` : "Reviews that find problems are posted as plain comments.") : k === "reviewer.approve" ? (v ? "Reviews that look good will be posted as approvals." : "Every review is posted as a plain comment.") : k === "reviewer.post" ? (v ? "Reviews will be posted to GitHub as comments." : "Dry run: reviews are saved to files, nothing is posted.") : `${r.label}: ${v}`);
}

// "defaults": every setting back to its default. The saved changes are copied to settings.json.bak-<time> first,
// then only the keys of CATALOG are taken out of settings.json, so the file's other content stays. A value set in the
// config file itself is kept: the page then still shows it as changed.
function resetRules() {
  const saved = readJson(P.settings, {});
  const gone = [];
  for (const r of CATALOG) {
    const parts = (r.path ?? r.key.replace(/^reviewer./, "")).split(".");
    const holder = parts.slice(0, -1).reduce((o, p) => (o && typeof o[p] === "object" ? o[p] : null), saved);
    if (holder && parts.at(-1) in holder) { delete holder[parts.at(-1)]; gone.push(r.label); }
  }
  if (!gone.length) say(true, "Every reviewer setting is already at its default.");
  const back = P.settings + ".bak-" + new Date().toISOString().replace(/[-:]/g, "").slice(0, 13);
  if (existsSync(P.settings)) copyFileSync(P.settings, back);
  mkdirSync(cfg.dataDir, { recursive: true });
  writeJsonAtomic(P.settings, saved);
  appendLog(cfg, `panel: defaults (${gone.length} back to default, copy in ${back})`);
  say(true, `${gone.length} reviewer setting${gone.length === 1 ? "" : "s"} back to default: ${gone.join(", ")}.`);
}

function writeMeters() {
  const codexStatus = cfg.codex?.enabled || fallbackIds(cfg.fallback).includes("codex") ? readCodexStatus() : null;
  const agyStatus = modelsOf("agy").length ? readAgyCached({ command: agyCommand, file: join(cfg.dataDir, "agy-usage.json") }) : null;
  const t = new Date().toISOString();
  for (const [id, st] of [["codex", codexStatus], ["agy", agyStatus]]) {
    if (!st) continue;
    const file = join(dataDir(), "meters", `${id}.json`), body = { fiveHour: st.five ?? null, week: st.week ?? null, fiveResets: st.fiveResets ?? null, weekResets: st.weekResets ?? null };
    const old = readJson(file, null);
    if (old && Date.now() - Date.parse(old.at) < 5 * 60_000 && JSON.stringify({ ...old, at: undefined }) === JSON.stringify({ ...body, at: undefined })) continue;
    try { mkdirSync(join(dataDir(), "meters"), { recursive: true }); writeJsonAtomic(file, { at: t, ...body }); } catch {}
  }
  return { codexStatus, agyStatus };
}

// ---- verbs ---------------------------------------------------------------------------------------------------------------
if (verb && verb !== "--json") {
  if (verb === 'set' && String(arg).startsWith('route.')) {
    try { say(true, setRoleSetting(loadRouteConfig(), arg, arg2)); } catch (e) { say(false, e.message); }
  }
  if (verb === 'defaults') resetRoleSettings();
  if (["pause", "resume", "stop"].includes(verb)) {
    if (arg !== "reviews" && arg !== "all") say(false, `this brain has only the reviews part, not "${arg}"`);
    const c = { ...control, state: verb === "resume" ? "on" : verb === "pause" ? "paused" : "stopped", since: now() };
    if (verb === "stop") { c.stoppedAt = now(); for (const j of state.jobs ?? []) if (j.pid && pidUp(j.pid)) killTree(j.pid); }
    saveControl(c);
    appendLog(cfg, `panel: ${verb} reviews`);
    say(true, verb === "stop" ? "Reviewer stopped; running reviews were ended." : verb === "pause" ? "Reviewer paused: running reviews finish, nothing new starts." : "Reviewer is back on.");
  }
  if (verb === "review" || verb === "review-stop") {
    const stop = verb === "review-stop";
    const targets = new Set([
      ...(state.jobs ?? []).map(j => `${j.repo}#${j.number}@${j.head}`),
      ...(state.lastReport ?? []).filter(r => (r.ok || r.coolingUntil) && r.head).map(r => `${r.key}@${r.head}`),
    ]);
    let target = arg;
    if (/^[1-9]\d{0,8}$/.test(arg) && cfg.repos.length === 1) {
      target = [...targets].find(x => x.startsWith(`${cfg.repos[0]}#${arg}@`)) ?? Number(arg);
    }
    const again = /^([\w.-]+\/[\w.-]+)#[1-9]\d{0,8}$/.exec(String(arg ?? ""));
    if (again && !stop && cfg.repos.includes(again[1])) target = [...targets].find(x => x.startsWith(`${arg}@`)) ?? arg;
    if (!(typeof target === "number" && !stop) && !(again && !stop && target === arg && cfg.repos.includes(again[1])) &&
        (!targets.has(target) || !cfg.repos.includes(target.split("#")[0]) || !/@[0-9a-f]{40}$/.test(target)))
      say(false, "Choose a current PR row with its repository and commit.");
    const key = stop ? "stopPr" : "reviewFirst";
    const same = (x) => String(x).split("@")[0] === String(target).split("@")[0] || x === Number(String(target).split("#")[1]?.split("@")[0]);
    saveControl({ ...control, [key]: [...new Set([target, ...(control[key] ?? [])])], ...(stop ? {} : { stopPr: (control.stopPr ?? []).filter((x) => !same(x)) }) });
    const live = stop ? (state.jobs ?? []).find((j) => `${j.repo}#${j.number}@${j.head}` === target && j.pid && pidUp(j.pid)) : null;
    if (live) { killTree(live.pid); appendLog(cfg, `panel: stopped the running review of ${live.repo}#${live.number}`); say(true, `${live.repo}#${live.number}: review stopped. It runs again on the next push.`); }
    say(true, `${String(target).split("@")[0]}: ${stop ? "skipped for this commit" : wakeTick() ? "starts now, ahead of the other waiting PRs" : "requested first on the next tick"}.`);
  }
  if (verb === "approve") {
    const file = join(cfg.dataDir, "pr-states.json");
    let r;
    try { r = approvePr({ target: arg, repos: cfg.repos, ghFn: gh }); }
    catch (e) { say(false, `Could not approve: ${String(e.stderr || e.message || e).trim().split("\n")[0].slice(0, 200)}`); }
    noteApproval({ file, target: arg, at: r.at, moved: r.moved });
    if (!r.ok) say(false, r.text);
    appendLog(cfg, `panel: ${r.already ? "already approved" : "approved"} ${arg.split("@")[0]} at ${TARGET.exec(arg)[3].slice(0, 7)}`);
    const live = (state.jobs ?? []).find((j) => `${j.repo}#${j.number}@${j.head}` === arg && j.pid && pidUp(j.pid));
    const waits = (state.lastReport ?? []).some((x) => (x.ok || x.coolingUntil) && `${x.key}@${x.head}` === arg);
    if (live || waits) saveControl({ ...control, stopPr: [...new Set([arg, ...(control.stopPr ?? [])])], reviewFirst: (control.reviewFirst ?? []).filter((x) => String(x).split("@")[0] !== arg.split("@")[0] && x !== numOfKey(arg.split("@")[0])) });
    if (live) killTree(live.pid);
    say(true, `${r.text}${live ? " Its running review was stopped." : waits ? " Its waiting review was skipped." : ""}`);
  }
  if (verb === "alert-dismiss" || verb === "alert-retry") {
    const keys = [...new Set(REST.slice(1))];
    if (!keys.length || keys.length > 200 || keys.some((k) => !ALERT_KEY.test(k))) say(false, "Choose a card from Needs you.");
    if (keys.some((k) => !state.alerts?.[k] && !(control.dismissAlerts ?? []).includes(k) && !(control.retryAlerts ?? []).includes(k))) say(false, "That card is already gone.");
    const retry = verb === "alert-retry", prs = [...new Set(keys.map((k) => { const m = ALERT_KEY.exec(k); return `${m[1]}#${m[2]}`; }))].filter((x) => cfg.repos.includes(x.split("#")[0]));
    const listKey = retry ? "retryAlerts" : "dismissAlerts";
    saveControl({ ...control, [listKey]: [...new Set([...(control[listKey] ?? []), ...keys])], ...(retry ? { reviewFirst: [...new Set([...prs, ...(control.reviewFirst ?? [])])], stopPr: (control.stopPr ?? []).filter((x) => !prs.includes(String(x).split("@")[0])) } : {}) });
    appendLog(cfg, `panel: ${retry ? "review again" : "dismiss"} ${keys.join(", ")}`);
    if (retry) say(true, `${prs.map((x) => "#" + x.split("#")[1]).join(", ")}: queued to review again${wakeTick() ? ", starting now" : " on the next tick"}.`);
    say(true, keys.length === 1 ? "Card dismissed." : `${keys.length} cards dismissed.`);
  }
  if (verb === "order") {
    if (arg !== "review") say(false, `this brain orders reviews only, not "${String(arg ?? "").slice(0, 20)}"`);
    const list = String(arg2 ?? "");
    if (REST.length !== 3 || !/^(none|\d{1,6}(,\d{1,6}){0,49})$/.test(list)) say(false, `order review needs up to ${MAX_PICKS} PR numbers separated by commas, or none`);
    const nums = list === "none" ? [] : [...new Set(list.split(",").map(Number))];
    const allowed = new Set([...queued.map((r) => numOfKey(r.key)), ...picks]);
    const bad = nums.filter((n) => !allowed.has(n));
    if (bad.length) say(false, `${bad.length === 1 ? "PR" : "PRs"} ${bad.join(", ")} ${bad.length === 1 ? "is" : "are"} not waiting for a review, so the order was not changed.`);
    saveControl({ ...control, reviewFirst: nums });
    appendLog(cfg, `panel: order reviews ${nums.join(",") || "none"}`);
    say(true, nums.length ? `Up next order saved: PR ${nums.join(", PR ")}.` : "Up next cleared: no PR is picked.");
  }
  if (verb === "log") {
    if (arg !== "review" || REST.length !== 3 || !/^\d{1,6}$/.test(arg2)) say(false, "log review needs one PR number, up to 6 digits.");
    const found = reviewLog(cfg.runsDir, String(Number(arg2)));
    if (!found) say(false, `No review log for PR ${Number(arg2)} yet.`);
    await new Promise((done) => process.stdout.write(JSON.stringify(found) + "\n", done));
    process.exit(0);
  }
  if (verb === "set") setRule(arg, arg2 ?? "");
  if (verb === "defaults") resetRules();
  if (verb === "pr-states") {
    const r = prStates({ history: state.history ?? [], file: join(cfg.dataDir, "pr-states.json"), ghFn: gh, force: true });
    say(!r.error, r.error ? `Could not read whether the PRs are open, merged or closed: ${r.error}` : r.fetched ? "Read whether each reviewed PR is open, merged or closed." : "Read less than a minute ago.");
  }
  if (verb === "meter") {
    const parts = [];
    try { const u = await readUsage({ force: true }); const bad = Object.values(u?.accounts ?? {}).filter((a) => a.error).length; if (Object.keys(u?.accounts ?? {}).length) parts.push(bad ? `Claude limits read, ${bad} account could not be read.` : "Claude limits read."); } catch {}
    if (cfg.codex?.enabled || fallbackIds(cfg.fallback).includes("codex")) {
      const r = probeCodex({ command: cfg.codex.command || "codex", model: cfg.codex.models?.light || cfg.codex.model });
      const s = readCodexStatus();
      parts.push(r.ok ? "Codex read." : `Codex could not be read: ${String(r.why).slice(0, 160)}${s?.at ? `; last reading ${s.at}` : ""}.`);
    }
    if (modelsOf("agy").length) parts.push(readAgyCached({ command: agyCommand, file: join(cfg.dataDir, "agy-usage.json"), force: true }) ? "Antigravity read." : "Antigravity could not be read.");
    writeMeters();
    say(true, parts.join(" ") || "No other provider to read.");
  }
  say(false, `${verb} is not supported by this brain`);
}

// ---- state ----------------------------------------------------------------------------------------------------------------
const min = (t) => (t ? Math.max(0, Math.round((Date.now() - Date.parse(t)) / 60_000)) : null);
const prUrl = (repo, n) => `https://github.com/${repo}/pull/${n}`;
function alertCards() {
  const hidden = new Set([...(control.dismissAlerts ?? []), ...(control.retryAlerts ?? []), ...Object.keys(state.dismissedAlerts ?? {})]);
  const rows = Object.entries(state.alerts ?? {}).filter(([k, a]) => !hidden.has(k) && Date.now() - Date.parse(a.at) < 2 * 864e5).map(([k, a]) => {
    const m = ALERT_KEY.exec(k), t = /\(([^()]+)\)\. It waits for a new push\.$/.exec(a.text ?? "");
    return { k, a, repo: m?.[1] ?? null, n: m ? Number(m[2]) : null, why: a.why ?? t?.[1] ?? a.text };
  });
  const groups = new Map();
  for (const r of rows) groups.set(r.why, [...(groups.get(r.why) ?? []), r]);
  return [...groups.values()].map((g) => {
    const keys = g.map((r) => r.k), prs = [...new Map(g.filter((r) => r.repo).map((r) => [`${r.repo}#${r.n}`, r])).values()], since = g.map((r) => r.a.at).sort()[0];
    const actions = [...(prs.length ? [{ verb: "alert-retry", args: keys, label: g.length > 1 ? "Review all again" : "Review again", primary: true, hides: true }] : []), ...prs.slice(0, 12).map((r) => ({ url: prUrl(r.repo, r.n), label: g.length > 1 ? `#${r.n}` : "Open PR" })), { verb: "alert-dismiss", args: keys, label: "Dismiss", hides: true }];
    if (g.length === 1) return { severity: "high", owner: "you", text: g[0].a.text, status: "The reviewer stopped on this and waits for a new push.", since, alerts: keys, actions };
    const list = prs.map((r) => `#${r.n}`).join(", ");
    return { severity: "high", owner: "you", text: `${g.length} reviews failed on the same problem: ${g[0].why}.`, status: `PRs ${list}. Each waits for a new push.`, since, alerts: keys, prs: prs.map((r) => ({ repo: r.repo, n: r.n })), actions };
  });
}
const tailLines = (file, maxBytes = 65_536) => tailText(file, maxBytes).split(/\r?\n/).filter(Boolean);

function step(j) {
  for (const l of tailLines(j.log, 60_000).reverse()) {
    try {
      const m = JSON.parse(l);
      if (m.type !== "assistant") continue;
      for (const part of [...(m.message?.content ?? [])].reverse()) {
        if (part.type === "tool_use") return `${part.name}${part.input?.file_path ? `: ${String(part.input.file_path).split(/[\\/]/).pop()}` : ""}`;
        if (part.type === "text" && part.text?.trim()) return part.text.trim().replace(/\s+/g, " ").slice(0, 100);
      }
    } catch {}
  }
  return "starting";
}

const jobs = (state.jobs ?? []).map((j) => {
  const up = Boolean(j.pid && pidUp(j.pid));
  const done = up || !j.runDir ? null : readJson(`${j.runDir}/done.json`, null);
  return { ...j, up, done, ok: (done?.primary ?? done?.claude)?.reason === "ok" };
});
const running = jobs.filter((j) => j.up);
const ended = jobs.filter((j) => !j.up);
const ctl = control.state ?? "on";
const checkedMin = min(state.checkedAt);
const history = state.history ?? [];
const prStatesFile = readJson(join(cfg.dataDir, "pr-states.json"), null), prStatesNow = prStatesFile?.prs ?? {};

const logLines = tailLines(P.log, 256 * 1024);
const activity = logLines.map((l) => /^(\S+Z) (.*)$/.exec(l)).filter((m) => m && Date.parse(m[1]) > Date.now() - 2 * 864e5).map((m) => ({ t: m[1], src: "reviews", text: m[2].slice(0, 200) })).reverse();

const needsYou = alertCards();
{ const card = limitCard(); if (card) needsYou.push(card); }
if (!cfg.repos.length || !cfg.trustedAuthors.length) needsYou.unshift({ severity: "high", owner: "you", text: `Set "repos" and "trustedAuthors" in ${cfg.configFile}.`, status: "The reviewer has nothing to watch yet." });
const unposted = !cfg.post ? history.filter((h) => !h.posted).length : 0;
if (unposted) needsYou.push({ severity: "low", owner: "you", text: `${unposted} review${unposted === 1 ? " is" : "s are"} saved and not posted (dry run).`, status: `Read them in ${cfg.runsDir}, then turn on Post reviews to GitHub in Settings if you like them.` });

const meterAccounts = () => {
  const u = readCache();
  if (!u?.accounts) return undefined;
  const list = Object.entries(u.accounts).map(([key, a]) => ({
    key, dir: a.configDir, role: "reviewer", doingNow: running.filter((j) => j.account === key).map((j) => `${j.repo}#${j.number}`),
    fiveHour: a.error ? null : a.fiveHour ?? null, week: a.error ? null : a.week ?? null, fiveResets: a.fiveResets ?? null, weekResets: a.weekResets ?? null,
    readAt: a.readAt ?? u.at, ...(a.error ? { usageError: a.error, ...(a.loginExpired ? { login: "expired" } : {}) } : {}),
  }));
  return list.length ? list : undefined;
};
const accounts = meterAccounts();
const postWaits = Boolean(cfg.post && activeLimit());
const endStep = (j) => (j.ok ? (postWaits ? "finished, posts when GitHub's limit refills" : "finished, recorded on the next tick") : "ended without a result, recorded on the next tick");
const fileAt = (f, birth) => { try { const s = statSync(f); return new Date(birth ? s.birthtimeMs || s.ctimeMs : s.mtimeMs).toISOString(); } catch { return null; } };
const readCount = (f) => tailLines(f, 400_000).filter((l) => /"type":"tool\.completed"/.test(l) && !/"error":true/.test(l) && /"name":"(read|grep|glob|list|view|find|search)/i.test(l)).length;
const shortName = (id) => (NAMES[id] ?? id ?? "").replace(/ \(free\)$/, "");
function stagesOf(j) {
  const dir = j.runDir;
  const job = dir ? readJson(`${dir}/job.json`, null) : null, hb = dir ? readJson(`${dir}/heartbeat.json`, null) : null, done = j.done;
  let two = job?.codex ? { provider: "codex", name: "Codex", model: job.codex.model ?? null, capMin: job.codex.minutes ?? null, log: `${dir}/codex.log`, reason: done?.codex?.reason }
    : job?.second ? { provider: job.second.provider, name: j.secondName ?? shortName(job.second.provider), model: job.second.model ?? null, capMin: job.second.minutes ?? null, log: `${dir}/second.log`, reason: done?.second?.reason } : null;
  const sw = done?.second?.provider ? { provider: done.second.provider, name: done.second.name, model: done.second.model, log: done.second.log, reason: done.second.reason } : hb?.secondProvider ? { provider: hb.secondProvider, name: hb.secondName, model: hb.secondModel, log: hb.secondLog } : null;
  if (two && sw && sw.provider !== two.provider) Object.assign(two, { provider: sw.provider, name: shortName(sw.provider) || sw.name, model: sw.model ?? two.model, log: `${dir}/${sw.log ?? "second.log"}`, reason: sw.reason ?? two.reason });
  if (!two && sw) Object.assign((two = {}), { provider: sw.provider, name: shortName(sw.provider) || sw.name, model: sw.model, capMin: job?.backups?.[0]?.minutes ?? null, log: `${dir}/${sw.log ?? "second.log"}`, reason: sw.reason });
  const guess = two ? fileAt(two.log, true) : null;
  const secondAt = done?.secondAt ?? hb?.secondAt ?? guess;
  const firstEnd = done?.firstEnd ?? hb?.firstEnd ?? (hb?.together ? null : secondAt) ?? (done ? done.endedAt ?? null : null);
  const firstOk = done ? (done.primary ?? done.claude)?.reason === "ok" : hb?.firstOk ?? (secondAt && !hb?.together ? true : null);
  const firstState = !firstEnd ? (j.up ? "running" : "failed") : firstOk ? "done" : "failed";
  const first = { key: "first", label: "First review", provider: j.provider ?? null, name: shortName(j.provider ?? j.builder ?? "claude"), model: j.model ?? null, account: j.account ?? null, state: firstState, startedAt: j.startedAt ?? null, endedAt: firstEnd, capMin: j.minutes ?? null };
  if (!two) return [first, { key: "second", label: "Second look", state: "none" }];
  const secondEnd = done?.secondEnd ?? hb?.secondEnd ?? (done && secondAt ? done.endedAt ?? null : null), secondReason = two.reason ?? hb?.secondReason;
  const secondState = firstState === "failed" ? "skipped" : !secondAt ? "waiting" : secondEnd ? (secondReason === "ok" ? "done" : secondReason === "unread" ? "unread" : "failed") : j.up ? "running" : "failed";
  const reads = secondAt ? readCount(two.log) : 0;
  return [first, { key: "second", label: "Second look", provider: two.provider, name: two.name, model: two.model, state: secondState, startedAt: secondAt, endedAt: secondEnd, capMin: two.capMin, ...(reads ? { reads } : {}), ...(hb?.retry && secondState === "running" ? { retry: true } : {}) }];
}
const liveStep = (j, stages) => stages[1].state === "running" && stages[0].state !== "running" ? (stages[1].retry ? "asked to read the files again" : stages[1].reads ? `${stages[1].reads} file${stages[1].reads === 1 ? "" : "s"} read` : "reading the PR") : step(j);
const watchRow = (j) => {
  const base = { n: j.number, repo: j.repo, title: j.title, lane: j.lane, provider: j.provider ?? j.account ?? null, builder: j.builder ?? 'claude', model: j.model, ...(j.account ? { account: j.account } : {}), typical: j.minutes, by: null, url: prUrl(j.repo, j.number) };
  if (j.up) return { ...base, status: "active", step: step(j), elapsed: min(j.startedAt), over: (min(j.startedAt) ?? 0) > j.minutes };
  const end = Date.parse(j.done?.endedAt ?? "");
  const elapsed = Number.isFinite(end) && Number.isFinite(Date.parse(j.startedAt)) ? Math.max(0, Math.round((end - Date.parse(j.startedAt)) / 60_000)) : min(j.startedAt);
  return { ...base, status: j.ok ? "finished" : "ended", step: endStep(j), elapsed, over: false };
};
const pickRow = (n) => {
  const job = jobs.find((j) => j.number === n);
  if (job) return { n, repo: job.repo, title: job.title ?? "", why: job.up ? "Its review is running now." : !job.ok ? "Its review ended without a result and is recorded on the next tick." : postWaits ? "Its review finished and posts when GitHub's limit refills." : "Its review finished and is recorded on the next tick.", stuck: false };
  const q = queued.find((r) => numOfKey(r.key) === n);
  if (q) return { n, repo: repoOfKey(q.key), title: q.title ?? "", why: q.wait ?? "Starts on the next tick.", stuck: false };
  const seen = (state.lastReport ?? []).find((r) => r.key && numOfKey(r.key) === n);
  if (!seen) return { n, title: "", why: "Shows its status at the next check.", stuck: false };
  const retry = /retry|runs failed/.test(seen.why ?? ""), mine = seen.why === "you opened this PR";
  return { n, repo: repoOfKey(seen.key), title: seen.title ?? "", why: mine ? "Picked: it starts on the next tick." : retry ? "Picked: it skips its retry wait and starts on the next tick." : `Won't start: ${seen.why ?? "not eligible"}.`, stuck: !retry && !mine };
};
const upNextReview = [...picks.map(pickRow), ...queued.filter((r) => !picks.includes(numOfKey(r.key))).map((r) => ({ n: numOfKey(r.key), repo: repoOfKey(r.key), title: r.title ?? "", why: r.wait ?? "Starts on the next tick.", stuck: false }))].slice(0, Math.max(8, picks.length));
const cooling = ctl === "on" && !cfg.manualOnly ? (state.lastReport ?? []).filter((r) => r.key && !r.ok && Date.parse(r.coolingUntil) > Date.now() && !jobKeys.has(r.key)).map((r) => ({ ...r, wait: `Waits for a quiet PR: starts about ${hhmm(r.coolingUntil)} if no new push comes` })) : [];
const firstRank = (r) => { const key = String(r.key), n = numOfKey(r.key); const i = (control.reviewFirst ?? []).findIndex((x) => x === n || String(x) === key || String(x).split("@")[0] === key); return i < 0 ? 1e6 : i; };
const firstOrder = (rows) => rows.map((r, i) => [r, i]).sort((a, b) => firstRank(a[0]) - firstRank(b[0]) || (a[0].turn ?? 1e6) - (b[0].turn ?? 1e6) || a[1] - b[1]).map(([r]) => r);
const manualHeld = cfg.manualOnly ? queued.filter((r) => /^manual mode/.test(r.wait ?? "")) : [], waitingQ = queued.filter((r) => !manualHeld.includes(r));
const inLine = ctl === "on" ? firstOrder(waitingQ).filter((r) => !r.wait || r.wait === "waits for a free slot") : [];
const places = new Map(queueTimes({ rows: inLine, running, history, slots: cfg.maxParallel }).map((t, i) => [inLine[i].key, t]));
const headline = [running.length ? `Reviewing ${running.length} PR${running.length === 1 ? "" : "s"}` : "", ended.length ? `${ended.length} ${ended.every((j) => j.ok) ? endStep({ ok: true }) : ended.some((j) => j.ok) ? "ended, recorded on the next tick" : endStep({ ok: false })}` : "", waitingQ.length ? `${waitingQ.length} waiting${running.length || ended.length ? "" : " to start"}` : ""].filter(Boolean).join(" · ") || (cfg.manualOnly ? "Waiting for PRs you queue" : "Nothing to review");
const manualHead = cfg.manualOnly ? `Manual mode${headline === "Waiting for PRs you queue" ? ": waiting for PRs you queue" : ` · ${headline}`}` : headline;
const posted = history.filter((h) => h.posted === true);
const saved = history.filter((h) => h.posted !== true);
const values = Object.fromEntries(CATALOG.map((r) => { const v = (r.path ?? r.key.replace(/^reviewer\./, "")).split(".").reduce((o, p) => o?.[p], cfg); return [r.key, Array.isArray(v) ? v.join(",") : v]; }).filter(([, v]) => v !== undefined));

const { codexStatus, agyStatus } = writeMeters();
const pauseOf = (id) => (Date.parse(state.providerPauses?.[id]) > Date.now() ? state.providerPauses[id] : null);
const liftOf = (id) => { const l = state.pauseLifts?.[id]; return !pauseOf(id) && Date.now() - Date.parse(l?.at) < 864e5 ? l.at : null; };
const dailyStatus = DAILY.map((id) => { const since = Date.now() - 864e5, cap = Number(cfg.fallback?.caps?.[id]?.dayReviews ?? 10), day = history.filter((h) => (h.provider === id || h.second === id || h.tried?.includes(id)) && Date.parse(h.at) > since).length + (state.jobs ?? []).filter((j) => j.provider === id || j.second === id).length;
  return { id, name: NAMES[id], day, dayCap: cap, order: fallbackIds(cfg.fallback).indexOf(id) + 1, pausedUntil: Date.parse(state.providerPauses?.[id]) > Date.now() ? state.providerPauses[id] : null, models: modelsOf(id) }; });
const out = {
  ...(codexStatus || agyStatus || dailyStatus.length || accounts ? { usage: { ...(accounts ? { at: readCache()?.at ?? null } : {}), ...(codexStatus ? { codex: { ...codexStatus, pausedUntil: pauseOf("codex"), pauseResets: resetOf(state, "codex", pauseOf("codex")), liftedAt: liftOf("codex") } } : {}), ...(agyStatus ? { agy: { ...agyStatus, pausedUntil: pauseOf("agy"), pauseResets: resetOf(state, "agy", pauseOf("agy")), liftedAt: liftOf("agy") } } : {}), ...(dailyStatus.length ? { daily: dailyStatus } : {}) } } : {}),
  ...(cfg.router ? { providerRouting: routingState({ usage: { ...readCache(), providerPauses: state.providerPauses } }) } : {}),
  control: { reviews: { state: ctl, since: control.since ?? null, ...(cfg.manualOnly ? { manual: true } : {}) }, reviewFirst: (control.reviewFirst ?? []).filter(Number.isInteger) },
  reviews: {
    router: !!cfg.router,
    headline: ctl !== "on" ? `Reviewer ${ctl}` : manualHead,
    capacity: (() => { const c = state.reviewCapacity, limited = (c?.limited ?? []).filter((x) => Date.parse(x.until) > Date.now()); return limited.length ? { count: limited.length, limited: limited.map((x) => ({ ...x, name: x.id === "claude" ? "Claude" : NAMES[x.id] ?? x.id })), blocked: Boolean(c.blocked), until: limited[0].until, why: c.why ?? null } : null; })(),
    modelLimits: Object.entries(state.modelPauses ?? {}).filter(([, t]) => Date.parse(t) > Date.now()).sort((x, y) => Date.parse(x[1]) - Date.parse(y[1])).map(([model, until]) => ({ model, until, resetsAt: resetOf(state, model, until), provider: "claude", waiting: waitingOn({ state, cfg, model }) })),
    slots: ctl === "on" && state.reviewSlots && queued.length ? { set: cfg.maxParallel, now: running.length, why: state.reviewSlots.why ?? null } : { set: cfg.maxParallel, now: running.length },
    checkedMin, held: 0,
    saved: saved.slice(0, 40).map((h) => ({ t: h.at, repo: h.repo, n: h.number, verdict: h.verdict, event: "SAVED", saved: true, posted: false })),
  },
  watcher: { prs: running.map((j) => [j, stagesOf(j)]).map(([j, stages]) => ({ n: j.number, repo: j.repo, target: `${j.repo}#${j.number}@${j.head}`, title: j.title, author: j.author ?? null, status: "active", stages, step: liveStep(j, stages), lane: j.lane, provider: j.provider ?? j.account ?? null, builder: j.builder ?? 'claude', model: j.model, ...(j.account ? { account: j.account } : {}), elapsed: min(j.startedAt), typical: j.minutes, over: (min(j.startedAt) ?? 0) > j.minutes, by: null, url: prUrl(j.repo, j.number) })) },
  upNext: { review: firstOrder([...waitingQ, ...manualHeld, ...cooling]).slice(0, 200).map((r) => ({ ...(places.get(r.key) ?? {}), repo: r.key.split("#")[0], target: r.head ? `${r.key}@${r.head}` : null, n: Number(String(r.key).split("#")[1]), title: r.title ?? "", author: r.author ?? null, why: r.wait ?? "Starts on the next tick.", stuck: false })) },
  health: [
    ...(process.platform === "darwin" ? [{ name: "Keep the Mac awake", color: cfg.keepAwake ? "g" : "a", text: cfg.keepAwake ? (running.length ? `on: awake for ${running.length} review${running.length === 1 ? "" : "s"}` : "on, during reviews") : "off: reviews stop while it sleeps" }] : []),
    { name: "Reviewer tick", color: checkedMin == null ? "a" : checkedMin > 30 ? "r" : "g", text: checkedMin == null ? "no tick yet" : `${checkedMin} min ago` },
    { name: "Posting", color: cfg.post ? "g" : "a", text: cfg.post ? "on: comments are posted" : "dry run: nothing is posted" },
    { name: "Reviews started (24 h)", color: "g", text: `${(state.starts ?? []).filter((t) => Date.now() - Date.parse(t) < 864e5).length} of ${cfg.caps.startsPer24h}` },
  ],
  needsYou: [...needsYou].sort((x, y) => (y.severity === "high") - (x.severity === "high")),
  ...(accounts ? { accounts } : {}),
  rules: { reset: true, catalog: CATALOG, values },
  settings: {},
  extra: {
    verdicts: history.map((h) => ({ t: h.at, repo: h.repo, n: h.number, title: h.title ?? null, author: h.author ?? null, head: h.head ?? /-([0-9a-f]{7})(?:-\d+)?[\\/][^\\/]*$/.exec(h.file ?? "")?.[1] ?? null, verdict: h.verdict, posted: h.posted === true, event: h.approved ? "APPROVE" : h.requested ? "REQUEST_CHANGES" : h.posted ? "COMMENT" : "SAVED", lane: h.lane ?? null, model: h.model ?? null, provider: h.provider ?? null, second: h.second ?? null, secondName: h.secondName ?? null, secondModel: h.secondModel ?? null, secondOk: h.secondOk ?? null, held: h.held ?? null, waitsOn: Array.isArray(h.waitsOn) ? h.waitsOn : [], leftOut: h.leftOut ?? null, minutes: h.minutes ?? null, prState: prStatesNow[`${h.repo}#${h.number}`] ?? null, youApproved: manualApproval(prStatesNow[`${h.repo}#${h.number}`], history, `${h.repo}#${h.number}`) })),
    prStatesAt: prStatesFile?.at ?? null,
    me: state.me ?? null,
    quality: (() => { try { return reviewQuality({ history, prStates: prStatesNow, waiting: Object.values(state.prs ?? {}).filter((x) => x?.held?.reason === "no second look" && x.held.verdict === "LOOKS_GOOD").length }); } catch { return null; } })(),
    activity,
  },
};
await new Promise((done) => process.stdout.write(JSON.stringify(out) + "\n", done));
