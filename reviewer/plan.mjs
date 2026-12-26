// The reviewer's decisions, as small pure functions so the selftest can check each one without GitHub or a model:
// who gets reviewed, full or delta, whether Codex looks too, whether a PR map is made, the retry back-off, and posting.

import { readFileSync } from "node:fs";
import { modelPausedUntil } from "../core/auto.mjs";

export const BACKOFF_MIN = [15, 30, 60];
export const MAX_RETRIES = 4; // after this many failed runs on one head it waits for a new push
export const backoffMin = (n) => BACKOFF_MIN[Math.min(Math.max(n, 1), BACKOFF_MIN.length) - 1];

// Is this PR to be reviewed now? st is the saved record for the PR (or undefined). Returns { ok, why }.
// picked: you chose it with Do next, so earlier failures don't hold it back (one more try, now).
export function eligibility(pr, st, cfg, nowMs = Date.now(), { picked = false } = {}) {
  const author = String(pr.author?.login ?? pr.author ?? "").toLowerCase();
  const labels = (pr.labels ?? []).map((x) => String(x.name ?? x).toLowerCase());
  if (pr.isDraft) return { ok: false, why: "draft" };
  if (!cfg.trustedAuthors.includes(author)) return { ok: false, why: `author ${author || "unknown"} is not in trustedAuthors` };
  if ((cfg.skipLabels ?? []).some((l) => labels.includes(String(l).toLowerCase()))) return { ok: false, why: "has a skip label" };
  if (st?.lastHead === pr.headRefOid && !picked) return { ok: false, why: "this head was already reviewed" };
  if (st?.skipHead === pr.headRefOid && !picked) return { ok: false, why: "skipped from the panel until the next push" };
  const r = st?.retry;
  if (r?.head === pr.headRefOid && !picked) {
    if (r.n >= MAX_RETRIES) return { ok: false, why: `${r.n} runs failed on this head; waits for a new push` };
    if (Date.parse(r.until) > nowMs) return { ok: false, why: `retry back-off until ${r.until}` };
  }
  if (cfg.cooldown?.enabled && !picked && st?.seen?.head === pr.headRefOid) {
    const left = Date.parse(st.seen.at) + Math.max(0, Number(cfg.cooldown.minutes) || 0) * 60_000 - nowMs;
    if (left > 0) return { ok: false, coolingUntil: new Date(nowMs + left).toISOString(), why: `cooling down after a push: starts in ${Math.ceil(left / 60_000)} min if no new push comes` };
  }
  return { ok: true, why: st?.lastHead === pr.headRefOid ? "asked to review again" : st?.lastHead ? "new push since the last review" : "not reviewed yet" };
}

// A re-review looks only at the change since the head it last reviewed. Without a known last head (or when GitHub
// cannot compare, for example after a force push) it falls back to the whole PR.
export function reviewMode(st, head, deltaOk = true) {
  if (st?.lastHead && st.lastHead !== head && deltaOk) return { mode: "delta", since: st.lastHead };
  return { mode: "full", since: null };
}

export function fallbackDecision({ cfg, lane, claudeWeekPct, claudeFivePct, options = [], nowMs = Date.now() }) {
  const fb = cfg.fallback ?? {};
  if (fb.enabled !== true) return { use: false, why: "fallback is off" };
  const weekCap = Number(cfg.caps?.weekPct ?? 100), fiveCap = Number(fb.claudeFivePct ?? 95);
  const weekFull = Number.isFinite(claudeWeekPct) && claudeWeekPct >= weekCap, fiveFull = Number.isFinite(claudeFivePct) && claudeFivePct >= fiveCap;
  if (!weekFull && !fiveFull) return { use: false, why: "Claude has room" };
  const claude = weekFull ? `Claude week at ${Math.round(claudeWeekPct)}%, the reviewer cap is ${weekCap}%` : `Claude 5 h at ${Math.round(claudeFivePct)}%, the fallback starts at ${fiveCap}%`;
  const { pick, reasons } = pickFallback({ cfg, lane, options, nowMs });
  if (pick) return { use: true, full: true, why: `${claude}; ${[...reasons, `${pick.name} reviews instead`].join("; ")}`, route: { kind: "review", size: lane, provider: pick.provider.id, account: pick.provider.id, builder: "cli", model: pick.model, fallback: true } };
  return { use: false, full: true, why: `${claude}; ${reasons.length ? reasons.join("; ") : "no fallback provider is set"}: waits` };
}

export const claudeOff = (fb) => Array.isArray(fb?.providers) && fb.providers.length > 0 && !fb.providers.map(String).includes("claude");
export const providerOff = (fb, id) => Array.isArray(fb?.providers) && fb.providers.length > 0 && !fb.providers.map(String).includes(id);

export function orderDecision({ cfg, lane, claudeFull, claudeWeekPct, claudeFivePct, options = [], nowMs = Date.now() }) {
  const ids = fallbackIds(cfg.fallback), ci = ids.indexOf("claude"), fb = cfg.fallback ?? {};
  if (claudeOff(fb)) {
    const { pick, reasons } = pickFallback({ cfg, lane, options: options.filter((o) => ids.includes(o.id)), nowMs });
    if (pick) return { use: true, why: `Claude is off in your review order; ${[...reasons, `${pick.name} reviews`].join("; ")}`, route: { kind: "review", size: lane, provider: pick.provider.id, account: pick.provider.id, builder: "cli", model: pick.model, fallback: true } };
    return { use: false, why: `Claude is off in your review order; ${reasons.join("; ") || "no other provider in the order has room"}: waits` };
  }
  const ahead = ci > 0 ? ids.slice(0, ci) : [], behind = ci >= 0 ? ids.slice(ci + 1) : ids;
  const only = (list) => options.filter((o) => list.includes(o.id));
  if (ahead.length) {
    const tryIds = fb.enabled === true ? ahead : ahead.slice(0, 1);
    const { pick, reasons } = pickFallback({ cfg, lane, options: only(tryIds), nowMs });
    if (pick) return { use: true, why: `${pick.name} is ahead of Claude in your order; ${[...reasons, `${pick.name} reviews`].join("; ")}`, route: { kind: "review", size: lane, provider: pick.provider.id, account: pick.provider.id, builder: "cli", model: pick.model, fallback: true } };
    if (fb.enabled !== true) return { use: false, why: `${reasons.join("; ") || "the first provider in your order has no room"}; fallback is off, so nothing else reviews: waits` };
    if (ci < 0 || !claudeFull) return null;
  }
  if (!claudeFull) return null;
  return fallbackDecision({ cfg: { ...cfg, fallback: { ...fb, providers: behind.length ? behind : ["none"] } }, lane, claudeWeekPct, claudeFivePct, options: only(behind), nowMs });
}

export function pauseIsOver({ pausedUntil, hitAt, lastLift = null, status, nowMs = Date.now(), roomBelow = 0.5, settleMs = 30 * 60_000, retryMs = 6 * 3600_000 }) {
  const hit = Date.parse(hitAt), lift = Date.parse(lastLift);
  if (!(Date.parse(pausedUntil) > nowMs) || !(nowMs - hit >= settleMs)) return false;
  if (hit >= lift && hit - lift < retryMs) return false;
  if (!status || status.blocked || !(Date.parse(status.at) - hit >= settleMs)) return false;
  return typeof status.week === "number" && status.week < roomBelow && (status.five == null || status.five < roomBelow);
}

export const STRONG = ["claude", "codex"];

export function pickFallback({ cfg, lane, options = [], nowMs = Date.now(), exclude = [], forSecond = false, primary = null, primaryModel = null }) {
  const fb = cfg.fallback ?? {}, reasons = [];
  for (const { id, provider, status, pausedUntil, modelPauses } of options) {
    const sm = forSecond && fb.secondModels?.[id] && fb.secondModels[id] !== "same" ? fb.secondModels[id] : null;
    if (exclude.includes(id)) continue;
    if (forSecond && id === primary && !(sm && sm !== primaryModel)) continue;
    const name = provider?.label ?? id;
    const skip = (why) => { reasons.push(why); };
    if (!provider || provider.kind !== "cli") { skip(`the fallback provider "${id}" is not in the route config`); continue; }
    const own = fb.models?.[id], model = sm || (own && typeof own === "object" ? own[lane] : null) || (id === "codex" ? cfg.codex?.models?.[lane] || cfg.codex?.model : null) || provider.models?.find((x) => !x.kinds || x.kinds.includes("review"))?.id;
    const m = provider.models?.find((x) => x.id === model);
    if (!m || (m.kinds && !m.kinds.includes("review"))) { skip(`${name} has no review model for the ${lane} lane`); continue; }
    if (lane === "screens" && !forSecond && !(provider.tools ?? []).includes("pen")) { skip(`${name} cannot open design files`); continue; }
    if (lane === "critical" && !forSecond && fb.strongCritical !== false && !STRONG.includes(id)) { skip(`${name} does not take big or risky PRs, which wait for Claude or Codex`); continue; }
    if (Date.parse(pausedUntil) > nowMs) { skip(`${name} is waiting for its quota reset`); continue; }
    if (modelPausedUntil(modelPauses, model, nowMs)) { skip(`${name}'s ${model} is at its usage limit`); continue; }
    if (!status) { skip(`${name} usage could not be read`); continue; }
    if (status.blocked) { skip(`${name} is out of room (${String(status.blocked).replace(/_/g, " ")})`); continue; }
    const caps = fb.caps?.[id] ?? {}, fCap = Number(caps.fivePct ?? fb.fivePct ?? 95), wCap = Number(caps.weekCap ?? fb.weekCap ?? 90);
    if (typeof status.five === "number" && status.five * 100 >= fCap) { skip(`${name} 5 h at ${Math.round(status.five * 100)}%`); continue; }
    if (typeof status.week === "number" && status.week * 100 >= wCap) { skip(`${name} week at ${Math.round(status.week * 100)}%`); continue; }
    return { pick: { id, provider, model, name }, reasons };
  }
  return { pick: null, reasons };
}

export function fallbackSecond({ cfg, lane, primary, primaryModel = null, options = [], nowMs = Date.now(), skip = [] }) {
  const { pick, reasons } = pickFallback({ cfg, lane, options, nowMs, exclude: skip, forSecond: true, primary, primaryModel });
  if (!pick) return { use: false, why: `no other fallback has room for a second look${reasons.length ? ` (${reasons.join("; ")})` : ""}` };
  return { use: true, provider: pick.provider.id, model: pick.model, name: pick.name, why: `${pick.name} gives the second look` };
}

export function laneSecond({ cfg, lane, primary, primaryModel = null, options = [], nowMs = Date.now() }) {
  const id = cfg.fallback?.secondFirst?.[lane];
  if (!id) return null;
  const r = fallbackSecond({ cfg, lane, primary, primaryModel, options: options.filter((o) => o.id === id), nowMs });
  return r.use ? { ...r, why: `${r.name} gives the second look on this lane` } : null;
}

export function secondBackups({ cfg, lane, primary, primaryModel = null, options = [], nowMs = Date.now(), skip = [], max = 2 }) {
  const special = cfg.fallback?.strongBackup || "", out = [];
  const taken = () => [...skip, ...out.map((b) => b.provider)];
  const add = (opts) => { const r = fallbackSecond({ cfg, lane, primary, primaryModel, options: opts, nowMs, skip: taken() }); if (r.use) out.push({ provider: r.provider, model: r.model, name: r.name }); return r.use; };
  if (special) add(options.filter((o) => o.id === special));
  while (out.length < max && add(options));
  return out;
}

export function claudeSecond({ cfg, lane, primary, on = true, busy = false, full = false, pausedUntil = null, name = "Claude" }) {
  if (primary === "claude" || !on) return null;
  const model = modelFor(cfg, lane);
  if (!model) return null;
  if (pausedUntil || busy || full) return null;
  return { use: true, provider: "claude", model, effort: cfg.efforts?.[lane] || cfg.effort, name, why: `${name} gives the second look` };
}

export const heldAction = (held, head) => (!held ? null : held.head === head ? (held.reason === "no second look" ? "second" : null) : "carry");

export const EARLIER_RULE = (file, head) => [
  `An earlier review of commit ${String(head).slice(0, 7)} was finished but not posted, because the PR moved. Its points are in ${file}.`,
  "Do your own review of the current diff first. Then check each earlier point against the current code and keep it only when you confirm it still holds; drop what newer commits fixed.",
  "The earlier review is not evidence on its own, and its verdict never decides yours. Do not mention the earlier review or that it exists.",
].join(" ");
export const previousFor = ({ cfg, st, head, earlier, secondOnly }) => cfg.post === true && !earlier && !secondOnly && st?.lastReview?.posted === true && st.lastReview.file && st.lastHead && st.lastHead !== head ? st.lastHead : null;
export const PREVIOUS_RULE = (file, head, second = false) => [
  `Your earlier review of commit ${String(head).slice(0, 7)} is in ${file}.`,
  "Do your own review of the current diff first. Then check each earlier task against the current code.",
  second ? "Keep only the tasks that still hold, under their earlier IDs, in your own words: one task for each ID, never two IDs in one task. A new point gets a new number that the earlier review did not use." : `After the VERDICT line, start your review body with one line that names each earlier task ID as fixed or still open, like \`Replaces ${String(head).slice(0, 7)}: F1 fixed, S2 still open.\` If the earlier review has no task IDs, write \`Replaces ${String(head).slice(0, 7)}: N fixed, M still open.\` instead. Keep each point that still holds under its earlier ID, in your own words, and do not repeat the fixed ones.`,
  "A point on a line that has not changed since that review, which it did not raise, ends its Why line with \"(missed earlier)\".",
  "When the earlier review holds two tasks about the same problem, keep the first ID and drop the other.",
  "The earlier review is not evidence on its own and never decides your verdict.",
].join(" ");

export const fallbackIds = (fb) => [...new Set((Array.isArray(fb?.providers) && fb.providers.length ? fb.providers : [fb?.provider ?? "codex"]).map(String))];

export function codexDecision({ lane, cfg, weekUsedPct, primaryBuilder = "claude" }) {
  const c = cfg.codex ?? {};
  if (!c.enabled) return { use: false, why: "Codex is off" };
  if (providerOff(cfg.fallback, "codex")) return { use: false, why: "Codex is off in your review order" };
  if (primaryBuilder !== "claude") return { use: false, why: "No independently identified second reviewer for this CLI primary; primary review continues" };
  if (!Number.isFinite(weekUsedPct) || weekUsedPct < 0 || weekUsedPct > 100) return { use: false, why: "the Codex week could not be read; primary review continues" };
  const cap = c.weekCap ?? 60;
  if (!Number.isFinite(cap) || cap < 0 || cap > 100 || weekUsedPct >= cap)
    return { use: false, why: `Codex week at ${Math.round(weekUsedPct)}%, no room under the ${cap}% cap; primary review continues` };
  return { use: true, why: `Codex week at ${Math.round(weekUsedPct)}%, under the ${cap}% cap` };
}

export function mapDecision({ cfg }) {
  const m = cfg.prmap ?? {};
  if (!m.enabled) return { use: false, why: "PR map is off" };
  if (!m.model) return { use: false, why: "prmap.model is not set" };
  return { use: true, why: /^gpt-/i.test(m.model) ? `${m.model} through Codex` : `${m.model} through opencode, free` };
}

// The model for a lane without the router: the config's table. With the router the caller asks core/route.mjs instead.
export const modelFor = (cfg, lane) => cfg.models[lane] ?? cfg.models.light;
export function waitingFor({ state, cfg, model }) {
  const open = new Map((state.lastReport ?? []).filter((r) => r.ok && r.key).map((r) => [r.key, r.head]));
  const jobs = new Set((state.jobs ?? []).map((j) => `${j.repo}#${j.number}`));
  return Object.entries(state.prs ?? {}).filter(([key, st]) => {
    const w = st?.modelWait;
    return w?.model === model && w.lane && open.get(key) === w.head && !jobs.has(key) && (cfg.router || modelFor(cfg, w.lane) === model);
  }).length;
}

// Reads the final answer from a stream-json log. The review is the text of the last "result" event.
export function readsIn(text) {
  let counted = false, reads = 0;
  for (const l of String(text).split("\n")) {
    if (!l.startsWith("{")) continue;
    let j; try { j = JSON.parse(l); } catch { continue; }
    if (j.type === "turn.completed") counted = true;
    if (j.type === "tool.completed" && !j.error && /^(read|grep|glob|list|view|find|search)/i.test(String(j.name ?? ""))) reads++;
    if (j.type === "item.completed" && j.item?.type === "command_execution" && j.item.exit_code === 0) reads++;
  }
  return counted ? reads : null;
}

export const REREAD = "\n\nYour last answer came without reading any file, so it was not used. Read files.txt and every part file it lists before you answer. An answer with no file read is thrown away again.\n";

export function parseRun(text) {
  let result = null, error = false;
  const limit = /usage_limit_reached|rate_limit_error|overloaded_error/.test(String(text)); // only read when the run failed
  for (const l of String(text).split("\n")) {
    if (!l.startsWith("{")) continue;
    let j; try { j = JSON.parse(l); } catch { continue; }
    if (j.type === "result") { result = typeof j.result === "string" ? j.result : result; error = Boolean(j.is_error); }
  }
  return { result, error, limit };
}

// "VERDICT: LOOKS_GOOD | CONCERNS | BLOCKERS" on the first line; the body is the rest.
const REPLACES_SRC = "[*_`]*Replaces (?:the review of\\b|[0-9a-f]{7,40}\\b)";
export const REPLACES_LINE = new RegExp(`^\\s*${REPLACES_SRC}`, "i");
export function splitVerdict(text) {
  const lead = new RegExp(`^\\s*(${REPLACES_SRC}[^\\n]*)\\n+(?=\\s*VERDICT:)`, "i").exec(String(text ?? ""));
  const rest = lead ? String(text).slice(lead[0].length) : String(text ?? "");
  const m = /^\s*VERDICT:\s*(LOOKS_GOOD|CONCERNS|BLOCKERS)\s*\n?/i.exec(rest);
  const body = m ? rest.slice(m[0].length).trim() : String(text ?? "").trim();
  return { verdict: m ? m[1].toUpperCase() : "UNKNOWN", body: m && lead ? `${lead[1].trim()}\n\n${body}` : body };
}

const OLD_FIX = /^\s*(\*\*|#+\s*)?Fix before merge\b/im;
const LOOSE_F = /^\s*(?:>\s*|\|\s*|#+\s*|\d+[.)]\s+|[-*+]\s+)*[*_`]*F\d{1,3}\b(?![*_`]*\s+(?:fixed|still|missed)\b)/im;
const LOOSE_ALL = new RegExp(LOOSE_F.source, "gim");
export function secondBlocks(t) {
  const text = String(t ?? "");
  if (OLD_FIX.test(text)) return true;
  const { tasks } = parseReview(text);
  if (tasks.some((x) => x.kind === "F")) return true;
  return (text.match(LOOSE_ALL)?.length ?? 0) > tasks.filter((x) => x.wasF).length;
}
export const waitsOf = (t) => [...new Set((t?.lines ?? []).filter((l) => WAITS.test(l)).flatMap((l) => [...l.matchAll(/#(\d+)/g)].map((m) => Number(m[1]))))];
export const waitsIn = (text) => [...new Set(parseReview(text).tasks.flatMap(waitsOf))];
export function onlyNotBlocking(verdict, body, { optional = true } = {}) {
  if (verdict !== "CONCERNS" || secondBlocks(body)) return false;
  const r = parseReview(body), oldNc = /^\s*(\*\*|#+\s*)?Not checked\b/im.test(String(body ?? ""));
  if (r.tasks.length) return optional && !r.extra.length;
  return !oldNc && /^\s*(\*\*|#+\s*)?Worth a look\b/im.test(String(body ?? ""));
}

const TASK = /^\s*(?:[-*]\s+)?[*_`]*([FS])(\d{1,3})[*_`]*[.:)]?(?=\s|$)(?!\s+(?:fixed|still|missed|and|or)\b)\s*(.*)$/;
const FENCE = /^\s*(```|~~~)/;
const PLACE = /(?:[\w.-]+\/)*[\w.-]*\.[A-Za-z]\w*|:\d+/;
const FIELD = /^\s*(?:Problem|Waits on|Tests only|Now|New|Do|Why|Done when|Story):/i;
const WAITS = /^\s*Waits on:.*#\d+/i;
const taskAt = (lines, i) => { const m = TASK.exec(lines[i]); if (!m) return null; const next = lines.slice(i + 1).find((l) => l.trim()) ?? ""; return !m[3].trim() || PLACE.test(m[3].replace(/[`*]/g, "").split(/\s+/)[0] ?? "") || FIELD.test(next) ? m : null; };
const blankTrim = (a) => { const b = [...a]; while (b.length && !b[0].trim()) b.shift(); while (b.length && !b[b.length - 1].trim()) b.pop(); return b; };
function unwrapFences(lines) {
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^\s*(```|~~~)\s*(text|md|markdown)?\s*$/.exec(lines[i]);
    if (m) {
      const end = lines.findIndex((l, k) => k > i && l.trim() === m[1]);
      const first = lines.slice(i + 1, end < 0 ? i + 1 : end).find((l) => l.trim());
      if (end > i && first && taskAt(lines.slice(i + 1, end), lines.slice(i + 1, end).indexOf(first))) { out.push(...lines.slice(i + 1, end)); i = end; continue; }
    }
    out.push(lines[i]);
  }
  return out;
}
const TESTS_ONLY = /^\s*(?:[-*]\s+)?[*_`]*Tests only\b[*_`]*\s*:/i;
export function settleTests(text, { optional = true } = {}) {
  const src = String(text ?? "");
  if (!src.split("\n").some((l) => TESTS_ONLY.test(l))) return { text: src, ids: [] };
  const lines = unwrapFences(src.replace(/\r/g, "").split("\n")), out = [], ids = [];
  let head = -1, fence = false;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (FENCE.test(l)) { fence = !fence; out.push(l); continue; }
    if (fence) { out.push(l); continue; }
    if (taskAt(lines, i)) { head = out.push(l) - 1; continue; }
    if (!TESTS_ONLY.test(l)) { out.push(l); continue; }
    if (!optional || head < 0 || !/:[*_`\s]*yes\b/i.test(l)) continue;
    const m = TASK.exec(out[head]);
    if (m?.[1] === "F") { out[head] = out[head].replace("F", "S"); ids.push(Number(m[2])); }
  }
  return { text: out.join("\n"), ids };
}
export function parseReview(text) {
  const r = { replaces: "", lead: [], tasks: [], notChecked: [], codeDiffers: [], extra: [] };
  const lines = unwrapFences(String(text ?? "").replace(/\r/g, "").split("\n"));
  let at = "lead", fence = false, task = null, box = null;
  const push = (l) => (at === "task" ? task.lines : at === "code" ? r.codeDiffers : at === "nc" ? r.notChecked : r.lead).push(l);
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (box) { box.push(l); if (/<\/details>/i.test(l)) { const raw = box.join("\n"), inner = raw.replace(/<\/?details[^>]*>/gi, "").replace(/<summary>[\s\S]*?<\/summary>/i, "").split("\n"); (/<summary>\s*Not checked/i.test(raw) ? r.notChecked : r.extra).push(...blankTrim(inner)); box = null; } continue; }
    if (fence) { push(l); if (FENCE.test(l)) fence = false; continue; }
    if (FENCE.test(l)) { fence = true; push(l); continue; }
    if (/^\s*<details\b/i.test(l)) { box = [l]; if (/<\/details>/i.test(l)) { box = null; (/Not checked/i.test(l) ? r.notChecked : r.extra).push(l.replace(/<[^>]+>/g, "").replace(/^\s*Not checked\s*/i, "").trim()); } continue; }
    const code = /^\s*(?:\*\*|#+\s*)Code differs\b[.:*]*\s*(.*)$/i.exec(l);
    if (code) { at = "code"; if (code[1].trim()) r.codeDiffers.push(code[1]); continue; }
    const nc = /^\s*(?:\*\*|#+\s*)Not checked\b[.:*]*\s*(.*)$/i.exec(l);
    if (nc) { at = "nc"; if (nc[1].trim()) r.notChecked.push(nc[1]); continue; }
    const t = taskAt(lines, i);
    if (t && at !== "code") { task = { kind: t[1].toUpperCase(), num: Number(t[2]), head: t[3].trim(), lines: [] }; r.tasks.push(task); at = "task"; continue; }
    push(l);
  }
  if (box) r.extra.push(...box);
  r.lead = blankTrim(r.lead);
  const first = r.lead.findIndex((l) => l.trim());
  if (first >= 0 && REPLACES_LINE.test(r.lead[first])) { r.replaces = r.lead[first].trim(); r.lead = blankTrim(r.lead.slice(first + 1)); }
  for (const x of r.tasks) {
    x.lines = blankTrim(x.lines);
    if (x.lines.some((l) => /^\s*(?:Now|New):/i.test(l))) x.lines = x.lines.filter((l) => !WAITS.test(l));
    if (x.kind === "F" && waitsOf(x).length) { x.kind = "S"; x.wasF = true; }
  }
  r.notChecked = blankTrim(r.notChecked); r.codeDiffers = blankTrim(r.codeDiffers);
  return r;
}
const locTokens = (head) => {
  const out = []; let path = "";
  for (const m of String(head).replace(/[`*"]/g, "").matchAll(/((?:[\w.-]+\/)*[\w.-]*\.[A-Za-z]\w*)?:(\d+)(?:\s*[-\u2013]\s*(\d+))?/g)) {
    if (m[1]) path = m[1].replace(/^\.\//, "");
    if (!path) continue;
    const a = Number(m[2]), b = m[3] ? Number(m[3]) : a, keys = [];
    for (let n = a; n <= Math.min(Math.max(a, b), a + 60); n++) keys.push(`${path}:${n}`);
    out.push({ path, text: m[3] ? `${a}-${b}` : String(a), keys });
  }
  return out;
};
const taskKeys = (t) => new Set(locTokens(t.head).flatMap((x) => x.keys));
const nowOf = (t) => { const l = t.lines.find((x) => /^\s*Now:/i.test(x)); const v = l ? l.replace(/^\s*Now:\s*/i, "").replace(/^[`"\u201c]+|[`"\u201d]+$/g, "").trim() : ""; return v.length >= 8 ? v : ""; };
const clarity = (t) => (t.lines.some((l) => /^\s*(New|Do):/i.test(l)) ? 2 : 0) + (t.lines.some((l) => /^\s*Done when:/i.test(l)) ? 1 : 0) + (t.lines.some((l) => /^\s*Now:/i.test(l)) ? 1 : 0) + (t.lines.some((l) => /^\s*Why:.*["\u201c]/i.test(l)) ? 1 : 0);
const problemAt = (t) => {
  const a = t.lines.findIndex((l) => /^\s*Problem:/i.test(l));
  if (a < 0) return null;
  let b = a + 1;
  while (b < t.lines.length && t.lines[b].trim() && !FIELD.test(t.lines[b]) && !FENCE.test(t.lines[b])) b++;
  return [a, b];
};
const problemOf = (t) => { const at = problemAt(t); return at ? t.lines.slice(...at).join(" ").replace(/^\s*Problem:\s*/i, "").replace(/\s+/g, " ").trim() : ""; };
const BOTH = "(both reviewers)";
function joinTask(a, b) {
  const ca = clarity(a), cb = clarity(b), keep = cb > ca || (cb === ca && b.kind === "F" && a.kind !== "F") ? b : a, other = keep === a ? b : a;
  const have = taskKeys(keep);
  let head = keep.head, last = locTokens(head).pop()?.path ?? "";
  for (const x of locTokens(other.head)) {
    if (x.keys.some((k) => have.has(k))) continue;
    head += x.path === last ? `, :${x.text}` : `, ${x.path}:${x.text}`;
    last = x.path; x.keys.forEach((k) => have.add(k));
  }
  const lines = [...keep.lines];
  if (!problemOf(keep) && problemOf(other)) lines.unshift(`Problem: ${problemOf(other)}`);
  const w = lines.findIndex((l) => /^\s*Why:/i.test(l));
  if (w >= 0) { if (!lines[w].includes(BOTH)) lines[w] = `${lines[w].trimEnd()} ${BOTH}`; }
  else if (!head.includes(BOTH)) head = `${head} ${BOTH}`;
  const kind = a.kind === "F" || b.kind === "F" ? "F" : "S", wait = other.lines.find((l) => WAITS.test(l));
  if (kind === "S" && wait && !waitsOf(keep).length) lines.splice(problemAt({ lines })?.[1] ?? 0, 0, wait);
  return { kind, num: a.num, head, lines: kind === "F" ? lines.filter((l) => !WAITS.test(l)) : lines };
}
const MORE_IDS = /^(?:\s*(?:\/|,|&|\+|and\b)\s*[FS]\d{1,3}\b)+\s*/;
const idsIn = (text) => [...String(text).matchAll(/\b[FS](\d{1,3})\b/g)].map((m) => Number(m[1]));
function foldEmpty(list) {
  const out = []; let wait = [];
  for (const t of list) {
    if (!t.lines.length) { wait.push(t); continue; }
    if (!wait.length) { out.push(t); continue; }
    out.push({ ...t, kind: [t, ...wait].some((x) => x.kind === "F") && !waitsOf(t).length ? "F" : t.kind, head: [t.head, ...wait.map((x) => `${x.kind}${x.num}  ${x.head}`)].join("  "), lines: [...t.lines] });
    wait = [];
  }
  return [...out, ...wait];
}
const pathsOf = (t) => new Set([...String(t.head).replace(/[`*"]/g, "").matchAll(/(?:[\w.-]+\/)*[\w.-]*\.[A-Za-z]\w*/g)].map((m) => m[0].split("/").pop()));
const cleanHead = (head) => head.replace(MORE_IDS, "").replace(/\(also [^)]*\)/gi, "").replace(/\s+[FS]\d{1,3}\s+/g, ", ").trim();
const markBoth = (t) => { const w = t.lines.findIndex((l) => /^\s*Why:/i.test(l)); if (w >= 0 && !t.lines[w].includes(BOTH)) t.lines[w] = `${t.lines[w].trimEnd()} ${BOTH}`; };
export function earlierTasks(text) {
  const plain = String(text ?? "").replace(/<summary>\s*Not checked[\s\S]*?<\/details>/gi, "").replace(/<summary>[\s\S]*?<\/summary>|<\/?details[^>]*>/gi, "");
  return parseReview(plain).tasks;
}
export function mergeTasks(firstTasks, secondTasks, renumber = false, used = 0, earlier = []) {
  const tasks = firstTasks.map((t) => ({ ...t, lines: [...t.lines] })), joined = new Set();
  const before = new Map((renumber ? [] : earlier).map((t) => [t.num, pathsOf(t)]));
  let next = Math.max(used, 0, ...before.keys(), ...tasks.map((t) => t.num)) + 1;
  const added = [];
  for (const raw of foldEmpty(secondTasks)) {
    const files = pathsOf(raw), known = [...new Set([raw.num, ...idsIn(raw.head)])].filter((n) => [...(before.get(n) ?? [])].some((p) => files.has(p)));
    const s = { ...raw, head: before.size ? cleanHead(raw.head) : raw.head };
    const same = tasks.map((t, i) => i).filter((i) => known.includes(tasks[i].num) && !joined.has(i));
    if (same.length === 1) { tasks[same[0]] = joinTask(tasks[same[0]], s); joined.add(same[0]); continue; }
    if (same.length > 1) {
      if (s.kind === "F" && !same.some((i) => tasks[i].kind === "F")) { tasks[same[0]].kind = "F"; tasks[same[0]].lines = tasks[same[0]].lines.filter((l) => !WAITS.test(l)); }
      for (const i of same) { markBoth(tasks[i]); joined.add(i); }
      continue;
    }
    const free = known.find((n) => ![...tasks, ...added].some((t) => t.num === n));
    if (free) { added.push({ ...s, num: free, lines: [...s.lines] }); continue; }
    const keys = taskKeys(s), now = nowOf(s);
    const hits = tasks.map((t, i) => i).filter((i) => [...taskKeys(firstTasks[i])].some((k) => keys.has(k)) || (now && nowOf(firstTasks[i]) === now));
    if (hits.length === 1 && !joined.has(hits[0])) { tasks[hits[0]] = joinTask(tasks[hits[0]], s); joined.add(hits[0]); continue; }
    added.push({ ...s, num: next++, lines: [...s.lines] });
  }
  const all = [...tasks, ...added], rank = (t) => (t.kind === "F" ? 0 : waitsOf(t).length ? 1 : 2), sorted = [0, 1, 2].flatMap((r) => all.filter((t) => rank(t) === r));
  return renumber ? sorted.map((t, i) => ({ ...t, num: i + 1 })) : sorted;
}
const renderTask = (t) => [`${t.kind}${t.num}  ${t.head}`.trimEnd(), ...t.lines].join("\n");
const uniq = (a) => a.filter((l, i) => !l.trim() || a.indexOf(l) === i);
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
export const mentionFor = ({ author, me, verdict }) => {
  const a = String(author ?? "").trim(), m = String(me ?? "").trim();
  return (verdict === "CONCERNS" || verdict === "BLOCKERS") && LOGIN.test(a) && m && a.toLowerCase() !== m.toLowerCase() ? `@${a}` : "";
};
const earlierIds = (line) => [...String(line).matchAll(/\b[FS](\d{1,3})\b/g)].map((m) => Number(m[1]));
export function earlierPoints(line, tasks) {
  const text = String(line ?? "").replace(/\([^)]*\)/g, "");
  if (!text.trim()) return "";
  const say = (done, all, word) => (!all ? "" : done === all ? (all === 1 ? `The earlier point is ${word}.` : `All ${all} earlier points are ${word}.`) : `${done} of ${all} earlier points ${done === 1 ? "is" : "are"} ${word}.`);
  const count = /(\d+) fixed, (\d+) still open/i.exec(text);
  if (count) return say(Number(count[1]), Number(count[1]) + Number(count[2]), "fixed");
  const state = new Map(); let run = [], word = "fixed";
  for (const m of text.matchAll(/\b[FS](\d{1,3})\b|\b(still open|open|not fixed|partly fixed|fixed|withdrawn)\b/gi)) {
    if (m[1]) { run.push(Number(m[1])); if (!state.has(Number(m[1]))) state.set(Number(m[1]), null); continue; }
    if (!run.length) continue;
    const s = m[2].toLowerCase(), done = s === "fixed" || s === "withdrawn";
    if (s === "withdrawn") word = "settled";
    for (const n of run) state.set(n, done);
    run = [];
  }
  if (!state.size || [...state.values()].includes(null)) return "";
  const live = new Set(tasks.map((t) => t.num));
  return say([...state].filter(([n, done]) => done && !live.has(n)).length, state.size, word);
}
function mergeParts({ body, second = "", base = "", renumber = false, notes = [], earlier = [] }) {
  const one = parseReview(body), sec = String(second ?? "").replace(/^\s*VERDICT:[^\n]*\n?/i, "").trim();
  const two = sec && !/^[`*\s]*Nothing further\.?[`*\s]*$/i.test(sec) ? parseReview(sec) : null;
  let tasks = mergeTasks(one.tasks, two?.tasks ?? [], renumber, Math.max(0, ...earlierIds(one.replaces)), earlier);
  for (const n of notes) tasks = [...tasks, { ...n, num: Math.max(0, ...earlierIds(one.replaces), ...tasks.map((t) => t.num)) + 1 }];
  return {
    tasks, replaces: one.replaces, lead: base === "LOOKS_GOOD" && !one.tasks.length && tasks.some((t) => t.kind === "F") ? [] : one.lead,
    extra: [...one.extra, ...(two?.lead ?? []), ...(two?.extra ?? [])].filter((l) => l.trim()),
    notChecked: uniq([...one.notChecked, ...(two?.notChecked ?? [])]).filter((l) => l.trim()),
    codeDiffers: blankTrim(uniq([...one.codeDiffers, ...(two?.codeDiffers ?? [])])),
  };
}
export function mergeReview({ body, second = "", base = "", verdict = "", author = "", me = "", renumber = false }) {
  const one = parseReview(body), sec = String(second ?? "").replace(/^\s*VERDICT:[^\n]*\n?/i, "").trim();
  const two = sec && !/^[`*\s]*Nothing further\.?[`*\s]*$/i.test(sec) ? parseReview(sec) : null;
  const tasks = mergeTasks(one.tasks, two?.tasks ?? [], renumber, Math.max(0, ...earlierIds(one.replaces)));
  let lead = [...one.lead];
  const fIds = tasks.filter((t) => t.kind === "F").map((t) => `F${t.num}`), and = (a) => (a.length > 1 ? `${a.slice(0, -1).join(", ")} and ${a[a.length - 1]}` : a[0] ?? "");
  const said = fIds.length ? `Fix ${and(fIds)} before merge.` : tasks.length ? `Worth fixing: ${and(tasks.map((t) => `${t.kind}${t.num}`))}.` : "";
  if (base === "LOOKS_GOOD" && !one.tasks.length && fIds.length) lead = [said];
  const at = mentionFor({ author, me, verdict });
  if (at) {
    const i = lead.findIndex((l) => l.trim());
    if (i < 0) lead = [`${at} ${said}`.trimEnd()];
    else lead[i] = `${at} ${lead[i].replace(/^\s*(?:@[\w-]+[,:]?\s+)+/, "").trim()}`;
  }
  const extra = [...one.extra, ...(two?.lead ?? []), ...(two?.extra ?? [])].filter((l) => l.trim());
  const nc = uniq([...one.notChecked, ...(two?.notChecked ?? [])]).filter((l) => l.trim());
  const cd = uniq([...one.codeDiffers, ...(two?.codeDiffers ?? [])]);
  const out = [];
  const add = (block) => { if (block.trim()) out.push(block.trimEnd()); };
  add(one.replaces);
  add(lead.join("\n"));
  for (const t of tasks) add(renderTask(t));
  add(extra.join("\n"));
  if (nc.length) add(`<details><summary>Not checked</summary>\n\n${nc.join("\n")}\n\n</details>`);
  if (cd.some((l) => l.trim())) add(`**Code differs**\n\n${blankTrim(cd).join("\n")}`);
  return out.join("\n\n");
}

export function finalVerdict({ base, body, second, optional = true }) {
  if (secondBlocks(second)) return base === "LOOKS_GOOD" ? "CONCERNS" : base;
  const one = parseReview(body), waits = [...waitsIn(body), ...waitsIn(second)];
  if (!waits.length) return base;
  return (base === "LOOKS_GOOD" && !optional) || (base === "BLOCKERS" && one.tasks.length && !secondBlocks(body) && !one.extra.length) ? "CONCERNS" : base;
}

export const MARK = "<!-- pitwall-reviewer -->";
const MAX_POST = 60_000; // GitHub rejects a comment over 65 536 characters

// The text of the file the review is saved as (and, when post is on, the comment).
export const runMark = (run) => `<!-- pitwall-run: ${String(run).replace(/[^\w.-]/g, "").slice(0, 120)} -->`;

const EXACT = "Exact edits for your agent";
function liftDiagrams(lines) {
  const kept = [], charts = [];
  for (let i = 0; i < lines.length; i++) {
    if (!/^\s*```mermaid\s*$/i.test(lines[i])) { kept.push(lines[i]); continue; }
    const end = lines.findIndex((l, k) => k > i && /^\s*```\s*$/.test(l));
    if (end < 0) { kept.push(...lines.slice(i)); break; }
    charts.push(lines.slice(i, end + 1).map((l) => l.trim()).join("\n")); i = end;
  }
  return { kept: blankTrim(kept), charts };
}
const plainOf = (t) => problemOf(t) || t.lines.find((l) => /^\s*Why:/i.test(l))?.replace(/^\s*Why:\s*/i, "").replace(BOTH, "").trim() || t.lines.find((l) => /^\s*Do:/i.test(l))?.replace(/^\s*Do:\s*/i, "").trim() || t.head;
const fold = (title, text) => `<details><summary>${title}</summary>\n\n${text.trim()}\n\n</details>`;
const waitNames = (tasks) => { const a = [...new Set(tasks.flatMap(waitsOf))].map((n) => `#${n}`); return a.length > 1 ? `${a.slice(0, -1).join(", ")} and ${a.at(-1)}` : a[0]; };
const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function composeReview({ head, mode, lane, model, body, second, run = "", replaces = "", base = "", verdict = "", author = "", me = "", notes = [], earlier = [] }) {
  const p = mergeParts({ body, second, base, notes, earlier, renumber: !replaces && !REPLACES_LINE.test(String(body ?? "")) });
  const must = p.tasks.filter((t) => t.kind === "F"), waits = p.tasks.filter((t) => t.kind !== "F" && waitsOf(t).length), nice = p.tasks.filter((t) => t.kind !== "F" && !waitsOf(t).length);
  const good = verdict === "LOOKS_GOOD" && !must.length, at = mentionFor({ author, me, verdict });
  const lead = p.lead.join("\n").replace(/^\s*(?:@[\w-]+[,:]?\s+)+/, "").trim();
  const shaped = p.tasks.length > 0 && p.tasks.every((t) => problemOf(t));
  const out = [], hidden = [];
  const said = good ? "**Looks good to merge.**"
    : must.length ? `**${count(must.length, "thing")} to fix before merge${nice.length ? `, ${nice.length} optional` : ""}.**`
    : verdict === "BLOCKERS" ? "**Please hold the merge.**"
    : waits.length ? `**Nothing to fix here. It waits on ${waitNames(waits)}${nice.length ? `; ${count(nice.length, "optional point")}` : ""}.**`
    : nice.length ? `**Nothing has to change before merge. ${count(nice.length, "optional point")}.**` : "";
  const showLead = Boolean(lead) && (good || !shaped || !must.length);
  const openLead = good ? lead.replace(/^Okay,\s*(\w)/, (_, c) => c.toUpperCase()) : lead;
  out.push([at, said, earlierPoints(p.replaces, p.tasks), ...(good && showLead ? [openLead] : [])].filter(Boolean).join(" "));
  if (!good && showLead) out.push(openLead);
  if (p.extra.length && (!must.length || !p.tasks.length)) out.push(p.extra.join("\n"));
  else if (p.extra.length) hidden.push(p.extra.join("\n"));
  if (lead && !showLead) hidden.unshift(lead);
  const show = (t, label = "") => {
    const { charts } = liftDiagrams(t.lines);
    out.push(`**${label}${t.num}.** ${plainOf(t)}`, ...charts);
  };
  if (good) for (const t of waits) show(t, `Waits on ${waitNames([t])}: `);
  if (!good) { for (const t of must) show(t); for (const t of waits) show(t, `Waits on ${waitNames([t])}: `); for (const t of nice) show(t, "Optional: "); }
  const edits = p.tasks.map((t) => {
    if (good && !waitsOf(t).length) return renderTask(t);
    const span = problemAt(t), lines = span ? t.lines.filter((_, i) => i < span[0] || i >= span[1]) : t.lines;
    return renderTask({ ...t, lines: liftDiagrams(lines).kept });
  });
  if (p.replaces) hidden.unshift(p.replaces);
  if (edits.length || hidden.length) out.push("\u0000");
  if (p.notChecked.length) out.push(fold("Not checked", p.notChecked.join("\n")));
  if (p.codeDiffers.some((l) => l.trim())) out.push(fold("Where the code differs, for information", p.codeDiffers.join("\n")));
  const from = /[0-9a-f]{7,40}\b/.exec(p.replaces)?.[0] ?? String(replaces);
  out.push(`<sub>Automated review of ${String(head).slice(0, 7)}, ${mode === "delta" ? "changes since the last review" : "the whole PR"}, ${lane} lane, ${model}.${from ? ` Replaces the review of ${from.slice(0, 7)}.` : ""}</sub>`);
  const marks = [...(run ? [runMark(run)] : []), MARK].join("\n");
  const title = good && nice.length + waits.length ? `${count(nice.length + waits.length, "optional point")}, with exact edits for your agent` : edits.length ? EXACT : "Earlier points";
  const inner = [...hidden, ...(edits.length ? [`\`F\` must be fixed before merge, \`S\` is optional.${waits.length ? " A point with `Waits on` needs no change here now." : ""}`, ...edits] : [])].join("\n\n");
  const build = (text) => `${out.filter(Boolean).map((x) => (x === "\u0000" ? fold(title, text) : x)).join("\n\n")}\n\n${marks}`;
  let text = build(inner);
  if (text.length > MAX_POST && inner) text = build(`${inner.slice(0, Math.max(0, inner.length - (text.length - MAX_POST) - 80))}\n\n(cut at ${MAX_POST} characters)`);
  if (text.length > MAX_POST) text = `${text.slice(0, MAX_POST - 200)}\n\n(cut at ${MAX_POST} characters)\n\n${marks}`;
  return text;
}

export const staleOwn = (reviews, me, head) => reviews.filter((r) => r.user?.login === me && r.body?.includes(MARK) && (r.state === "APPROVED" || r.state === "CHANGES_REQUESTED") && r.commit_id !== head);
const dismissReview = (ghFn, endpoint, id, message) => ghFn(["api", "-X", "PUT", `${endpoint}/${id}/dismissals`, "-f", `message=${message}`, "-f", "event=DISMISS"]);

export function withdrawStale({ repo, number, head, ghFn, me, isLimit = () => false }) {
  const endpoint = `repos/${repo}/pulls/${number}/reviews`;
  const pages = JSON.parse(ghFn(["api", endpoint + "?per_page=100", "--paginate", "--slurp"]));
  let n = 0, error = null;
  for (const r of staleOwn(pages.flat(), me, head)) {
    try { dismissReview(ghFn, endpoint, r.id, `New commits since this review of ${String(r.commit_id).slice(0, 7)}, so it no longer matches the code.`); n++; }
    catch (e) { if (isLimit(e)) throw e; error ??= e; }
  }
  return { withdrawn: n, error };
}

export function publishReview({ cfg, repo, number, head, file, ghFn, verdict, run = "" }) {
  if (cfg.post !== true) return { posted: false, why: "post is off (dry run): the review is saved to a file only" };
  if (!/^[a-f0-9]{40}$/.test(head)) throw new Error("Missing reviewed commit");
  const outdated = () => {
    const current = JSON.parse(ghFn(["pr", "view", String(number), "-R", repo, "--json", "headRefOid,state,isDraft"]));
    if (current.state === "MERGED" || current.state === "CLOSED") return { posted: false, closed: true, why: current.state === "MERGED" ? "the PR was merged" : "the PR was closed" };
    if (current.state !== "OPEN" || current.isDraft !== false || current.headRefOid !== head) return { posted: false, why: "PR moved, closed or became a draft" };
    return null;
  };
  const early = outdated();
  if (early) return early;
  const endpoint = `repos/${repo}/pulls/${number}/reviews`;
  const me = ghFn(["api", "user", "--jq", ".login"]).trim();
  if (!me) throw new Error("Cannot verify the posting identity");
  const pages = JSON.parse(ghFn(["api", endpoint+"?per_page=100", "--paginate", "--slurp"]));
  const replace = () => {
    let n = 0;
    for (const r of staleOwn(pages.flat(), me, head)) {
      try { dismissReview(ghFn, endpoint, r.id, `Replaced by the review of ${String(head).slice(0, 7)}.`); n++; }
      catch {}
    }
    return n ? `; withdrew ${n} earlier review${n === 1 ? "" : "s"}` : "";
  };
  const prior = pages.flat().find(r => r.user?.login === me && r.commit_id === head && ["COMMENTED", "APPROVED", "CHANGES_REQUESTED"].includes(r.state) && r.body?.includes(MARK) && (!run || r.body.includes(runMark(run))));
  if (prior) return { posted: true, approved: prior.state === "APPROVED", requested: prior.state === "CHANGES_REQUESTED", why: `already posted for this commit${replace()}` };
  const send = (event) => JSON.parse(ghFn(["api", endpoint, "-f", `event=${event}`, "-f", `commit_id=${head}`, "-F", `body=@${file}`]));
  const want = cfg.approve === true && verdict === "LOOKS_GOOD";
  let mustFix = false, onlyWaits = false;
  try {
    const text = readFileSync(file, "utf8"), left = earlierTasks(text);
    mustFix = /^F\d+\s/m.test(text);
    onlyWaits = left.length > 0 && left.every((t) => waitsOf(t).length);
  } catch {}
  const ask = cfg.requestChanges === true && (verdict === "BLOCKERS" || (verdict === "CONCERNS" && (mustFix || (cfg.requestChangesOn === "concerns" && !onlyWaits))));
  const tryEvent = (event, state) => {
    let r = null;
    try { r = send(event); }
    catch (e) { if (!/own pull request|Unprocessable Entity|HTTP 422/i.test(`${e?.message ?? e} ${e?.stderr ?? ""}`)) throw e; }
    if (r && (!r.id || r.commit_id !== head || r.state !== state)) throw new Error("Review delivery is unconfirmed");
    return r;
  };
  const late = outdated();
  if (late) return late;
  if (want && tryEvent("APPROVE", "APPROVED")) return { posted: true, approved: true, why: `posted as an approval${replace()}` };
  if (ask && tryEvent("REQUEST_CHANGES", "CHANGES_REQUESTED")) return { posted: true, requested: true, why: `posted as a change request${replace()}` };
  const posted = send("COMMENT");
  if (!posted.id || posted.commit_id !== head || posted.state !== "COMMENTED") throw new Error("Review delivery is unconfirmed");
  const pulled = replace();
  if (want) return { posted: true, why: `posted as a comment: GitHub does not let you approve your own pull request${pulled}` };
  if (ask) return { posted: true, why: `posted as a comment: GitHub does not let you request changes on your own pull request${pulled}` };
  return { posted: true, why: `posted as a comment${pulled}` };
}

const middle = (list) => { const a = list.filter((n) => Number.isFinite(n) && n > 0).sort((x, y) => x - y); return a.length ? a[Math.floor(a.length / 2)] : null; };
export function queueTimes({ rows, running, history, slots, nowMs = Date.now() }) {
  const recent = history.slice(0, 60), all = middle(recent.map((h) => h.minutes)) ?? 5;
  const usual = (lane) => { const own = recent.filter((h) => h.lane === lane).map((h) => h.minutes); return own.length >= 3 ? middle(own) ?? all : all; };
  const free = running.map((r) => Math.max(nowMs + 60_000, Date.parse(r.startedAt) + usual(r.lane) * 60_000)).sort((a, b) => a - b);
  while (free.length < slots) free.unshift(nowMs);
  while (free.length > Math.max(1, slots)) free.shift();
  return rows.map((_, i) => {
    const at = free.shift();
    free.push(at + all * 60_000); free.sort((a, b) => a - b);
    return { place: i + 1, startsAt: new Date(at).toISOString() };
  });
}
