// Informational only. A brain supplies one snapshot; never use this label as
// authorization to write. A missing fact is not a pass, even on green CI.
const text = (s) => typeof s === "string" && !!s.trim();
const names = (xs) => Array.isArray(xs) && Array.from(xs).every(text);
const count = (n) => Number.isSafeInteger(n) && n >= 0;

// checkedAt is the observation (not page render) time in ISO or epoch ms.
// checkedHead binds all observations to head. protectionsSatisfied must be
// independently established for this base and head by the host. requiredChecks
// is the COMPLETE list including missing checks; [] means explicitly none.
// approvedAtHead contains distinct eligible humans on this commit, not old votes.
export function prReadiness(input, { now = Date.now(), maxAgeMs = 180000 } = {}) {
  const p = input ?? {};
  const blockers = [], unknowns = [];
  const at = text(p.checkedAt) && /^\d{4}-\d\d-\d\dT.+(?:Z|[+-]\d\d:\d\d)$/.test(p.checkedAt)
    ? Date.parse(p.checkedAt) : p.checkedAt;
  if (!Number.isFinite(at) || !Number.isFinite(now) || at > now) unknowns.push("Last check not verified");
  else if (!Number.isFinite(maxAgeMs) || maxAgeMs < 0 || now - at > maxAgeMs || (p.stale !== undefined && p.stale !== false))
    unknowns.push("Last check is stale");
  if (!text(p.head) || p.checkedHead !== p.head) unknowns.push("Latest commit not verified");
  if (!text(p.base) || (p.checkedBase != null && p.checkedBase !== p.base)) unknowns.push("Target branch not verified");
  else if (p.expectedBase != null && !text(p.expectedBase)) unknowns.push("Expected target branch unknown");
  else if (text(p.expectedBase) && p.expectedBase !== p.base)
    blockers.push(`Targets ${p.base}, not ${p.expectedBase}`);

  if (p.open === false) blockers.push("Not open");
  else if (p.open !== true) unknowns.push("Open status unknown");
  if (p.draft === true) blockers.push("Still a draft");
  else if (p.draft !== false) unknowns.push("Draft status unknown");
  if (p.held) blockers.push("Held for review");
  if (p.mergeable === "CONFLICTING") blockers.push("Merge conflict");
  else if (p.mergeable !== "MERGEABLE") unknowns.push("Conflicts not checked");

  if (names(p.changesBy) && p.changesBy.length) blockers.push(`Changes requested by ${p.changesBy.join(", ")}`);
  else if (p.decision === "CHANGES_REQUESTED") blockers.push("Changes requested");
  else if (!names(p.changesBy)) unknowns.push("Change requests not checked");
  if (p.decision === "REVIEW_REQUIRED") blockers.push("Review required");
  else if (!["APPROVED", "CHANGES_REQUESTED"].includes(p.decision) &&
      !(p.decision === null && p.requiredApprovals === 0)) unknowns.push("Review decision not verified");

  if (!count(p.requiredApprovals) || !names(p.approvedAtHead)) unknowns.push("Required approvals not verified");
  else {
    const current = new Set(p.approvedAtHead.map((name) => name.trim().toLowerCase())).size;
    if (current < p.requiredApprovals) {
      const old = names(p.staleApprovers) && p.staleApprovers.length ? `; earlier reviews: ${p.staleApprovers.join(", ")}` : "";
      blockers.push(`${current} of ${p.requiredApprovals} approvals on this commit${old}`);
    }
  }
  if (!count(p.unresolvedThreads)) unknowns.push("Review threads not checked");
  else if (p.unresolvedThreads) blockers.push(`${p.unresolvedThreads} unresolved review thread${p.unresolvedThreads === 1 ? "" : "s"}`);

  if (!Array.isArray(p.requiredChecks)) unknowns.push("Required checks not verified");
  else for (const check of p.requiredChecks) {
    if (!text(check?.name)) unknowns.push("Unnamed required check");
    else if (["fail", "pending", "missing"].includes(check.state)) blockers.push(`${check.name}: ${check.state}`);
    else if (check.state !== "pass") unknowns.push(`${check.name}: status unknown`);
  }
  // A legacy rollup can explain a wait but can never prove required checks ran.
  if (p.ci === "red") blockers.push("CI failed");
  else if (p.ci === "waiting") blockers.push("CI pending");
  else if (p.ci !== "green" && !(p.ci === "none" && Array.isArray(p.requiredChecks) && !p.requiredChecks.length))
    unknowns.push(p.ci === "none" ? "No CI results" : "CI status unknown");
  if (p.protectionsSatisfied === false) blockers.push("Branch protections not satisfied");
  else if (p.protectionsSatisfied !== true) unknowns.push("Branch protections not verified");

  const state = blockers.length ? "wait" : unknowns.length ? "unknown" : "ready";
  return { state, reason: blockers[0] ?? unknowns[0] ?? "Ready at last check", blockers, unknowns };
}
