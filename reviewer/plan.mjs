// The reviewer's decisions, as small pure functions so the selftest can check each one without GitHub or a model:
// who gets reviewed, full or delta, whether Codex looks too, whether a PR map is made, the retry back-off, and posting.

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
    if (left > 0) return { ok: false, why: `cooling down after a push: starts in ${Math.ceil(left / 60_000)} min if no new push comes` };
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

export const STRONG = ["claude", "codex"];

export function pickFallback({ cfg, lane, options = [], nowMs = Date.now(), exclude = [], forSecond = false, primary = null, primaryModel = null }) {
  const fb = cfg.fallback ?? {}, reasons = [];
  for (const { id, provider, status, pausedUntil } of options) {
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

export const heldAction = (held, head) => (!held ? null : held.head === head ? (held.reason === "no second look" ? "second" : null) : "carry");

export const EARLIER_RULE = (file, head) => [
  `An earlier review of commit ${String(head).slice(0, 7)} was finished but not posted, because the PR moved. Its points are in ${file}.`,
  "Do your own review of the current diff first. Then check each earlier point against the current code and keep it only when you confirm it still holds; drop what newer commits fixed.",
  "The earlier review is not evidence on its own, and its verdict never decides yours. Do not mention the earlier review or that it exists.",
].join(" ");
export const previousFor = ({ cfg, st, head, earlier, secondOnly }) => cfg.post === true && !earlier && !secondOnly && st?.lastReview?.posted === true && st.lastReview.file && st.lastHead && st.lastHead !== head ? st.lastHead : null;
export const PREVIOUS_RULE = (file, head, second = false) => [
  `Your earlier review of commit ${String(head).slice(0, 7)} is in ${file}.`,
  "Do your own review of the current diff first. Then check each earlier point against the current code.",
  second ? "Keep only the points that still hold, in your own words." : `After the VERDICT line, start your review body with one line: \`Replaces the review of ${String(head).slice(0, 7)}: N fixed, M still open.\` and keep only the points that still hold, in your own words.`,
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
  return { use: true, why: `${m.model} through opencode, free` };
}

// The model for a lane without the router: the config's table. With the router the caller asks core/route.mjs instead.
export const modelFor = (cfg, lane) => cfg.models[lane] ?? cfg.models.light;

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
export function splitVerdict(text) {
  const lead = /^\s*([*_`]*Replaces the review of\b[^\n]*)\n+(?=\s*VERDICT:)/i.exec(String(text ?? ""));
  const rest = lead ? String(text).slice(lead[0].length) : String(text ?? "");
  const m = /^\s*VERDICT:\s*(LOOKS_GOOD|CONCERNS|BLOCKERS)\s*\n?/i.exec(rest);
  const body = m ? rest.slice(m[0].length).trim() : String(text ?? "").trim();
  return { verdict: m ? m[1].toUpperCase() : "UNKNOWN", body: m && lead ? `${lead[1].trim()}\n\n${body}` : body };
}

export const secondBlocks = (t) => /^\s*(\*\*|#+\s*)?Fix before merge\b/im.test(String(t ?? ""));
export const onlyNotBlocking = (verdict, body) => verdict === "CONCERNS" && !secondBlocks(body) && !/^\s*(\*\*|#+\s*)?Not checked\b/im.test(String(body ?? "")) && /^\s*(\*\*|#+\s*)?Worth a look\b/im.test(String(body ?? ""));

export const MARK = "<!-- pitwall-reviewer -->";
const MAX_POST = 60_000; // GitHub rejects a comment over 65 536 characters

// The text of the file the review is saved as (and, when post is on, the comment).
export const runMark = (run) => `<!-- pitwall-run: ${String(run).replace(/[^\w.-]/g, "").slice(0, 120)} -->`;
export const REPLACES_LINE = /^\s*[*_`]*Replaces the review of\b/i;
export function composeReview({ head, mode, lane, model, body, second, secondBy = "Codex", run = "", replaces = "" }) {
  const title = `Automated review of ${String(head).slice(0, 7)} (${mode === "delta" ? "changes since the last review" : "whole PR"}, ${lane} lane, ${model})`;
  const text0 = String(body ?? "").trim();
  const parts = [`**${title}**`, "", replaces && !REPLACES_LINE.test(text0) ? `Replaces the review of ${String(replaces).slice(0, 7)}.\n\n${text0}` : text0];
  if (second && !/^\s*Nothing further\.?\s*$/i.test(second)) parts.push("", `### Second look (${secondBy})`, "", second.trim());
  parts.push("", ...(run ? [runMark(run)] : []), MARK);
  let text = parts.join("\n");
  if (text.length > MAX_POST) text = `${text.slice(0, MAX_POST - 80)}\n\n(cut at ${MAX_POST} characters)\n\n${MARK}`;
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
  const current = JSON.parse(ghFn(["pr", "view", String(number), "-R", repo, "--json", "headRefOid,state,isDraft"]));
  if (current.state === "MERGED" || current.state === "CLOSED") return { posted: false, closed: true, why: current.state === "MERGED" ? "the PR was merged" : "the PR was closed" };
  if (current.state !== "OPEN" || current.isDraft !== false || current.headRefOid !== head)
    return { posted: false, why: "PR moved, closed or became a draft" };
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
  const ask = cfg.requestChanges === true && (verdict === "BLOCKERS" || (verdict === "CONCERNS" && cfg.requestChangesOn === "concerns"));
  const tryEvent = (event, state) => {
    let r = null;
    try { r = send(event); }
    catch (e) { if (!/own pull request|Unprocessable Entity|HTTP 422/i.test(`${e?.message ?? e} ${e?.stderr ?? ""}`)) throw e; }
    if (r && (!r.id || r.commit_id !== head || r.state !== state)) throw new Error("Review delivery is unconfirmed");
    return r;
  };
  if (want && tryEvent("APPROVE", "APPROVED")) return { posted: true, approved: true, why: `posted as an approval${replace()}` };
  if (ask && tryEvent("REQUEST_CHANGES", "CHANGES_REQUESTED")) return { posted: true, requested: true, why: `posted as a change request${replace()}` };
  const posted = send("COMMENT");
  if (!posted.id || posted.commit_id !== head || posted.state !== "COMMENTED") throw new Error("Review delivery is unconfirmed");
  const pulled = replace();
  if (want) return { posted: true, why: `posted as a comment: GitHub does not let you approve your own pull request${pulled}` };
  if (ask) return { posted: true, why: `posted as a comment: GitHub does not let you request changes on your own pull request${pulled}` };
  return { posted: true, why: `posted as a comment${pulled}` };
}
