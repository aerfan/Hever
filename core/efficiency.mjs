// Local, bounded telemetry. Never persist a tool argument, free-form lesson or model output.
import { createHash, randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { mkdirSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";

const home = () => process.env.PITWALL_DATA || join(homedir(), ".claude", "control-panel");
const modes = ["assist", "observe", "off"];
const kinds = ["review", "build", "fix", "sync", "check", "merge", "follow-up", "held", "finish"];
const optional = ["NotebookEdit", "WebSearch", "WebFetch", "Monitor", "TodoWrite"];
const checks = ["pnpm test", "npm test", "yarn test", "python -m pytest", "pytest", "cargo test", "go test ./...", "pnpm typecheck", "npm run typecheck", "pnpm lint", "npm run lint", "node --test"];
const hash = s => createHash("sha256").update(s).digest("hex").slice(0,24);
const count = n => Number.isSafeInteger(n) && n >= 0 && n < 1e12 ? n : 0;
const clean = x => typeof x === "string" && /^[\w.-]{1,70}$/.test(x) ? x : "unknown";
const repoOK = s => typeof s === "string" && /^[\w.-]{1,80}\/[\w.-]{1,100}$/.test(s);
const settings = dir => join(dir, "efficiency-mode.json");
function atomic(file, data) {
  const tmp = file + "." + randomUUID();
  try {
    writeFileSync(tmp, JSON.stringify(data), {flag:"wx",mode:0o600});
    renameSync(tmp,file);
  } finally { try { unlinkSync(tmp); } catch {} }
}
export function mode(dir=home()) {
  try {
    const value = JSON.parse(readFileSync(settings(dir),"utf8"));
    return modes.includes(value) ? value : "off";
  } catch (e) { return e.code === "ENOENT" ? "assist" : "off"; }
}
export function setMode(body,dir=home(),demo=false) {
  if (!body || Object.keys(body).length !== 1 || !modes.includes(body.mode)) return false;
  if (!demo) { mkdirSync(dir,{recursive:true}); atomic(settings(dir),body.mode); }
  return true;
}

// One top-level session. Repeated errors must have the same tool, input and error,
// with no intervening success. Never infer approval from process exit or cost.
export function analyze(log) {
  const calls = new Map(), used = new Set(), passed = new Set(), failed = new Set();
  let last="", streak=0, repeats=0, errors=0, total=0, init, result, codex=false;
  function finish(name,args,err,output) {
    total++; used.add(name);
    const cmd = /^(Bash|PowerShell|shell)$/.test(name) ? args?.command?.trim?.() : "";
    if (checks.includes(cmd)) (err ? failed : passed).add(cmd);
    if (!err) { last=""; streak=0; return; }
    errors++;
    const key=hash(JSON.stringify([name,args,output]));
    streak=key===last ? streak+1 : 1;
    last=key;
    if(streak===3) repeats++;
  }
  for (const line of log.split("\n")) {
    if (!line.startsWith("{")) continue;
    let e;
    try { e=JSON.parse(line); } catch { continue; }
    if (!e || e.parent_tool_use_id) continue;
    if (e.type==="system" && e.subtype==="init") init=e;
    if (e.type==="result" && (e.usage || !result)) result=e;
    if (e.type==="turn.completed" && e.usage) { codex=true; result=e; }
    if (e.type==="item.completed" && e.item?.type==="command_execution") {
      finish("shell", {command:e.item.command}, e.item.exit_code!==0, e.item.aggregated_output);
    }
    if (!Array.isArray(e.message?.content)) continue;
    for (const b of e.message.content) {
      if (b?.type==="tool_use" && b.id) calls.set(b.id,b);
      if (b?.type==="tool_result" && calls.has(b.tool_use_id)) {
        const t=calls.get(b.tool_use_id);
        calls.delete(b.tool_use_id);
        finish(t.name,t.input,!!b.is_error,b.content);
      }
    }
  }
  let plainModel=null, plainTokens=null;
  if (!result?.usage) {
    for (const m of log.matchAll(/(?:^|\n)exec\n([^\n]*)\n[^\n]*?(succeeded|exited (-?\d+)) in /g))
      finish("shell", {command:m[1].replace(/ in \/[^\n]*$/,"")}, m[2]!=="succeeded" && m[3]!=="0", "");
    const used=/(?:^|\n)tokens used\s*\n\s*([\d,]{1,15})\s*(?:\n|$)/.exec(log);
    if (used) { plainTokens=count(Number(used[1].replace(/,/g,""))); plainModel=/(?:^|\n)model: ([\w.-]{1,70})\s*\n/.exec(log)?.[1] ?? null; }
  }
  const usage=result?.usage, cache=count(codex ? usage?.cached_input_tokens : usage?.cache_read_input_tokens);
  const input=count(usage?.input_tokens), output=count(usage?.output_tokens);
  const tokens=Number.isSafeInteger(usage?.input_tokens) && Number.isSafeInteger(usage?.output_tokens)
    ? input+output+(codex ? 0 : cache+count(usage.cache_creation_input_tokens)) : plainTokens;
  const tools=Array.isArray(init?.tools) ? init.tools : [];
  const cost=result?.total_cost_usd;
  return {model:clean(init?.model ?? plainModel), complete:!!result && !result.is_error, total, errors, repeats,
    tokens, cache, cost:Number.isFinite(cost) && cost>=0 ? cost : null,
    offered:optional.filter(t=>tools.includes(t)), used:optional.filter(t=>used.has(t)),
    passed:[...passed].filter(t=>!failed.has(t)), failed:[...failed]};
}

function history(dir,prune=false) {
  const root=join(dir,"efficiency-runs");
  const files=readdirSync(root).filter(f=>/^\d{13}-[a-f0-9]{24}\.json$/.test(f)).sort().reverse();
  const valid=files.filter(f=>Number(f.slice(0,13))>=Date.now()-30*86400000).slice(0,200);
  if(prune) {
    for(const f of files.slice(valid.length)) try { unlinkSync(join(root,f)); } catch {}
    return;
  }
  return valid.flatMap(f=>{
    try {
      const file=join(root,f);
      if(statSync(file).size>8192) return [];
      const r=JSON.parse(readFileSync(file,"utf8"));
      if(!repoOK(r.repo)||!kinds.includes(r.kind)||!["passed","failed","offered","used"].every(k=>Array.isArray(r[k])))return [];
      return [r];
    }catch { return []; }
  });
}

export function recordRun({repo,kind,model,logFile,ok=true,assisted=false,dir=home()}) {
  try {
    if(!repoOK(repo)||!kinds.includes(kind)||mode(dir)==="off")return false;
    const stat=statSync(logFile);
    if(!stat.isFile()||stat.size>8*1024*1024||stat.mtimeMs<Date.now()-30*86400000)return false;
    const r=analyze(readFileSync(logFile,"utf8"));
    if(!r.total && !r.complete && r.tokens===null)return false;
    const at=Math.floor(stat.mtimeMs), root=join(dir,"efficiency-runs");
    mkdirSync(root,{recursive:true});
    atomic(join(root,at+"-"+hash(logFile)+".json"),{...r,repo:repo.toLowerCase(),kind,at,
      model:r.model==="unknown"?clean(model):r.model,complete:ok && r.complete,assisted:!!assisted});
    history(dir,true);
    return true;
  } catch { return false; } // Metrics must never block completion or cause retries.
}

function learn(rows) {
  const recent=rows.slice(0,30);
  const facts=checks.filter(t=>recent.filter(r=>r.complete && r.passed.includes(t)).length>=3 &&
    !recent.some(r=>r.failed.includes(t))).slice(0,3);
  const unused=optional.filter(t=>rows.filter(r=>r.complete && r.offered.includes(t)).length>=10 &&
    !rows.some(r=>r.used.includes(t)));
  return {facts,unused};
}
export function hint(repo,kind,dir=home()) {
  if(!repoOK(repo)||!kinds.includes(kind)||mode(dir)!=="assist")return "";
  let facts=[], unused=[], stalled=false;
  try {
    const rows=history(dir).filter(r=>r.repo===repo.toLowerCase() && r.kind===kind);
    ({facts,unused}=learn(rows));
    stalled=rows.slice(0,5).some(r=>r.repeats>0);
  } catch {}
  // No extra prompt tokens for a cold start.
  if(!facts.length && !unused.length && !stalled) return "";
  const tip=facts.length ? " Previously successful checks here, only if required and permitted: "+facts.join(", ")+"." : "";
  const tools=unused.length ? " Load "+unused.join(", ")+" only when needed." : "";
  const loop=stalled ? " After repeated identical failures, change approach or report the blocker." : "";
  return "\n\nEfficiency (advisory only)."+tip+tools+loop+" Keep every required check.";
}

export function summary(dir=home()) {
  let rows=[];
  try { rows=history(dir); } catch {}
  const groups=new Map();
  for(const r of rows) {
    const key=r.repo+" "+r.kind;
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key).push(r);
  }
  const sum=(rs,key)=>rs.reduce((n,r)=>n+count(r[key]),0);
  const money=rs=>rs.reduce((n,r)=>n+(Number.isFinite(r.cost)?r.cost:0),0);
  const view=rs=>({runs:rs.length,completed:rs.filter(r=>r.complete).length,assisted:rs.filter(r=>r.assisted).length,
    metered:rs.filter(r=>Number.isFinite(r.tokens)).length,tokens:sum(rs,"tokens"),cache:sum(rs,"cache"),
    priced:rs.filter(r=>Number.isFinite(r.cost)).length,cost:money(rs),calls:sum(rs,"total"),errors:sum(rs,"errors"),loops:sum(rs,"repeats"),
    byModel:[...new Set(rs.map(r=>clean(r.model)))].map(model=>{
      const ms=rs.filter(r=>clean(r.model)===model);
      return {model,runs:ms.length,completed:ms.filter(r=>r.complete).length,tokens:sum(ms,"tokens"),
        metered:ms.filter(r=>Number.isFinite(r.tokens)).length,cost:money(ms),priced:ms.filter(r=>Number.isFinite(r.cost)).length};
    }).sort((a,b)=>b.tokens-a.tokens||b.runs-a.runs)});
  return {mode:mode(dir),runs:rows.length,at:rows[0]?.at,assisted:rows.filter(r=>r.assisted).length,
    metered:rows.filter(r=>Number.isFinite(r.tokens)).length,tokens:sum(rows,"tokens"),cache:sum(rows,"cache"),
    priced:rows.filter(r=>Number.isFinite(r.cost)).length,cost:rows.reduce((n,r)=>n+(Number.isFinite(r.cost)?r.cost:0),0),
    byModel:[...new Set(rows.map(r=>clean(r.model)))].map(model=>{
      const rs=rows.filter(r=>clean(r.model)===model);
      return {model,runs:rs.length,completed:rs.filter(r=>r.complete).length,
        tokens:sum(rs,"tokens"),metered:rs.filter(r=>Number.isFinite(r.tokens)).length};
    }),
    groups:[...groups.values()].map(rs=>({repo:rs[0].repo,kind:rs[0].kind,runs:rs.length,
      completed:rs.filter(r=>r.complete).length,calls:sum(rs,"total"),errors:sum(rs,"errors"),loops:sum(rs,"repeats"),
      models:[...new Set(rs.map(r=>clean(r.model)))],...learn(rs)})),
    views:{all:view(rows),review:view(rows.filter(r=>r.kind==="review")),build:view(rows.filter(r=>r.kind!=="review"))}};
}
