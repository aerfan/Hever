import assert from "node:assert/strict";
import { assessDraft, publishDraft } from "./draft-delivery.mjs";

const hash = c => c.repeat(40);
const cfg = {repo:"owner/private-fixture",base:"main",prefix:"pitwall/draft/",paths:["fixture.mjs","fixture.test.mjs"]};
const request={repo:cfg.repo,base:cfg.base,branch:"pitwall/draft/one",baseSha:hash("a"),head:hash("b"),
 codes:{provider:"codex",model:"sol"},review:{provider:"codex",model:"astra",verdict:"pass",head:hash("b")},checks:{passed:true,head:hash("b")}};
const current={repo:cfg.repo,visibility:"PRIVATE",remoteBase:hash("a"),localHead:hash("b"),parents:[hash("a")],paths:["fixture.mjs"],clean:true};
assert.equal(assessDraft(cfg,request,current).ok,true,"different models on same provider complete a pass");
const solo = {...request,review:{...request.review, model:"sol",mode:"self"}};
const draftOnly = {...cfg,publication:"draft",allowSelfReview:true};
assert.equal(assessDraft(draftOnly,solo,current).ok,true);
assert.equal(assessDraft(cfg,solo,current).ok,false);
assert.equal(assessDraft({...draftOnly,publication:"review"},solo,current).ok,false);
assert.equal(assessDraft({...draftOnly,requireIndependentReview:true},solo,current).ok,false);
assert.equal(assessDraft(draftOnly,{...solo,checks:{passed:false,head:request.head}},current).ok,false);
const rejected = [
 [{...request,review:{...request.review,model:"sol"}},"distinct"],
 [{...request,review:{...request.review,head:hash("c")}},"head"],
 [{...request,checks:{passed:false,head:hash("b")}},"checks"],
 [{...request,branch:"main"},"branch"],
 [request,"base", {...current,remoteBase:hash("d")}],
 [request,"private", {...current,visibility:"PUBLIC"}],
 [request,"paths", {...current,paths:[".env"]}],
 [request,"clean", {...current,clean:false}]
];
for(const [r,why,facts] of rejected) assert.match(assessDraft(cfg,r,facts??current).reason,new RegExp(why,"i"));
let writes=0;
const transport={snapshot:()=>({...current}),remoteHead:()=>writes?request.head:null,push:()=>{writes++},find:()=>null,
 create:()=>({isDraft:true,state:"OPEN",headRefOid:request.head,headRefName:request.branch,baseRefName:cfg.base,url:"https://github.com/owner/private-fixture/pull/1"})};
assert.throws(()=>publishDraft(cfg,rejected[0][0],transport),/distinct/);
assert.equal(writes,0);
assert.match(publishDraft(cfg,request,transport).url,/pull\/1$/);
assert.equal(writes,1);
console.log("draft delivery gates passed");
const confirmed=transport.create();
const reused=publishDraft(cfg,request,{...transport,find:()=>confirmed,create:()=>{throw Error("duplicate draft")}});
assert.equal(reused,confirmed);
let unknownWrites=0;
const occupied={...transport,remoteHead:()=>hash("c"),push:()=>unknownWrites++};
assert.throws(()=>publishDraft(cfg,request,occupied),/different head/);
assert.equal(unknownWrites,0);
let stages=0, created=0;
const moving={...transport,
 snapshot:()=>++stages===1?current:{...current,remoteBase:hash("c")},
 remoteHead:()=>stages===1&&created===0?null:request.head,
 push:()=>{created=1},create:()=>{throw Error("created after moved base")}};
assert.throws(()=>publishDraft(cfg,request,moving),/base moved/);
console.log("held heads, duplicate drafts and a moved base checked");

assert.ok(assessDraft({...cfg,prefix:"fix/"},{...request,branch:"fix/2843-whole-fee"},current).ok);
assert.match(assessDraft({...cfg,prefix:"fix/"},request,current).reason,/branch/i);
assert.match(assessDraft({...cfg,prefix:"codex/"},{...request,branch:"codex/2843"},current).reason,/policy/i);
