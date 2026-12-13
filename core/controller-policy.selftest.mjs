import assert from "node:assert/strict";
import { pickWriter, writerPreference, draftArgs, reviewTier, reviewHeadline, verifySnapshot } from "./controller-policy.mjs";

const pool = ["main", "alternate", "backup"].map(model => ({tool:"codex", model, effort:"high"}));
const now = Date.now(), limited = {until:new Date(now + 10000).toISOString()};
const down = {"codex:main":limited};
assert.equal(pickWriter(pool, null, false, down, now), pool[1]);
assert.equal(pickWriter(pool, "main", false, down, now), null);
assert.equal(pickWriter(pool, "main", true, down, now), pool[1]);
assert.equal(pickWriter(pool, "backup", false, down, now), pool[2]);
assert.equal(pickWriter(pool, null, true, {"codex:*":limited}, now), null);
assert.equal(pickWriter(pool, null, true, down, now+10000), pool[0]);
assert.equal(pickWriter(pool, null, true, {"codex:*":{}}, now), null);
assert.equal(writerPreference("codex/backup", false).fixedModel, "backup");
assert.equal(writerPreference("auto", true).fixedModel, null);
assert.equal(reviewTier({lane:"light"}), "strong");
assert.equal(reviewTier({lane:"design"}), "max");
assert.equal(reviewTier({codex:{effort:"xhigh"}}), "max");
assert.deepEqual(draftArgs("max"), ["--tier","max","--mode","read"]);
assert.throws(()=>draftArgs("--tool"));
assert.match(reviewHeadline([{why:"Held."}],false,{strong:pool,max:[pool[1]]}), /1 held.*main.*alternate/);
const head="a".repeat(40), recorded="b".repeat(40), base="c".repeat(40);
const snapshot={head,checkout:head,clean:true,branch:"development",recorded};
const git=(cmd,opt,ref)=>cmd==="ls-remote"?base+"\trefs/heads/development":
  cmd==="rev-parse"?base:opt==="--is-ancestor"?"":recorded;
assert.equal(verifySnapshot(snapshot,git),base);
assert.equal(verifySnapshot({...snapshot,recorded:base},git),base);
for(const bad of [{checkout:base},{clean:false},{branch:"--bad"},{branch:"other"},{pinned:recorded}])
  assert.throws(()=>verifySnapshot({...snapshot,...bad},git));
assert.throws(()=>verifySnapshot(snapshot,(cmd,opt,ref)=>{
  if(opt==="--is-ancestor") throw Error("not ancestor");
  return git(cmd,opt,ref);
}));
assert.throws(()=>verifySnapshot(snapshot,(cmd,opt,ref)=>opt==="--all"&&ref===base?base:git(cmd,opt,ref)));
assert.throws(()=>verifySnapshot(snapshot,(cmd,opt,ref)=>opt==="--all"?base+"\n"+head:git(cmd,opt,ref)));
assert.throws(()=>verifySnapshot(snapshot,(cmd,opt,ref)=>cmd==="rev-parse"?recorded:git(cmd,opt,ref)));
console.log("controller policy checks passed");

import { recheckSnapshot, verificationProgress } from "./controller-policy.mjs";
const stale = {phase:"held: Snapshot or base changed"};
assert(recheckSnapshot(stale));
assert(!recheckSnapshot({phase:"held: Review diff changed"}));
assert.match(verificationProgress(stale), /Rechecking/);
assert.doesNotMatch(verificationProgress({phase:"held: Missing checks"}), /held/);
assert.match(verificationProgress({phase:"independent",checker:"alternate"}, "first"), /first.*alternate.*reading/);
