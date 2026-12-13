import {validRepo,projects,change,readRepo,reviewFile} from "./projects.mjs";
import assert from "node:assert/strict";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
const dir=mkdtempSync(join(tmpdir(),"portfolio-"));
try{
for(const bad of ["../owner","a/b/c","-a/b","a/..","a/b;cd","a/ab..a"])assert(!validRepo(bad));
for(const repo of ["owner/a","owner/b"])change(dir,repo,"add");
assert.throws(()=>change(dir,"OWNER/A","add"));
assert.throws(()=>change(dir,"owner/root","add","owner/root"));
assert.throws(()=>change(dir,"owner/a","draft"));
change(dir,"owner/a","draft",null,true);
assert.equal(projects(dir)[1].mode,"monitor");
change(dir,"owner/a","remove");
assert.equal(projects(dir)[0].repo,"owner/b");
const row=repo=>({status:"active",repo,n:7,head:"a".repeat(40),target:repo+"#7@"+"a".repeat(40),progress:{logFile:"run-stamp-"+repo.split("/")[1]+"-7.log"}});
const rows=["org/a","org/b"].map(row);
assert.equal(reviewFile(rows,"run-stamp-b-7.log"),"run-stamp-b-7.log");
for(const bad of ["run-stamp-z-7.log","../run-stamp-b-7.log","run-stamp-a-8.log"])assert.equal(reviewFile(rows,bad),null);
assert.equal(reviewFile([...rows,rows[1]],"run-stamp-b-7.log"),null);
const data=await readRepo("org/b",async ([k])=>k==="issue"?[{number:7,labels:[{name:"Blocked"}]},{number:9,labels:[]},{number:10,labels:[],title:"[Design] frame"}]:k==="pr"?[{number:7,closingIssuesReferences:[{number:9}]}]:{nameWithOwner:"org/b",defaultBranchRef:{name:"stable"}});
assert.equal(data.assigned[0].hold,"Blocked");assert.equal(data.assigned[1].hold,"Linked PR open");
assert.equal(data.prs[0].url,"https://github.com/org/b/pull/7");assert.equal(data.branch,"stable");assert.equal(data.assigned[2].hold,"Design tools required");
console.log("Repository isolation checks passed");
}finally{rmSync(dir,{recursive:true,force:true})}
import {candidates,acceptable,prepare} from "../builder/project-worker.mjs";
import {writeFileSync} from "node:fs";
import {createHash} from "node:crypto";
const repo="org/docs", user="dev";
const row={repo,branch:"master",assigned:[{n:3,author:user,updated:new Date().toISOString()},{n:4,author:"other"},{n:5,author:user,hold:"Blocked"}],prs:[]};
assert.deepEqual(candidates(row,user).map(i=>i.n),[3]);
assert.deepEqual(candidates({...row,partial:true},user),[]);
const patch="diff --git a/x.md b/x.md\n--- a/x.md\n+++ b/x.md\n@@ -1 +1 @@\n-a\n+b\n";
assert(acceptable(patch,()=>true));
for(const path of ["../x.md",".git/config","x y"])assert(!acceptable(patch.replaceAll("x.md",path),()=>true));
const dataDir=mkdtempSync(join(tmpdir(),"draft-"));
try{
 change(dataDir,repo,"add");change(dataDir,repo,"draft",null,true);
 let calls=0,released=0;
 const opts={dir:dataDir,login:user,enabled:()=>true,inspect:async()=>row,claim:()=>true,release:()=>released++,build:async(j,d)=>{
   calls++;writeFileSync(join(d,"change.patch"),patch);
   return {writer:"a",checker:"b",verified:true,digest:createHash("sha256").update(patch).digest("hex")};
 }};
 await prepare({...opts,enabled:()=>false});await prepare({...opts,claim:()=>false});await prepare({...opts,preview:true});assert.equal(calls,0);
 await prepare(opts);await prepare(opts);assert.equal(calls,1);assert.equal(released,1);
}finally{rmSync(dataDir,{recursive:true,force:true})}

for(const scenario of ["ok","pause","claim","unassigned","badDigest","same","monitor","blocked","draft","missingAdapter"]){
 const dir=mkdtempSync(join(tmpdir(),"pw-build-"));
 try{
   const targets={[repo]:"main"};
   change(dir,repo,"add");
   assert.throws(()=>change(dir,repo,"build",null,true));
   change(dir,repo,"build",null,true,targets);
   assert.equal(projects(dir)[0].base,"main");
   let live=true,count=0,rowChanged=false;
   const it={n:44,author:"teammate",updated:new Date().toISOString(),hold:scenario==="blocked"?"blocked":null};
   const opts={dir,login:user,enabled:()=>live,claim:()=>scenario!=="claim",release:()=>{},
    inspect:async()=>({...row,branch:"main",assigned:rowChanged?[]:[it]}),build:async(j,folder)=>{
      writeFileSync(join(folder,"change.patch"),patch);
      if(scenario==="pause")live=false;
      if(scenario==="unassigned")rowChanged=true;
      if(scenario==="monitor")change(dir,repo,"monitor");
      return {writer:"A",checker:scenario==="same"?"a":"B",verified:true,digest:scenario==="badDigest"?"x":createHash("sha256").update(patch).digest("hex")};
    },publish:scenario==="missingAdapter"?undefined:async(j,d,r,current)=>{assert(await current());assert.equal(j.n,44);count++;return 89}};
   if(scenario==="draft")change(dir,repo,"draft",null,true);
   await prepare({...opts,preview:true});assert.equal(count,0);
   await prepare(opts);await prepare(opts);assert.equal(count,scenario==="ok"?1:0,scenario);
 }finally{rmSync(dir,{recursive:true,force:true})}
}
console.log("Build authorization and handoff tests passed");
