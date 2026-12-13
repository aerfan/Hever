import test from "node:test";
import assert from "node:assert/strict";
import { chooseBuildWork } from "./build-work-selection.mjs";

const merge = { kind: "merge", target: "2858" };
const issue = { kind: "build", target: "2694" };
const fix = { kind: "fix", target: "2696" };
const claude = () => ({ account: "review", model: "opus", hold: false });
const codex = () => ({ builder: "codex", model: "codex-max", hold: false });

test("a paused Claude merge cannot starve the next eligible Codex issue", () => {
  assert.equal(chooseBuildWork({ current: merge, paused: true, canPickIssue:true, probe:claude, nextIssue:({codexOnly}) => codexOnly ? issue : null }),issue);
});
test("follow-up stays first when its provider can run", () => {
  assert.equal(chooseBuildWork({ current:fix, paused:true, canPickIssue:true, probe:codex, nextIssue:() => issue }), fix);
  assert.equal(chooseBuildWork({ current:merge, paused:false, canPickIssue:true, probe:claude, nextIssue:() => issue }), merge);
});
test("a held peer does not run; a busy worker never starts another build", () => {
  const hold=() => ({builder:"codex",hold:true});
  assert.equal(chooseBuildWork({ current:fix, paused:true, canPickIssue:true, probe:hold, nextIssue:() => issue }),issue);
  assert.equal(chooseBuildWork({ current:merge, paused:true, canPickIssue:false, probe:claude, nextIssue:() => {throw Error("must not query")} }),null);
});
test("only the existing issue picker can choose eligible work", () => {
  assert.equal(chooseBuildWork({ current:merge, paused:true, light:true, canPickIssue:true, probe:claude, nextIssue:() => null }),null);
  assert.equal(chooseBuildWork({ current:null, paused:false, light:true, canPickIssue:true, nextIssue:({codexOnly}) => codexOnly ? issue : null }),issue);
});
