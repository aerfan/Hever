// Keep an unavailable route from blocking unrelated follow-up work.
// Never reassign a required checker or let an unchecked change leave its slot.
export async function firstAvailable(jobs, route) {
  let first;
  const routes = new Map();
  for (const job of jobs) {
    const key = JSON.stringify([job.kind, job.size, job.checkBy, job.checkOf]);
    if (!routes.has(key)) routes.set(key, await route(job));
    const result = routes.get(key);
    const choice = { job, route: result };
    first ??= choice;
    if (result?.hold === false || job.kind === 'check') return choice;
  }
  return first;
}

// Local configuration pairs a known CI diagnostic with the PR repairing the base.
// A match only permits a normal base update, never approval, merge or rewriting history.
export function dependencyAction(pr, rule, upstream, attemptedHead) {
  const sha = x => typeof x === 'string' && /^[a-f0-9]{40}$/.test(x);
  if (!rule || !rule.check || !Number.isSafeInteger(pr?.number) || !Number.isSafeInteger(rule.number) || rule.number <= 0 ||
      !Array.isArray(rule.signatures) || !rule.signatures.length ||
      !rule.signatures.every(x => typeof x === 'string' && x.length >= 12) ||
      !sha(pr?.headRefOid) || !pr.baseRefName || pr.state !== 'OPEN' || pr.isDraft !== false ||
      pr.isCrossRepository !== false || pr.author?.login !== rule.owner || !rule.owner ||
      pr.baseRefName !== rule.base || pr.headRefName === rule.base || !pr.headRefName ||
      pr.number === rule.number || pr.reviewDecision === 'CHANGES_REQUESTED' ||
      !Array.isArray(pr.labels) || pr.labels.some(l => /block|hold|do not merge/i.test(l.name))) return null;
  if (!Array.isArray(pr.failures) || !pr.failures.length || !pr.failures.every(f =>
    f.head === pr.headRefOid && f.name === rule.check && typeof f.text === 'string' &&
    rule.signatures.every(s => f.text.includes(s)))) return null;
  if (upstream?.number !== rule.number || upstream.baseRefName !== rule.base) return null;
  if (upstream.state === 'OPEN') return 'wait';
  if (upstream.state !== 'MERGED' || !sha(upstream.mergeCommit?.oid)) return null;
  if (attemptedHead === pr.headRefOid || pr.mergeable !== 'MERGEABLE' ||
      !['UNSTABLE','BLOCKED','BEHIND'].includes(pr.mergeStateStatus) ||
      pr.pending !== false || pr.hasApproval !== false || pr.unresolved !== false ||
      pr.containsFix !== false || pr.held !== false) return 'inspect';
  return 'update';
}

// Reuse advice only for an unchanged revision and review context. An abandoned
// process must not permanently own the slot or trigger unbounded provider calls.
export function followUpState({ task, result, head, key, hasDraft, alive, now = Date.now() }) {
  if (!task || task.head !== head || task.key !== key) return 'new';
  const age = now - Date.parse(task.at);
  if (result?.head === head && result.key === key && result.status === 'drafted' && hasDraft) return 'ready';
  if (!result && alive && age >= 0 && age < 15 * 60000) return 'running';
  if (!Number.isFinite(age) || age < 15 * 60000 || task.attempt >= 2) return 'held';
  return 'retry';
}
