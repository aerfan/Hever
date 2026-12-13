import { prReadiness } from "../core/pr-readiness.mjs";

const localText = (p) => typeof p?.held === "string" && p.held ? p.held : typeof p?.wait === "string" && p.wait ? p.wait : null;

// Work on a local checkout is informational only. Never feed it to prReadiness.
function progressFor(local, p) {
  const x = local?.progress;
  if (!x || !p.head || x.head !== p.head ||
      !["analysis", "repair", "tested", "finding", "waiting", "failed"].includes(x.stage)) return null;
  const text = v => typeof v === "string" ? v.trim().slice(0, 240) : "";
  return { stage:x.stage, provider:text(x.provider), model:text(x.model), detail:text(x.detail),
    at:Number.isFinite(Date.parse(x.at)) ? new Date(x.at).toISOString() : null,
    passed:x.stage === "tested" && Number.isSafeInteger(x.passed) && x.passed > 0 ? x.passed : null };
}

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
    const record = snapshot ? scope.get(p.url) : p;
    const progress = progressFor(record, p);
    const localNote = record?.progress && !progress ? null : localText(record);
    const proof = snapshot
      ? prReadiness({ ...p, open: p.open ?? true, stale: ap.stale || p.stale }, { now })
      : { state:"unknown", reason:"Local record only", blockers:[], unknowns:["Open status not checked"] };
    rows.push({ ...(p.repo?{repo:p.repo,author:p.author}:{}), n:p.n, title:p.title, url:p.url, base:p.base, head:p.head, localNote, progress,
      source:snapshot ? "brain" : "local", checkedAt:p.checkedAt, ...proof });
  }
  return { available: snapshot !== null || local !== null, localOnly: !snapshot && !!local, rows };
}
