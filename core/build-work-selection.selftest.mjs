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

import { firstAvailable, dependencyAction } from './pr-continuity.mjs';

test("an unavailable PR lane does not starve another PR, even with new builds disabled", async () => {
  const calls = [];
  const jobs = [1,2,3].map(target => ({kind:'fix',target,size:target===3?'light':'screens'}));
  const result = await firstAvailable(jobs, async j => {
    calls.push(j.target);
    return j.size==='screens' ? {hold:true} : {hold:false,provider:'other'};
  });
  assert.deepEqual(calls,[1,3]);
  assert.equal(result.job.target,3);
  assert.equal(result.route.provider,'other');
  assert.equal((await firstAvailable(jobs,async()=>({hold:true}))).job.target,1);
  assert.equal((await firstAvailable([{kind:'check'},...jobs],async()=>({hold:true}))).job.kind,'check');
});

test("only a matching broken base and an eligible current PR may request a base update", () => {
  const rule={owner:'me',base:'main',number:70,signatures:['failed spec.ts:404','missing field'],check:'Unit'};
  const head='a'.repeat(40);
  const pr={state:'OPEN',number:1,author:{login:'me'},labels:[],headRefOid:head,headRefName:'work',baseRefName:'main',
    isDraft:false,isCrossRepository:false,mergeable:'MERGEABLE',mergeStateStatus:'UNSTABLE',hasApproval:false,
    pending:false,unresolved:false,held:false,containsFix:false,failures:[{head,name:'Unit',text:rule.signatures.join(' ')}]};
  const upstream={number:70,state:'MERGED',baseRefName:'main',mergeCommit:{oid:'b'.repeat(40)}};
  const decide=(changes={},base={},attempted)=>dependencyAction({...pr,...changes},rule,{...upstream,...base},attempted);
  assert.equal(decide({}, {state:'OPEN'}),'wait');
  assert.equal(decide(),'update');
  assert.equal(decide({}, {},head),'inspect');
  for (const change of [{isDraft:true},{isCrossRepository:true},{pending:true},{held:true},{unresolved:true},{containsFix:true},
    {labels:[{name:'Blocked'}]},{author:{login:'other'}},{mergeable:'CONFLICTING'},{reviewDecision:'CHANGES_REQUESTED'},
    {hasApproval:true},{headRefOid:'b'.repeat(40)},{failures:[]},{failures:[...pr.failures,{name:'other'}]},
    {failures:[{head,name:'Unit',text:rule.signatures[0]}]}]) assert.notEqual(decide(change),'update');
  for(const change of [{baseRefName:'other'},{number:71},{state:'CLOSED'},{mergeCommit:null}])
    assert.equal(decide({},change),null);
});

import { followUpState } from './pr-continuity.mjs';
test("drafts expire on comments or new commits, silent workers get one retry", () => {
  const task = {head:'old',key:'context',attempt:1,at:new Date(0).toISOString()};
  const ready = {...task,status:'drafted'};
  const state = change=>followUpState({task,head:task.head,key:task.key,hasDraft:true,alive:true,now:500,...change});
  assert.equal(state({}),'running');
  assert.equal(state({result:ready}),'ready');
  assert.equal(state({result:ready,head:'new'}),'new');
  assert.equal(state({result:ready,key:'new'}),'new');
  assert.equal(state({result:ready,hasDraft:false}),'held');
  assert.equal(state({result:{...ready,key:'old'}}),'held');
  assert.equal(state({now:1000000}),'retry');
  assert.equal(state({now:1000000,task:{...task,attempt:2}}),'held');
});

import {buildLane,buildScore,preferPeer,queueTiming,sizeOfScore} from "./build-work-selection.mjs";
test("screen tools remain required for visual, sensitive and unclear frontend issues",()=>{
  for(const title of ["popup unit tests","layout typo","payment mocks","new page","screenshot tests","phone menu spacing"])
    assert.equal(buildLane({title,labels:["Frontend"]}),"screens");
  assert.equal(buildLane({title:"[FE] sale specs mock a module"}),"light");
  assert.equal(buildLane({title:'[FE] days still write "Sept" for September'}),"words");
  assert.equal(buildLane({title:"[BE] permissions"}),"critical");
  assert.equal(buildLane({title:"unknown"}),null);
});
test("protect checker capacity and reconsider each scan",()=>{
  assert.equal(preferPeer("build","light",.74,.08),true);
  assert.equal(preferPeer("build","light",.01,.08),false);
  for(const lane of ["critical","screens",null]) assert.equal(preferPeer("build",lane,.91,.1),false);
  assert.equal(preferPeer("check","light",.91,.1),false);
  assert.match(queueTiming({local:true,full:true,reset:3600000,now:0}),/01:00 UTC/);
  assert.match(queueTiming({lane:"screens",held:true,reset:1,now:2}),/next scan/);
  assert.equal(queueTiming({held:false}),null);
});

{
  const typo = buildScore({ title: '[FE] days still write "Sept" for September' });
  const perms = buildScore({ title: "[BE] permissions", labels: ["Payment Module", "Login Module", "high"], body: "x".repeat(4000) + " a.md b.md c.md d.mjs e.mjs f.ts" });
  assert.ok(typo < perms, "a typo scores below a money and permissions change");
  assert.equal(sizeOfScore(typo), "small");
  assert.equal(sizeOfScore(perms), "large");
  assert.equal(buildScore({ title: "plain docs fix" }), 4);
}
