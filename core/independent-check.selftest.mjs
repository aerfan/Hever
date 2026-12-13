import assert from "node:assert/strict";
import {agreement,candidates,parse,recoverEvidence} from "./independent-check.mjs";
const pool=[{tool:"codex",model:"one"},{tool:"codex",model:"two"},{tool:"second",model:"three"}];
assert.deepEqual(candidates(pool,"codex one"),[pool[2],pool[1]]);
assert.deepEqual(candidates(pool.slice(0,1),"codex one"),[]);
assert.deepEqual(candidates(pool,"unknown author"),[]);
const ok={complete:true,missing:[],event:"REQUEST_CHANGES",comments:[{path:"a",line:5}],agree:true};
assert(agreement(ok,ok,ok));
for(const patch of [{missing:["tests"]},{event:"COMMENT"},{comments:[{path:"a",line:6}]},{agree:false},{complete:false}])assert(!agreement(ok,ok,{...ok,...patch}));
const approve={...ok,event:"APPROVE"};
assert(!agreement(approve,approve,approve));
assert.throws(()=>parse("ok"));
console.log("peer checks passed");

const first={name:"codex two",data:{...ok,complete:false,missing:["tests"]}};
const stages=[];
const recovery={entries:pool, by:"codex one", first,event:ok.event, guard(){},prompt:"policy",context:()=>"diff",ask({only,stage}){
  stages.push([only,stage]);
  return {name:only,data:stage==="evidence"?{facts:["src/a:1"]}:ok};
}};
assert.equal(recoverEvidence(recovery).data,ok);
assert.deepEqual(stages,[["second three","evidence"],["codex two","rechecking"]]);
for(const patch of [{tried:true},{entries:pool.slice(0,2)},{event:"APPROVE"},{context:()=>null},{by:"unknown"}]) {
  assert.equal(recoverEvidence({...recovery,...patch}),first);
}
assert.equal(stages.length,2);
assert.throws(()=>recoverEvidence({...recovery,guard(){throw Error("paused")}}),/paused/);
for(const change of [{comments:[]},{event:"APPROVE"},{missing:["tests"]},{complete:false}]) {
  assert.equal(recoverEvidence({...recovery,ask:({only,stage})=>({name:only,data:stage==="evidence"?{facts:["file"]}:{...ok,...change}})}),first);
}
const single=pool.map(x=>({...x,tool:"codex"}));
assert.equal(recoverEvidence({...recovery,entries:single}).data,ok);
assert.equal(stages.at(-2)[0],"codex three");
