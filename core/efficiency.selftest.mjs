import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, readdirSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyze, hint, mode, recordRun, setMode, summary } from "./efficiency.mjs";

const dir=mkdtempSync(join(tmpdir(),"pitwall-eff-"));
const ctx={dir,repo:"org/shop",kind:"review"};
const dump=rows=>rows.map(x=>JSON.stringify(x)).join("\n");
const init={type:"system",subtype:"init",model:"opus",tools:["Read","Bash","NotebookEdit","WebFetch","hidden-SECRET"]};
const end={type:"result",is_error:false,total_cost_usd:0.01,usage:{input_tokens:3,output_tokens:2,cache_read_input_tokens:20,cache_creation_input_tokens:5}};
const pair=(command,error=false,name="Bash")=>[
  {type:"assistant",message:{content:[{type:"tool_use",name,id:"a",input:{command}}]}},
  {type:"user",message:{content:[{type:"tool_result",tool_use_id:"a",content:"SECRET",is_error:error}]}}
];
const good=[init,...pair("pnpm test"),...pair("npm test && echo SECRET"),end];
function record(n,rows=good){
  const logFile=join(dir,n+".log");
  writeFileSync(logFile,dump(rows));
  return recordRun({...ctx,logFile});
}
try {
  assert.equal(mode(dir),"assist");
  for(const body of [null,"off",{}, {mode:"run"}, {mode:"off",path:"oops"},{mode:["off"]}])assert.equal(setMode(body,dir),false);
  assert.equal(setMode({mode:"off"},dir,true),true);
  assert.equal(mode(dir),"assist");
  assert.equal(hint(ctx.repo,ctx.kind,dir),"");
  assert(record(1)); assert(record(2));
  assert(!hint(ctx.repo,ctx.kind,dir).includes("pnpm"));
  assert(record(3)); assert(hint(ctx.repo,ctx.kind,dir).includes("pnpm test"));
  assert(!hint("org/docs","review",dir).includes("pnpm"));
  assert(!hint(ctx.repo,"build",dir).includes("pnpm"));
  assert(!hint(ctx.repo,ctx.kind,dir).includes("SECRET"));
  for(let i=4;i<=10;i++)assert(record(i));
  const first=summary(dir);
  assert.equal(first.tokens,300);assert.equal(first.cache,200);
  assert.deepEqual(first.groups[0].unused,["NotebookEdit","WebFetch"]);
  const err=pair("pnpm test",true);
  const bad=[init,...err,...err,...err,...err,...pair("","", "WebFetch"),end];
  assert(record(11,bad));
  assert(recordRun({...ctx,logFile:join(dir,"11.log")}));
  const report=summary(dir);
  assert.equal(report.runs,11);
  assert.match(hint(ctx.repo,ctx.kind,dir),/repeated identical failures/);
  assert.equal(report.byModel[0].tokens,330);
  assert.equal(report.groups[0].loops,1);
  assert.deepEqual(report.groups[0].unused,["NotebookEdit"]);
  assert.deepEqual(report.groups[0].facts,[]);
  assert.equal(analyze(dump([init,...err,...err,...pair("ok"),...err])).repeats,0);
  assert.equal(analyze(dump([{type:"turn.completed",usage:{input_tokens:40,cached_input_tokens:30,output_tokens:4}}])).tokens,44);
  assert.equal(analyze('invalid\n{"type":"result"}').tokens,null);
  const plain=analyze('OpenAI Codex v1\n--------\nmodel: gpt-6.3-astra\nprovider: openai\n--------\nexec\n/bin/zsh -lc "ls" in /tmp\n succeeded in 12ms:\nexec\n/bin/zsh -lc "cat x" in /tmp\n exited 1 in 8ms:\ncodex\nDone.\ntokens used\n82,668\nDone.\n{"type":"result","is_error":false,"result":"Done."}');
  assert.equal(plain.tokens,82668);assert.equal(plain.model,"gpt-6.3-astra");assert.equal(plain.total,2);assert.equal(plain.errors,1);assert.equal(plain.complete,true);
  assert.equal(report.views.all.runs,11);assert.equal(report.views.review.byModel[0].tokens,330);assert.equal(report.views.build.runs,0);
  assert.equal(analyze(dump([init,...pair("npm test"),{...end,is_error:true}])).complete,false);
  const root=join(dir,"efficiency-runs");
  for(const file of readdirSync(root))assert(!readFileSync(join(root,file),"utf8").includes("SECRET"));
  assert(setMode({mode:"observe"},dir));assert(record(12));assert.equal(hint(ctx.repo,ctx.kind,dir),"");
  assert(setMode({mode:"off"},dir));assert(!record(13));assert.equal(summary(dir).runs,12);
  writeFileSync(join(dir,"efficiency-mode.json"),"broken");
  assert.equal(mode(dir),"off");
  assert(setMode({mode:"assist"},dir));
  assert(!recordRun({...ctx,repo:"../../bad",logFile:join(dir,"1.log")}));
  utimesSync(join(dir,"1.log"),1,1);
  assert(!recordRun({...ctx,logFile:join(dir,"1.log")}));
  console.log("Efficiency privacy, isolation, tool protections and accounting passed");
} finally { rmSync(dir,{recursive:true,force:true}); }
