import { prReadiness } from "../core/pr-readiness.mjs";

const localText = (p) => typeof p?.held === "string" && p.held ? p.held : typeof p?.wait === "string" && p.wait ? p.wait : null;

export function projectFollowUp(ap, now = Date.now()) {
  const snapshot = Array.isArray(ap?.prs) ? ap.prs : null;
  const local = Array.isArray(ap?.builderDetail?.openPrs) ? ap.builderDetail.openPrs : null;
  const scope = new Map((local ?? []).filter(p => p?.url).map(p => [p.url, p]));
  const rows = [];
  const seen = new Set();
  for (const p of snapshot ?? local ?? []) {
    if (!Number.isSafeInteger(p?.n) || p.n < 1) continue;
    const key = p.url || String(p.n);
    if (seen.has(key)) continue;
    seen.add(key);
    const localNote = localText(snapshot ? scope.get(p.url) : p);
    const proof = snapshot
      ? prReadiness({ ...p, open: p.open ?? true, stale: ap.stale || p.stale }, { now })
      : { state:"unknown", reason:"Local record only", blockers:[], unknowns:["Open status not checked"] };
    rows.push({ n:p.n, title:p.title, url:p.url, base:p.base, head:p.head, localNote,
      source:snapshot ? "brain" : "local", checkedAt:p.checkedAt, ...proof });
  }
  return { available: snapshot !== null || local !== null, localOnly: !snapshot && !!local, rows };
}
