// One candidate per tick. Only the local controller supplies delivery code.
import {createHash} from "node:crypto";
import {mkdirSync,readdirSync,readFileSync,writeFileSync,renameSync,existsSync,unlinkSync,mkdtempSync} from "node:fs";
import {join} from "node:path";
import {projects,readRepo} from "../server/projects.mjs";
const hash=s=>createHash("sha256").update(s).digest("hex");
export function candidates(row,login,mode="draft"){
  if(row.partial)return [];
  return [
    ...row.prs.filter(p=>p.author===login&&!p.draft&&p.base===row.branch&&
      (p.decision==="CHANGES_REQUESTED"||p.ci==="red"||p.mergeable==="CONFLICTING")&&/^[a-f0-9]{40}$/.test(p.head))
      .map(p=>({kind:"pr",n:p.n,version:p.head})),
    ...row.assigned.filter(i=>!i.hold&&(i.author===login||mode==="build")&&Number.isFinite(Date.parse(i.updated)))
      .map(i=>({kind:"issue",n:i.n,version:i.updated}))
  ].filter(i=>Number.isSafeInteger(i.n)&&i.n>0).map(i=>({...i,repo:row.repo,branch:row.branch,...(mode==="build"?{mode}:{})}));
}
export function acceptable(patch,allowed){
  if(typeof patch!=="string"||patch.length>150000||!patch.startsWith("diff --git ")||patch.includes("\0"))return false;
  const files=patch.split(/^diff --git /m).slice(1);
  return files.length<=12&&files.every(f=>{
    const path=f.match(/^a\/([\w./-]+) b\/\1\r?\n/)?.[1];
    return path&&!path.split("/").some(x=>!x||x.startsWith("."))&&allowed(path)&&
      !/^(?:rename |copy |deleted file|old mode|new mode|new file mode (?!100644)|GIT binary)/m.test(f)&&
      f.includes("\n+++ b/"+path+"\n")&&f.includes("\n@@ ");
  });
}
export async function prepare({dir,login,enabled,claim,release,build,publish,inspect=readRepo,preview=false}){
  const lock=join(dir,"project-build.lock"),file=join(dir,"project-work.json");
  if(!enabled())return [];
  if(!preview){
    if(existsSync(lock)){
      const pid=Number(readFileSync(lock,"utf8"));
      if(!Number.isSafeInteger(pid)||pid<1)return [];
      try{process.kill(pid,0);return []}catch(e){if(e.code!=="ESRCH")return []}
      unlinkSync(lock);
    }
    writeFileSync(lock,String(process.pid),{flag:"wx"});
  }
  try{
    const state=existsSync(file)?JSON.parse(readFileSync(file,"utf8")):{};
    const queue=[];
    const active=(repo,mode,base)=>enabled()&&projects(dir).some(p=>p.repo===repo&&p.mode===mode&&p.base===base)&&(mode==="draft"||typeof publish==="function");
    const list=projects(dir).filter(x=>x.mode!=="monitor").sort((a,b)=>(state[a.repo]?.at||"").localeCompare(state[b.repo]?.at||""));
    for(const {repo,mode,base} of list){
      if(!active(repo,mode,base))continue;
      let row;
      try{row=await inspect(repo)}catch{continue}
      if(mode==="build"&&(!base||row.branch!==base))continue;
      for(const job of candidates(row,login,mode)){
        const key=hash(JSON.stringify(job)),root=join(dir,"project-patches",key);
        if(existsSync(join(root,"complete.json")))continue;
        if(existsSync(root)&&readdirSync(root).filter(x=>x.startsWith("attempt-")).length>=2)continue;
        if(preview){queue.push(job);continue}
        if(state[repo]?.key===key&&Date.now()-Date.parse(state[repo].at)<3600000)continue;
        if(!active(repo,mode,base)||!claim(job))continue;
        const report=(stage,detail)=>{
          state[repo]={key,n:job.n,kind:job.kind,at:new Date().toISOString(),stage,detail};
          writeFileSync(file+".tmp",JSON.stringify(state));renameSync(file+".tmp",file);
        };
        try{
          report("running",mode==="build"?"Building assigned work":"Preparing a local patch");
          mkdirSync(root,{recursive:true});
          const folder=mkdtempSync(join(root,"attempt-"));
          const current=async()=>active(repo,mode,base)&&candidates(await inspect(repo),login,mode).some(x=>hash(JSON.stringify(x))===key);
          if(!await current())throw Error();
          const result=await build(job,folder,current,detail=>report("running",detail));
          if(!await current())throw Error();
          if(result?.verified===true&&typeof result.writer==="string"&&typeof result.checker==="string"&&result.writer.trim()&&result.checker.trim()&&result.writer.trim().toLowerCase()!==result.checker.trim().toLowerCase()&&
            result.digest===hash(readFileSync(join(folder,"change.patch")))){
            if(mode==="build"&&job.kind==="issue"){
              report("running","Checking publication permissions");
              const pr=await publish(job,folder,result,current);
              if(!Number.isSafeInteger(pr)||pr<1)throw Error("Invalid delivery receipt");
              writeFileSync(join(root,"complete.json"),JSON.stringify({job,pr,digest:result.digest}),{flag:"wx"});
              report("PR opened","#"+pr+" · Waiting for review and checks");
            }else{
            writeFileSync(join(root,"complete.json"),JSON.stringify({...job,folder,...result}),{flag:"wx"});
            report("Local patch checked","Awaiting repository checks and publication permission");
          }
          }else report("Needs verification",result?.hold||"The independent check is incomplete. No PR opened.");
        }catch(e){report("Held",e?.safeReason||"Check source, claim, quota or evidence before retrying.")}
        finally{release(job)}
        return [job];
      }
    }
    return queue;
  }finally{if(!preview)unlinkSync(lock)}
}
