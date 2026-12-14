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
    const query = `query($o:String!,$n:String!){repository(owner:$o,name:$n){${nums.map((n) => `p${n}:pullRequest(number:${n}){state mergedAt closedAt}`).join(" ")}}}`;
    try {
      const out = JSON.parse(ghFn(["api", "graphql", "-f", `query=${query}`, "-f", `o=${owner}`, "-f", `n=${name}`]));
      const r = out?.data?.repository ?? {};
      for (const n of nums) { const p = r["p" + n]; if (p?.state) prs[`${repo}#${n}`] = { state: p.state, mergedAt: p.mergedAt ?? null, closedAt: p.closedAt ?? null }; }
    } catch (e) { failed = String(e.message ?? e).split("\n")[0].slice(0, 200); }
  }
  writeJsonAtomic(file, { at: new Date(now).toISOString(), prs, ...(failed ? { error: failed } : {}) });
  return { states: prs, fetched: true, error: failed };
}
