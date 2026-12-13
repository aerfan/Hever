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
test("a tested patch is informational and confined to its own revision", () => {
  const progress = {head:"abc", stage:"tested", passed:45, model:"example", dir:"private"};
  const local = { n:8, url:link, wait:"old", progress };
  const ap = { prs:[{n:8,url:link,head:"abc",draft:true}],builderDetail:{openPrs:[local]} };
  const row = () => projectFollowUp(ap,now).rows[0];
  assert.equal(row().progress.passed,45);
  assert.equal(row().state,"wait");
  assert.ok(!("dir" in row().progress));
  progress.head="old";
  assert.equal(row().progress,null);
  assert.equal(row().localNote,null);
  progress.head="abc"; progress.stage="analysis";
  assert.equal(row().progress.passed,null);
  progress.stage="approved";
  assert.equal(row().progress,null);
});
