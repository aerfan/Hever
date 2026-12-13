import assert from "node:assert/strict";
import {scopeOf,planSync,checkedBatch,possibleDuplicate,verifiedGap,routeBatch} from "./sync-policy.mjs";
const policy={exclude:/mobile/i,finance:/bill/i,financeLabels:["Payment"],frontendPath:/apps\/shop\//,product:/shop/i,frontend:/web/i,frontendLabels:["Frontend"]};
for (const [title,labels,assignedToMe,expected] of [
 ["billing",[],false,"finance"],["misc",["payment"],false,"finance"],["shop web",[],false,"frontend"],
 ["shop",["Frontend"],false,"frontend"],["admin",["Frontend"],false,"monitor"],
 ["mobile",["payment"],false,"monitor"],["mobile",[],true,"assigned"],["[BOT] billing",[],true,"ignore"]
])assert.equal(scopeOf({title,labels,assignedToMe},policy),expected);
const rows=["finance","finance","frontend","assigned","monitor"].map((scope,i)=>({id:"r:"+i,scope}));
const plan=planSync(rows,3,()=>0);
assert.deepEqual(plan.judge.map(x=>x.scope),["finance","frontend","assigned"]);
assert.equal(plan.later.length,1);
assert.equal(planSync(rows,-1,()=>0).judge.length,0);
const item={issue:1,repo:"r",verdict:"done"},group=[rows[1]];
assert(checkedBatch({items:[item]},group));
for(const items of [[],[item,item],[{...item,repo:"z"}],[{...item,verdict:"approve"}],[null]])assert.equal(checkedBatch({items},group),null);
const data={title:"Order invoice missing tax number",expected:"Invoice contains a tax number",actual:"Tax number is absent",acceptance:"Show number on invoice",scope:"finance",docs:{path:"doc.md",line:1,quote:"Invoice details"},code:{path:"a.ts",line:1,quote:"Invoice details"}};
const proof={confirmed:true,scope:"finance",writer:"alpha",checker:"bravo",duplicate:false,missing:[]};
const valid=(d,p)=>verifiedGap(d,p,()=>"Invoice details",()=>true);
assert(valid(data,proof));
for(const patch of [{checker:"ALPHA"},{writer:5},{checker:" "},{checker:" alpha "},{scope:"other"},{duplicate:true},{missing:["code"]},{confirmed:1}])assert(!valid(data,{...proof,...patch}));
for(const patch of [{title:"@team bad message"},{code:{...data.code,path:"../a"}},{docs:{...data.docs,line:3}}])assert(!valid({...data,...patch},proof));
assert(possibleDuplicate(data,[{title:"Invoice tax number missing from order"}]));
assert(!possibleDuplicate(data,[{title:"Login page timeout"}]));
assert.equal(await routeBatch([()=>{throw Error("offline")},()=>null,()=>"bad",()=>"ok",()=>assert.fail()],x=>x==="ok"),"ok");
assert.equal(await routeBatch([],Boolean),null);
console.log("Issue scope, fallback, batch validation, evidence and duplicate checks passed");
