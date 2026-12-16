import { manualApproval, manualChangeRequests } from "./prstate.mjs";

export const QUALITY_DAYS = 30;
const VERDICTS = new Set(["LOOKS_GOOD", "CONCERNS", "BLOCKERS"]);
const headOf = (h) => (typeof h.head === "string" && /^[0-9a-f]{7,40}$/i.test(h.head) ? h.head : /-([0-9a-f]{7})(?:-\d+)?[\\/][^\\/]*$/.exec(h.file ?? "")?.[1] ?? null);
const sameSha = (a, b) => a.toLowerCase().startsWith(b.toLowerCase()) || b.toLowerCase().startsWith(a.toLowerCase());

export function outcomeOf(h, s, history) {
  const key = `${h.repo}#${h.number}`, at = Date.parse(h.at), good = h.verdict === "LOOKS_GOOD";
  const asked = manualChangeRequests(s, history, key).filter((t) => Date.parse(t) > at);
  const appr = manualApproval(s, history, key), youApproved = appr && Date.parse(appr) > at ? appr : null;
  if (good && asked.length) return { outcome: "missed", when: asked[0], youApproved };
  if (!s || s.state === "OPEN") return { outcome: "open" };
  if (s.state !== "MERGED") return { outcome: "closed" };
  if (!good && asked.length) return { outcome: "agreed", when: asked[0], youApproved };
  const rh = headOf(h), ph = typeof s.head === "string" && s.head ? s.head : null;
  if (!rh || !ph) return { outcome: "unknown" };
  const changed = !sameSha(ph, rh);
  if (good) return changed ? { outcome: "changed", when: s.mergedAt, youApproved } : { outcome: "agreed", when: s.mergedAt, youApproved };
  return changed ? { outcome: "agreed", when: s.mergedAt, youApproved } : { outcome: "strict", when: s.mergedAt, youApproved };
}

const blank = (key) => ({ key, decided: 0, agreed: 0, missed: 0, changed: 0, strict: 0, rate: null });
const add = (b, o) => { if (!["agreed", "missed", "changed", "strict"].includes(o)) return; b.decided++; b[o]++; b.rate = Math.round((b.agreed / b.decided) * 100); };

export function reviewQuality({ history, prStates, now = Date.now() }) {
  const all = history ?? [], since = now - QUALITY_DAYS * 864e5, last = new Map();
  for (const h of all) {
    if (h.posted !== true || !VERDICTS.has(h.verdict) || !(Date.parse(h.at) > since) || !h.repo || !Number.isSafeInteger(h.number)) continue;
    const key = `${h.repo}#${h.number}`, cur = last.get(key);
    if (!cur || Date.parse(h.at) > Date.parse(cur.at)) last.set(key, h);
  }
  const total = { ...blank("all"), open: 0, closed: 0, unknown: 0 }, byModel = new Map(), byLane = new Map(), worth = [];
  for (const [key, h] of last) {
    const r = outcomeOf(h, prStates?.[key] ?? null, all);
    if (r.outcome === "open" || r.outcome === "closed" || r.outcome === "unknown") { total[r.outcome]++; continue; }
    add(total, r.outcome);
    const m = h.model ?? "unknown", l = h.lane ?? "unknown";
    if (!byModel.has(m)) byModel.set(m, blank(m));
    if (!byLane.has(l)) byLane.set(l, blank(l));
    add(byModel.get(m), r.outcome); add(byLane.get(l), r.outcome);
    if (r.outcome !== "agreed") worth.push({ key, repo: h.repo, n: h.number, title: h.title ?? null, verdict: h.verdict, outcome: r.outcome, youApproved: r.youApproved ?? null, model: h.model ?? null, lane: h.lane ?? null, reviewedAt: h.at, t: r.when ?? h.at });
  }
  const sorted = (m) => [...m.values()].sort((a, b) => b.decided - a.decided || String(a.key).localeCompare(String(b.key)));
  const hard = total.agreed + total.missed + total.strict;
  const { key: _k, ...counts } = total;
  return { days: QUALITY_DAYS, ...counts, rateWithoutChanged: hard ? Math.round((total.agreed / hard) * 100) : null, byModel: sorted(byModel), byLane: sorted(byLane), worth: worth.sort((a, b) => Date.parse(b.t) - Date.parse(a.t)).slice(0, 20), worthTotal: worth.length };
}
