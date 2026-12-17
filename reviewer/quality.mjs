import { manualApproval, manualChangeRequests } from "./prstate.mjs";

export const QUALITY_DAYS = 30;
const VERDICTS = new Set(["LOOKS_GOOD", "CONCERNS", "BLOCKERS"]);
const headOf = (h) => (typeof h.head === "string" && /^[0-9a-f]{7,40}$/i.test(h.head) ? h.head : /-([0-9a-f]{7})(?:-\d+)?[\\/][^\\/]*$/.exec(h.file ?? "")?.[1] ?? null);
const sameSha = (a, b) => a.toLowerCase().startsWith(b.toLowerCase()) || b.toLowerCase().startsWith(a.toLowerCase());

export function outcomeOf(h, s, history) {
  const key = `${h.repo}#${h.number}`, at = Date.parse(h.at), good = h.verdict === "LOOKS_GOOD";
  const asked = manualChangeRequests(s, history, key).filter((t) => Date.parse(t) > at);
  const appr = manualApproval(s, history, key), youApproved = appr && Date.parse(appr) > at ? appr : null;
  if (good && asked.length) return { outcome: "missed", when: asked[0], youApproved, settled: s?.state === "MERGED" || s?.state === "CLOSED" };
  if (!s || s.state === "OPEN") return { outcome: "open" };
  if (s.state !== "MERGED") return { outcome: "closed" };
  if (!good && asked.length) return { outcome: "agreed", when: asked[0], youApproved };
  const rh = headOf(h), ph = typeof s.head === "string" && s.head ? s.head : null;
  if (!rh || !ph) return { outcome: "unknown" };
  const changed = !sameSha(ph, rh);
  if (good) return changed ? { outcome: "changed", when: s.mergedAt, youApproved } : { outcome: "agreed", when: s.mergedAt, youApproved };
  return changed ? { outcome: "agreed", when: s.mergedAt, youApproved } : { outcome: "strict", when: s.mergedAt, youApproved };
}

const blank = (key) => ({ key, decided: 0, agreed: 0, missed: 0, changed: 0, strict: 0, rate: null, caught: 0, missedSettled: 0, catchRate: null, falseAlarms: null });
const pc = (a, b) => (b ? Math.round((a / b) * 100) : null);
const add = (b, r, good) => {
  const o = r.outcome;
  if (!["agreed", "missed", "changed", "strict"].includes(o)) return;
  b.decided++; b[o]++; b.rate = Math.round((b.agreed / b.decided) * 100);
  if (o === "agreed" && !good) b.caught++;
  if (o === "missed" && r.settled !== false) b.missedSettled++;
  b.catchRate = pc(b.caught, b.caught + b.missedSettled); b.falseAlarms = pc(b.strict, b.caught + b.strict);
};

export const SCORE_DEFAULTS = { minDecided: 10, minPairs: 5, agreeLight: 75, agreeCritical: 90, falseAlarmMax: 25, missLight: 0.5, missCritical: 0.2 };
export const CRITICAL_LANES = ["critical", "screens"];
const placeOf = (head) => {
  const t = String(head ?? "").replace(/[`*]/g, " ");
  const m = /([\w.@/-]*[\w-]\.[\w]+|[\w.@-]+\/[\w.@/-]+)(?::(\d+))?/.exec(t);
  return m ? { path: m[1], line: m[2] ? Number(m[2]) : null } : { path: null, line: null };
};
export function sameFinding(a, b) {
  if (!a.path || !b.path) return !a.path && !b.path;
  return a.path === b.path && (a.line == null || b.line == null || Math.abs(a.line - b.line) <= 5);
}
export function pairOf({ first, firstTasks = [], secondTasks = [], secondBlocks = false }) {
  const pf = firstTasks.filter((x) => x.kind === "F").map((x) => placeOf(x.head)), sf = secondTasks.filter((x) => x.kind === "F").map((x) => placeOf(x.head)), used = new Set();
  let matched = 0;
  for (const f of pf) { const i = sf.findIndex((g, j) => !used.has(j) && sameFinding(f, g)); if (i >= 0) { used.add(i); matched++; } }
  return { first, firstBlocks: first !== "LOOKS_GOOD", secondBlocks: Boolean(secondBlocks), firstF: pf.length, secondF: sf.length, matched, secondOnlyF: sf.length - matched };
}
const pairSum = (ps) => ({
  pairs: ps.length, agree: pc(ps.filter((p) => p.firstBlocks === p.secondBlocks).length, ps.length),
  missedPerPair: ps.length ? Math.round((ps.reduce((n, p) => n + (p.secondOnlyF ?? 0), 0) / ps.length) * 10) / 10 : null,
});
export function verdictLine(b, sh, { label, settings = {} } = {}) {
  const t = { ...SCORE_DEFAULTS, ...settings }, n = b?.decided ?? 0, pairs = sh?.pairs ?? 0;
  if (n < t.minDecided || pairs < t.minPairs) return { light: "unknown", critical: "unknown", text: `Not enough data yet for ${label}: ${n} decided review${n === 1 ? "" : "s"} and ${pairs} second-look pair${pairs === 1 ? "" : "s"}; a verdict needs ${t.minDecided} and ${t.minPairs}.` };
  const ok = (g, agree, miss) => (g.pairs >= Math.max(1, Math.ceil(t.minPairs / 2)) ? (g.agree >= agree && g.missedPerPair <= miss && (b.falseAlarms == null || b.falseAlarms <= t.falseAlarmMax) ? "yes" : "no") : "unknown");
  const light = ok(sh.light, t.agreeLight, t.missLight), critical = ok(sh.critical, t.agreeCritical, t.missCritical);
  const word = { yes: "reliable", no: "not yet reliable", unknown: "not measured enough" }, why = [];
  if (light === "no" || critical === "no") {
    if (sh.agree != null) why.push(`it agrees with the second look on ${sh.agree}% of verdicts`);
    if (sh.missedPerPair) why.push(`the second look finds ${sh.missedPerPair} fix-before-merge point${sh.missedPerPair === 1 ? "" : "s"} per PR it missed`);
    if (b.falseAlarms > t.falseAlarmMax) why.push(`${b.falseAlarms}% of its change requests were merged as is`);
  }
  return { light, critical, text: `${label} is ${word[light]} for light reviews and ${word[critical]} for critical ones${why.length ? `: ${why.join(", ")}` : ""}.` };
}

export function reviewQuality({ history, prStates, now = Date.now(), waiting = 0 }) {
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
    const good = h.verdict === "LOOKS_GOOD";
    add(total, r, good);
    const m = h.model ?? "unknown", l = h.lane ?? "unknown";
    if (!byModel.has(m)) byModel.set(m, blank(m));
    if (!byLane.has(l)) byLane.set(l, blank(l));
    add(byModel.get(m), r, good); add(byLane.get(l), r, good);
    if (r.outcome !== "agreed") worth.push({ key, repo: h.repo, n: h.number, title: h.title ?? null, verdict: h.verdict, outcome: r.outcome, youApproved: r.youApproved ?? null, model: h.model ?? null, lane: h.lane ?? null, reviewedAt: h.at, t: r.when ?? h.at });
  }
  const sorted = (m) => [...m.values()].sort((a, b) => b.decided - a.decided || String(a.key).localeCompare(String(b.key)));
  const hard = total.agreed + total.missed + total.strict;
  const { key: _k, ...counts } = total;
  const recorded = all.filter((h) => h.posted === true && "pair" in h && VERDICTS.has(h.verdict) && Date.parse(h.at) > since);
  const paired = recorded.filter((h) => h.pair && typeof h.pair === "object");
  const group = (ps) => ({ ...pairSum(ps.map((h) => h.pair)), light: pairSum(ps.filter((h) => !CRITICAL_LANES.includes(h.lane)).map((h) => h.pair)), critical: pairSum(ps.filter((h) => CRITICAL_LANES.includes(h.lane)).map((h) => h.pair)) });
  const models = [...new Set(paired.map((h) => h.model ?? "unknown"))];
  const second = { ...group(paired), byModel: models.map((m) => ({ key: m, ...group(paired.filter((h) => (h.model ?? "unknown") === m)) })).sort((a, b) => b.pairs - a.pairs || String(a.key).localeCompare(String(b.key))) };
  const firstGood = recorded.filter((h) => (h.pair ? h.pair.first : h.verdict) === "LOOKS_GOOD");
  const gate = recorded.length || waiting ? { passed: firstGood.filter((h) => h.pair && !h.pair.secondBlocks).length, held: firstGood.filter((h) => h.pair?.secondBlocks).length, alone: firstGood.filter((h) => !h.pair).length, waiting } : null;
  const byModelOut = sorted(byModel).map((b) => { const sh = second.byModel.find((x) => x.key === b.key); return sh ? { ...b, verdict: verdictLine(b, sh, { label: b.key }) } : b; });
  return { days: QUALITY_DAYS, ...counts, rateWithoutChanged: hard ? Math.round((total.agreed / hard) * 100) : null, byModel: byModelOut, byLane: sorted(byLane), second, gate, worth: worth.sort((a, b) => Date.parse(b.t) - Date.parse(a.t)).slice(0, 20), worthTotal: worth.length };
}
