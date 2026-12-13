import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { baseline, lastStep, reviewProgress } from "./review-progress.mjs";
const record = n => JSON.stringify({ok:true,pr:"docs 4",totalMin:n});
assert.deepEqual(baseline([1,2,3,4].map(record),"docs"), {});
assert.deepEqual(baseline(["{", ...[1,2,4,8,9,80].map(record)],"docs"), {samples:6,typicalMin:6});
assert.deepEqual(baseline([1,2,3,4,5].map(record),"other"), {});
const tool = JSON.stringify({type:"assistant",message:{content:[{type:"tool_use",name:"Bash",input:{command:"vitest test private"}}]}});
assert.equal(lastStep([tool,"{"]), "Tests");
const dir = mkdtempSync(join(tmpdir(),"pitwall-progress-"));
try {
  const now=Date.now(), startedAt=new Date(now-90000).toISOString();
  mkdirSync(join(dir,"runs"));
  const file=join(dir,"runs","run-1-docs-4.log");
  writeFileSync(join(dir,"watcher.log"),startedAt + " review started for docs 4 in docs -> " + file);
  writeFileSync(file,tool);
  utimesSync(file,new Date(now-30000),new Date(now-30000));
  const timing=reviewProgress(dir,now);
  const t=timing("docs 4",{startedAt});
  assert.equal(t.elapsedSec,90);
  assert.equal(t.lastStep,"Tests");
  assert.ok(Math.abs(t.quietSec-30)<=1);
  assert.equal(timing("docs 4",{startedAt:new Date(now-900000).toISOString()}).lastStep,undefined);
  assert.equal(timing("docs 4",null,null),undefined);
  assert.equal(timing("docs 4",{startedAt:"invalid"}),undefined);
  assert.equal(timing("docs 40",{startedAt}).lastStep,undefined);
} finally { rmSync(dir,{recursive:true,force:true}); }
console.log("Review progress tests passed");

import { verificationSteps } from "./review-progress.mjs";
assert.deepEqual(verificationSteps("evidence"),{completed:0,total:4});
assert.deepEqual(verificationSteps("publishing"),{completed:3,total:4});
assert.deepEqual(verificationSteps("held"),{});
