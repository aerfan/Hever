import test from "node:test";
import assert from "node:assert/strict";
import { projectFollowUp } from "./follow-up.mjs";
const now = 1760000000000;
const link = "https://github.com/example/project/pull/8";
test("open PRs render independently of builder state", () => {
  const ap = { control: { builder: { state: "paused" } }, prs: [{ n: 8, url: link, draft: true }], builderDetail: { openPrs: [] } };
  assert.equal(projectFollowUp(ap, now).rows[0].state, "wait");
});
test("old local record cannot certify approval or readiness", () => {
  const ap = { builderDetail: { openPrs: [{ n: 8, url: link, decision: "APPROVED", wait: "merge: old" }] } };
  const row = projectFollowUp(ap, now).rows[0];
  assert.equal(row.state, "unknown");
  assert.equal(row.source, "local");
});
test("same number in different repos does not attach a different local hold", () => {
  const ap = { prs: [{ n: 8, url: link, ci: "green", decision: "APPROVED" }], builderDetail: { openPrs: [{ n: 8, url: "https://github.com/another/repo/pull/8", held: "not transferable" }] } };
  const p = projectFollowUp(ap, now);
  assert.equal(p.rows[0].state, "unknown");
  assert.equal(p.rows[0].localNote, null);
});
test("stale panel cannot advertise a ready row and unconfigured is not an empty queue", () => {
  assert.equal(projectFollowUp({}, now).available, false);
  const ready = { n: 8, url: link, open: true, draft: false, head: "abc", checkedHead: "abc", base: "main", checkedBase: "main", checkedAt: now, mergeable: "MERGEABLE", decision: "APPROVED", requiredApprovals: 1, changesBy: [], approvedAtHead: ["one"], unresolvedThreads: 0, requiredChecks: [], ci: "green", protectionsSatisfied: true };
  assert.notEqual(projectFollowUp({ prs: [ready], stale: true }, now).rows[0].state, "ready");
});
