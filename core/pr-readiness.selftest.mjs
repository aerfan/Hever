import assert from "node:assert/strict";
import { prReadiness } from "./pr-readiness.mjs";

const now = Date.parse("2026-01-02T12:00:00Z");
const live = {
  n: 11, head: "a".repeat(40), base: "trunk", draft: false, ci: "green",
  decision: "APPROVED", approvedAtHead: ["Sam"], changesBy: [], staleApprovers: [],
};
const complete = {
  ...live, open: true, checkedAt: new Date(now).toISOString(), checkedHead: live.head,
  mergeable: "MERGEABLE", unresolvedThreads: 0, requiredApprovals: 1,
  requiredChecks: [{ name: "build", state: "pass" }], protectionsSatisfied: true,
};
let cases = 0;
function check(input, state, reason, options = {}) {
  const before = structuredClone(input);
  const result = prReadiness(input, { now, ...options });
  assert.equal(result.state, state, JSON.stringify(result));
  if (reason) assert.match([result.reason, ...result.blockers, ...result.unknowns].join(" "), reason);
  assert.deepEqual(input, before);
  cases++;
}

check(live, "unknown", /required checks/i); // The old dashboard rollup isn't evidence.
check({ ...live, wait: "merge: approved", ci: "none" }, "unknown");
check({}, "unknown");
check(null, "unknown");
check(complete, "ready");
check({ ...complete, requiredChecks: [], ci: "none", requiredApprovals: 0, decision: null, approvedAtHead: [] }, "ready");
for (const key of ["open", "head", "base", "draft", "checkedHead", "checkedAt", "mergeable", "changesBy",
  "approvedAtHead", "unresolvedThreads", "requiredApprovals", "requiredChecks", "protectionsSatisfied"]) {
  const input = { ...complete };
  delete input[key];
  check(input, "unknown");
}
for (const [delta, reason] of [
  [{ draft: true }, /draft/i], [{ open: false }, /open/i],
  [{ expectedBase: "release" }, /trunk.*release/i],
  [{ mergeable: "CONFLICTING" }, /conflict/i],
  [{ decision: "CHANGES_REQUESTED" }, /changes/i],
  [{ changesBy: ["Kai"] }, /Kai/],
  [{ decision: "REVIEW_REQUIRED" }, /review/i],
  [{ approvedAtHead: ["Sam", "sam"], requiredApprovals: 2 }, /1 of 2/i],
  [{ approvedAtHead: [], staleApprovers: ["Taylor"] }, /Taylor/],
  [{ unresolvedThreads: 2 }, /2 unresolved/i],
  [{ protectionsSatisfied: false }, /protection/i],
  [{ ci: "red" }, /fail/i], [{ ci: "waiting" }, /pending/i],
  [{ held: "owner review" }, /held/i],
]) check({ ...complete, ...delta }, "wait", reason);
for (const state of ["pending", "fail", "missing"]) {
  check({ ...complete, requiredChecks: [{ name: "linux", state }] }, "wait", /linux/);
}
for (const delta of [
  { mergeable: "UNKNOWN" }, { checkedHead: "b".repeat(40) }, { checkedBase: "other" },
  { checkedAt: now - 180001 }, { checkedAt: now + 1 }, { checkedAt: "not a date" }, { stale: true },
  { requiredChecks: [null] }, { requiredChecks: [{ name: "docs", state: "skipped" }] },
  { requiredChecks: [{ name: "", state: "pass" }] }, { requiredChecks: [{ name: "docs", state: "unknown" }] },
  { ci: "none" }, { requiredApprovals: -1 }, { approvedAtHead: [null] },
  { changesBy: Array(1) }, { approvedAtHead: Array(1) }, { stale: "true" }, { expectedBase: "" },
  { checkedAt: "2026-01-02T12:00:00" }, { unresolvedThreads: -1 }, { decision: "OTHER" }, { ci: "OTHER" }, { protectionsSatisfied: "true" },
]) check({ ...complete, ...delta }, "unknown");
check({ ...complete, checkedAt: now - 1001 }, "unknown", /stale/i, { maxAgeMs: 1000 });
check({ ...live, draft: true, ci: "red" }, "wait", /draft/i);
const mixed = prReadiness({ ...live, draft: true, ci: "red" }, { now });
assert.ok(mixed.blockers.length >= 2 && mixed.unknowns.length);
console.log(`PR readiness: ${cases} cases passed`);
