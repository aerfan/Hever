import test from "node:test";
import assert from "node:assert/strict";
import {publishForReview} from "./review-delivery.mjs";
const base="a".repeat(40), head="b".repeat(40), repo="example/private";
const branch="fix/pitwall-review-123-proof", path="app/main.ts";
const policy={repo,base:"development",prefix:"fix/",paths:[path],publication:"review",issue:123,owner:"maintainer"};
const request={repo,base:policy.base,baseSha:base,head,branch,issue:123,title:"Improve a report (#123)",body:"Part of #123. Focused tests passed.",checks:{head,passed:true},codes:{provider:"codex",model:"writer"},review:{head,provider:"codex",model:"checker",verdict:"pass"}};
const pr=(over={})=>({isDraft:false,state:"OPEN",headRefOid:head,headRefName:branch,baseRefName:policy.base,url:"https://github.com/example/private/pull/22",...over});
function io({existing=null,remote=null,visibility="PRIVATE",paths=[path],baseAfter=base,issueStates=[{state:"OPEN",assignees:["maintainer"],labels:[]}],linked=null,created=pr()}={}) {
  let pushCount=0, verifyCount=0, issueRead=0;
  const calls=[];
  return {
    calls,
    snapshot:()=>({repo,visibility,localHead:head,parents:[base],remoteBase:pushCount?baseAfter:base,paths,clean:true}),
    readIssue:()=>issueStates[Math.min(issueRead++,issueStates.length-1)],
    findLinkedOpen:()=>linked,
    remoteHead:()=>remote,
    find:()=>existing,
    findAny:()=>existing,
    push:()=>{calls.push("push");pushCount++;remote=head;},
    create:()=>{calls.push("createDraft");return pr({isDraft:true});},
    createReady:()=>{calls.push("createReady");verifyCount++;existing=created;return created;},
  };
}

test("the trusted worker opens a normal PR without a human promotion",()=>{
  const t=io(); const result=publishForReview(policy,request,t);
  assert.equal(result.isDraft,false);
  assert.deepEqual(t.calls,["push","createReady"]);
});
test("retrying a verified ready PR does not push or open it again",()=>{
  const t=io({existing:pr(),remote:head});
  assert.equal(publishForReview(policy,request,t).url,pr().url);
  assert.deepEqual(t.calls,[]);
});
test("does not turn a draft set aside by a human into a ready PR",()=>{
  const t=io({existing:pr({isDraft:true}),remote:head});
  assert.throws(()=>publishForReview(policy,request,t),/draft/i);
  assert.deepEqual(t.calls,[]);
});
test("read-only preflight refuses without opt-in or an approved issue route",()=>{
  for(const q of [{publication:"draft"},{issue:456},{owner:null}]){
    const t=io();assert.throws(()=>publishForReview({...policy,...q},request,t),/policy|issue|approv/i);
    assert.deepEqual(t.calls,[]);
  }
});
test("the candidate branch is reserved for reviewed delivery, not arbitrary branches",()=>{
  const t=io();assert.throws(()=>publishForReview(policy,{...request,branch:"fix/current-work"},t),/branch/i);
  assert.deepEqual(t.calls,[]);
});
test("changed base after push prevents a new PR",()=>{
  const t=io({baseAfter:"c".repeat(40)});assert.throws(()=>publishForReview(policy,request,t),/base/i);
  assert.deepEqual(t.calls,["push"]);
});
test("issue closed, blocked or reassigned means no push",()=>{
  for(const issue of [{state:"CLOSED",assignees:["maintainer"],labels:[]},{state:"OPEN",assignees:["maintainer"],labels:["Blocked"]},{state:"OPEN",assignees:["someone"],labels:[]}]){
    const t=io({issueStates:[issue]});assert.throws(()=>publishForReview(policy,request,t),/issue/i);
    assert.deepEqual(t.calls,[]);
  }
});
test("issue state is rechecked after pushing and before opening",()=>{
  const t=io({issueStates:[{state:"OPEN",assignees:["maintainer"],labels:[]},{state:"CLOSED",assignees:["maintainer"],labels:[]}]});
  assert.throws(()=>publishForReview(policy,request,t),/issue/i);
  assert.deepEqual(t.calls,["push"]);
});
test("another open PR referencing the issue prevents duplicate work",()=>{
  const t=io({linked:pr({headRefName:"fix/already-open"})});
  assert.throws(()=>publishForReview(policy,request,t),/existing|duplicate|open/i);
  assert.deepEqual(t.calls,[]);
});
test("same-head independent checks and private scope cannot be bypassed",()=>{
  const cases=[{req:{...request,checks:{head:"c".repeat(40),passed:true}},why:/checks/},{req:{...request,review:{...request.review,model:"writer"}},why:/distinct/},{opts:{paths:["app/other.ts"]},why:/scope/},{opts:{visibility:"PUBLIC"},why:/private/i}];
  for(const c of cases){
    const t=io(c.opts);assert.throws(()=>publishForReview(policy,c.req??request,t),c.why);assert.deepEqual(t.calls,[]);
  }
});
test("GitHub must confirm ready and the exact inspected commit",()=>{
  const t=io({created:pr({headRefOid:"c".repeat(40)})});
  assert.throws(()=>publishForReview(policy,request,t),/exact head/);
  assert.deepEqual(t.calls,["push","createReady"]);
});
