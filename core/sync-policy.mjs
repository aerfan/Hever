// Pure policy. Controllers supply repository names, model clients and write permissions.
export function scopeOf(issue, policy) {
  const title = String(issue.title ?? "");
  const tags = new Set((issue.labels ?? []).map(label => label.toLowerCase()));
  const matches = keys => keys.some(k => tags.has(k.toLowerCase()));
  if (/^\[bot\]/i.test(title)) return "ignore";
  const assigned = issue.assignedToMe === true;
  if (policy.exclude.test(title) || matches(policy.excludedLabels ?? []))
    return assigned ? "assigned" : "monitor";
  if (matches(policy.financeLabels) || policy.finance.test(title)) return "finance";
  if (policy.frontendPath.test(issue.body ?? "") ||
      (policy.product.test(title) && (matches(policy.frontendLabels) || policy.frontend.test(title)))) return "frontend";
  return assigned ? "assigned" : "monitor";
}

export function planSync(rows, limit, strength) {
  const groups = ["finance","frontend","assigned"].map(scope => rows.filter(i => i.scope === scope)
    .sort((a,b) => (a.since || "~").localeCompare(b.since || "~") || strength(b)-strength(a) || a.id.localeCompare(b.id)));
  const queue = [];
  while (groups.some(g => g.length)) for (const g of groups) if (g.length) queue.push(g.shift());
  const n = Number.isSafeInteger(limit) && limit >= 0 ? limit : 0;
  return {judge:queue.slice(0,n),later:queue.slice(n)};
}

// Reject an entire malformed batch before any side effect. Never guess the repository.
export function checkedBatch(output, group) {
  const ids = new Set(group.map(x=>x.id));
  if (!Array.isArray(output?.items) || output.items.length !== ids.size) return null;
  for (const r of output.items) {
    if (!Number.isSafeInteger(r?.issue) || typeof r.repo !== "string" || !ids.delete(r.repo+":"+r.issue) ||
        !["answered","docchanged","done","valid","failed"].includes(r.verdict)) return null;
  }
  return output;
}

const words = s => new Set(String(s).toLowerCase().match(/[a-z0-9]{3,}/g) ?? []);
export function possibleDuplicate(candidate, issues) {
  const a = words(candidate.title);
  if (a.size < 4) return true;
  return issues.some(issue => {
    if (candidate.marker && issue.body?.includes(candidate.marker)) return true;
    const b = words(issue.title);
    const common = [...a].filter(x=>b.has(x)).length;
    return common >= 3 && common >= 0.6*Math.min(a.size,b.size);
  });
}

export function verifiedGap(gap, proof, read, allowed) {
  if (!gap || !proof || typeof proof.writer !== "string" || typeof proof.checker !== "string" ||
      !proof.writer.trim() || !proof.checker.trim() ||
      proof.writer.trim().toLowerCase() === proof.checker.trim().toLowerCase() ||
      proof.confirmed !== true || proof.duplicate !== false ||
      proof.scope !== gap.scope || !Array.isArray(proof.missing) || proof.missing.length) return false;
  for (const key of ["title","expected","actual","acceptance"]) {
    const text = gap[key];
    if (typeof text !== "string" || text.length > (key==="title" ? 140 : 800) || text.trim().length < 12 ||
        /[\x00-\x1f<>@]|https?:|!\[|\]\(|\b(?:fixes|closes|resolves)\s+#/i.test(text)) return false;
  }
  for (const kind of ["docs","code"]) {
    const ref = gap[kind];
    if (typeof ref?.path !== "string" || !/^[\w./()[\] -]+$/.test(ref.path) ||
        ref.path.split("/").some(x=>!x || x===".." || x===".") || !allowed(kind,ref.path,gap.scope) ||
        !Number.isSafeInteger(ref.line) || ref.line < 1 || typeof ref.quote !== "string" ||
        ref.quote.trim().length < 12 || ref.quote.length > 500 ||
        read(kind,ref.path)?.split(/\r?\n/)[ref.line-1]?.trim() !== ref.quote.trim()) return false;
  }
  return true;
}

export async function routeBatch(routes, check) {
  for (const route of routes) {
    let result;
    try { result = await route(); } catch { continue; }
    if (result && check(result)) return result;
  }
  return null;
}
