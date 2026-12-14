import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, readdirSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyze, hint, mode, noMatch, recordRun, setMode, summary, withPrice } from "./efficiency.mjs";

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
  const toolLog=analyze(dump([init,...pair("ls"),...pair("bad",true),...pair("x",true,"Read"),end]));
  assert.deepEqual(toolLog.tools,{Bash:[2,1],Read:[1,1]});
  const codexJson=dump([{type:"item.completed",item:{type:"command_execution",command:"ls",exit_code:1,aggregated_output:"SECRET"}},{type:"turn.completed",usage:{input_tokens:1000000,cached_input_tokens:500000,output_tokens:100000}}]);
  const priced=withPrice(analyze(codexJson),"gpt-6.3-astra",dir);
  assert.equal(Math.round(priced.cost*100),820);assert.equal(priced.estimated,true);assert.equal(priced.split,undefined);assert.deepEqual(priced.tools,{shell:[1,1]});
  assert.equal(withPrice(analyze(codexJson),"some-unpriced-model",dir).cost,null);
  writeFileSync(join(dir,"model-prices.json"),JSON.stringify({"some-unpriced-model":{input:1,output:2}}));
  assert.equal(Math.round(withPrice(analyze(codexJson),"some-unpriced-model",dir).cost*100),120);
  const per=summary(dir).periods;
  assert.equal(per[7].all.runs,summary(dir).runs);assert.equal(per[7].previous.all.runs,0);assert(Array.isArray(per[30].all.tools));
  const oc=analyze('VERDICT: LOOKS_GOOD\nAll fine.\n'+dump([{type:"tool.completed",name:"read",error:false},{type:"tool.completed",name:"read",error:true},{type:"turn.completed",usage:{input_tokens:7400,cached_input_tokens:1152,output_tokens:194},total_cost_usd:0}]));
  assert.equal(oc.tokens,7594);assert.equal(oc.cost,0);assert.deepEqual(oc.tools,{read:[2,1]});assert.equal(oc.errors,1);
  assert(recordRun({...ctx,model:"nvidia/moonshotai/kimi-k3.1-pro",logFile:(()=>{const f=join(dir,"oc.log");writeFileSync(f,'VERDICT: LOOKS_GOOD\n'+dump([{type:"turn.completed",usage:{input_tokens:10,cached_input_tokens:0,output_tokens:5},total_cost_usd:0}]));return f;})()}));
  assert(summary(dir).views.all.byModel.some(m=>m.model==="nvidia/moonshotai/kimi-k3.1-pro"&&m.tokens===15));
  assert(noMatch("/bin/zsh -c \"rg -n foo docs && sed -n 1p a\"", 1, "") && noMatch("grep -c x f", 1, "Exit code 1") && !noMatch("rg foo", 2, "") && !noMatch("rg foo", 1, "rg: bad regex") && !noMatch("git switch main", 1, ""));
  const nm=analyze(dump([{type:"item.completed",item:{type:"command_execution",command:"rg -n missing docs",exit_code:1,aggregated_output:""}},{type:"item.completed",item:{type:"command_execution",command:"cat nofile",exit_code:1,aggregated_output:"cat: nofile: No such file"}},{type:"turn.completed",usage:{input_tokens:1,cached_input_tokens:0,output_tokens:1}}]));
  assert.deepEqual(nm.tools,{shell:[2,1]});assert.equal(nm.errors,1);
  const plainNm=analyze("exec\n/bin/zsh -c \"rg -n gone docs\" in /w\n exited 1 in 20ms:\nexec\n/bin/zsh -c 'cat x' in /w\n exited 1 in 3ms:\ntokens used\n120\n");
  assert.deepEqual(plainNm.tools,{shell:[2,1]});
  console.log("Efficiency privacy, isolation, tool protections and accounting passed");
} finally { rmSync(dir,{recursive:true,force:true}); }
