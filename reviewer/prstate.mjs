import { readJson, writeJsonAtomic } from "./common.mjs";

export const KEEP_DAYS = 30;
export const keepRecent = (history, now = Date.now()) => (history ?? []).filter((h) => Date.parse(h.at) > now - KEEP_DAYS * 864e5);

export function prStates({ history, file, ghFn, force = false, now = Date.now() }) {
  const old = readJson(file, null);
  const age = now - Date.parse(old?.at ?? 0);
  if (age < (force ? 60_000 : 10 * 60_000)) return { states: old?.prs ?? {}, fetched: false };
  const byRepo = new Map();
  for (const h of keepRecent(history, now)) {
    if (!/^[\w.-]+\/[\w.-]+$/.test(h.repo ?? "") || !Number.isSafeInteger(h.number) || h.number < 1) continue;
    if (!byRepo.has(h.repo)) byRepo.set(h.repo, new Set());
    byRepo.get(h.repo).add(h.number);
  }
  const prs = { ...(old?.prs ?? {}) };
  let failed = null;
  for (const [repo, set] of byRepo) {
    const [owner, name] = repo.split("/");
    const nums = [...set].slice(0, 200);
    const query = (full) => `query($o:String!,$n:String!){viewer{login} repository(owner:$o,name:$n){${nums.map((n) => `p${n}:pullRequest(number:${n}){state mergedAt closedAt${full ? " headRefOid" : ""} reviews(last:20,states:${full ? "[APPROVED,CHANGES_REQUESTED]" : "APPROVED"}){nodes{${full ? "state " : ""}author{login} submittedAt}}}`).join(" ")}}}`;
    const ask = (full) => { const out = JSON.parse(ghFn(["api", "graphql", "-f", `query=${query(full)}`, "-f", `o=${owner}`, "-f", `n=${name}`])); if (!out?.data?.repository) throw new Error(out?.errors?.[0]?.message ?? "no data"); return out; };
    try {
      let out, full = true;
      try { out = ask(true); } catch { full = false; out = ask(false); }
      const r = out?.data?.repository ?? {}, me = out?.data?.viewer?.login ?? null;
      const mine = (p, st) => (p.reviews?.nodes ?? []).filter((x) => me && x.author?.login === me && x.submittedAt && (!full || x.state === st)).map((x) => x.submittedAt);
      for (const n of nums) { const p = r["p" + n]; if (p?.state) prs[`${repo}#${n}`] = { state: p.state, mergedAt: p.mergedAt ?? null, closedAt: p.closedAt ?? null, myApprovals: mine(p, "APPROVED"), ...(full ? { head: p.headRefOid ?? null, myChangeRequests: mine(p, "CHANGES_REQUESTED") } : prs[`${repo}#${n}`]?.head ? { head: prs[`${repo}#${n}`].head, myChangeRequests: prs[`${repo}#${n}`].myChangeRequests ?? [] } : {}) }; }
    } catch (e) { failed = String(e.message ?? e).split("\n")[0].slice(0, 200); }
  }
  writeJsonAtomic(file, { at: new Date(now).toISOString(), prs, ...(failed ? { error: failed } : {}) });
  return { states: prs, fetched: true, error: failed };
}

export function manualApproval(prState, history, key) {
  const ours = (history ?? []).filter((h) => `${h.repo}#${h.number}` === key && h.approved).map((h) => Date.parse(h.at));
  const mine = (prState?.myApprovals ?? []).map((t) => Date.parse(t)).filter((t) => Number.isFinite(t) && !ours.some((o) => Math.abs(o - t) < 5 * 60_000));
  return mine.length ? new Date(Math.max(...mine)).toISOString() : null;
}

export function manualChangeRequests(prState, history, key) {
  const ours = (history ?? []).filter((h) => `${h.repo}#${h.number}` === key && h.requested).map((h) => Date.parse(h.at));
  return (prState?.myChangeRequests ?? []).map((t) => Date.parse(t)).filter((t) => Number.isFinite(t) && !ours.some((o) => Math.abs(o - t) < 5 * 60_000)).sort((a, b) => a - b).map((t) => new Date(t).toISOString());
}
