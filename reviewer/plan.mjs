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
  if (st?.lastHead === pr.headRefOid) return { ok: false, why: "this head was already reviewed" };
  if (st?.skipHead === pr.headRefOid) return { ok: false, why: "skipped from the panel until the next push" };
  const r = st?.retry;
  if (r?.head === pr.headRefOid && !picked) {
    if (r.n >= MAX_RETRIES) return { ok: false, why: `${r.n} runs failed on this head; waits for a new push` };
    if (Date.parse(r.until) > nowMs) return { ok: false, why: `retry back-off until ${r.until}` };
  }
  return { ok: true, why: st?.lastHead ? "new push since the last review" : "not reviewed yet" };
}

// A re-review looks only at the change since the head it last reviewed. Without a known last head (or when GitHub
// cannot compare, for example after a force push) it falls back to the whole PR.
export function reviewMode(st, head, deltaOk = true) {
  if (st?.lastHead && st.lastHead !== head && deltaOk) return { mode: "delta", since: st.lastHead };
  return { mode: "full", since: null };
}

// Codex as a second look. The one weekly cap is the only limit for light and screens; words never get it;
// the critical lane gets it past the cap. weekUsedPct is the whole Codex week in percent, or null when it cannot be read.
export function codexDecision({ lane, cfg, weekUsedPct }) {
  const c = cfg.codex ?? {};
  if (!c.enabled) return { use: false, why: "Codex is off" };
  if ((c.alwaysLanes ?? ["critical"]).includes(lane)) return { use: true, why: `${lane} lane always gets the second look` };
  if (!(c.lanes ?? ["light", "screens"]).includes(lane)) return { use: false, why: `the ${lane} lane gets no second look` };
  if (weekUsedPct == null) return { use: false, why: "the Codex week could not be read, so no second look outside the critical lane" };
  if (weekUsedPct >= c.weekCap) return { use: false, why: `Codex week at ${Math.round(weekUsedPct)}%, over the ${c.weekCap}% cap` };
  return { use: true, why: `Codex week at ${Math.round(weekUsedPct)}%, under the ${c.weekCap}% cap` };
}

// The PR map from a cheap model: off by default, needs a key and a model, and stops at the weekly dollar cap.
export function mapDecision({ cfg, spentUsd, hasKey }) {
  const m = cfg.prmap ?? {};
  if (!m.enabled) return { use: false, why: "PR map is off" };
  if (!m.model) return { use: false, why: "prmap.model is not set" };
  if (!hasKey) return { use: false, why: `no key in $${m.keyEnv}` };
  if (spentUsd >= m.weekCapUsd) return { use: false, why: `spent $${spentUsd.toFixed(2)} this week, at the $${m.weekCapUsd} cap` };
  return { use: true, why: `$${spentUsd.toFixed(2)} of $${m.weekCapUsd} spent this week` };
}

// The model for a lane without the router: the config's table. With the router the caller asks core/route.mjs instead.
export const modelFor = (cfg, lane) => cfg.models[lane] ?? cfg.models.light;

// Reads the final answer from a stream-json log. The review is the text of the last "result" event.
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
  const m = /^\s*VERDICT:\s*(LOOKS_GOOD|CONCERNS|BLOCKERS)\s*\n?/i.exec(String(text ?? ""));
  return { verdict: m ? m[1].toUpperCase() : "UNKNOWN", body: m ? String(text).slice(m[0].length).trim() : String(text ?? "").trim() };
}

export const MARK = "<!-- pitwall-reviewer -->";
const MAX_POST = 60_000; // GitHub rejects a comment over 65 536 characters

// The text of the file the review is saved as (and, when post is on, the comment).
export function composeReview({ head, mode, lane, model, body, second }) {
  const title = `Automated review of ${String(head).slice(0, 7)} (${mode === "delta" ? "changes since the last review" : "whole PR"}, ${lane} lane, ${model})`;
  const parts = [`**${title}**`, "", body.trim()];
  if (second) parts.push("", "## Second look", "", second.trim());
  parts.push("", MARK);
  let text = parts.join("\n");
  if (text.length > MAX_POST) text = `${text.slice(0, MAX_POST - 80)}\n\n(cut at ${MAX_POST} characters)\n\n${MARK}`;
  return text;
}

// Dry run by default: the review is saved to a file and nothing is posted unless cfg.post is true.
// Even then it is a plain comment, never an approval or a change request. ghFn runs a gh command (injected, so tests need no network).
export function publishReview({ cfg, repo, number, file, ghFn, verdict }) {
  if (cfg.post !== true) return { posted: false, why: "post is off (dry run): the review is saved to a file only" };
  const base = ["pr", "review", String(number), "-R", repo];
  if (cfg.approve === true && verdict === "LOOKS_GOOD") {
    try { ghFn([...base, "--approve", "--body-file", file]); return { posted: true, approved: true, why: "posted as an approval" }; }
    catch (e) { if (!/own pull request/i.test(String(e?.message ?? e))) throw e; }
    ghFn([...base, "--comment", "--body-file", file]);
    return { posted: true, why: "posted as a comment: GitHub does not let you approve your own pull request" };
  }
  ghFn([...base, "--comment", "--body-file", file]);
  return { posted: true, why: "posted as a comment" };
}
