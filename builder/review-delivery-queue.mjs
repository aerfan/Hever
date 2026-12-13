import {lstatSync,readFileSync,readdirSync,realpathSync,statSync,renameSync,writeFileSync} from "node:fs";
import {dirname,isAbsolute,join,relative,sep} from "node:path";
import {randomUUID} from "node:crypto";
import {githubReviewTransport,publishForReview} from "./review-delivery.mjs";

const hash = value => typeof value === "string" && /^[a-f\d]{40}$/.test(value);
const namePattern=/^([1-9]\d{0,8})\.json$/;
const limit=60*1024;
function localPath(root, path, directory=false) {
  const before=lstatSync(path);
  if (before.isSymbolicLink()) throw new Error("untrusted queue path");
  const actual=realpathSync(path);
  const rel=relative(root,actual);
  if (!rel || rel===".." || rel.startsWith(".."+sep) || isAbsolute(rel)) throw new Error("queue path leaves its root");
  const meta=statSync(actual);
  if (directory ? !meta.isDirectory() : !meta.isFile() || meta.size>limit) throw new Error("queue entry type or size is invalid");
  return actual;
}
const read=(root,p)=>JSON.parse(readFileSync(localPath(root,p),"utf8").replace(/^\uFEFF/,""));
function saveTrusted(root,file,out) {
  localPath(root,dirname(file),true);
  const temp=file+"."+randomUUID()+".tmp";
  writeFileSync(temp,JSON.stringify(out,null,2)+"\n",{flag:"wx",mode:0o600});
  renameSync(temp,file);
}
const message = e => String(e?.message??"could not verify").split(/\r?\n/)[0].slice(0,180);
export function runReviewDelivery({root,expectedRepo,operatorEnabled=false,mode="off",dryRun=false,at=Date.now(),
  publish=(policy,request,cwd)=>publishForReview(policy,request,githubReviewTransport({policy,request,cwd})),
}={}) {
  if (!operatorEnabled || dryRun || !["normal","local"].includes(mode) || !expectedRepo || typeof root!=="string" || !isAbsolute(root))
    return {status:"off"};
  let names;
  try {
    if (lstatSync(root).isSymbolicLink() || !statSync(root).isDirectory()) return {status:"off"};
    root=realpathSync(root);
    const cfg=read(root,join(root,"config.json"));
    if (cfg.enabled!==true || cfg.repo!==expectedRepo) return {status:"off"};
    names=readdirSync(localPath(root,join(root,"verified"),true)).filter(n=>namePattern.test(n)).sort((a,b)=>parseInt(a)-parseInt(b));
  } catch {return {status:"off"};}
  let firstHeld=null, attempts=0;
  for (const file of names) {
    if (attempts>=80) break;
    const issue=Number(file.match(namePattern)[1]), result=join(root,"results",file);
    let request;
    try {
      request=read(root,join(root,"verified",file));
      let prior=null;try {prior=read(root,result);} catch {}
      if (prior?.status==="opened-for-review" && prior.head===request.head) continue;
      if (prior?.status==="held" && prior.head===request.head && at-prior.at<10*60_000) continue;
      const age=at-Date.parse(request.verifiedAt??"");
      if (request.repo!==expectedRepo || request.issue!==issue || !hash(request.head) ||
          !Number.isFinite(age) || age < -60_000 || age > 12*3600_000 ||
          request.checks?.head!==request.head || request.checks.passed!==true ||
          request.review?.head!==request.head || request.review.verdict!=="pass")
        throw new Error("receipt is missing fresh checks or independent review at this head");
      const policy=read(root,join(root,"policies",file));
      if (policy.repo!==expectedRepo || policy.issue!==issue || policy.publication!=="review") throw new Error("approved review policy is missing");
      const checkout=localPath(root,join(root,"worktrees",issue+"-"+request.head.slice(0,12)),true);
      attempts++;
      const pr=publish(policy,request,checkout);
      if (pr?.isDraft!==false || pr.headRefOid!==request.head || typeof pr.url!=="string" ||
          !pr.url.startsWith("https://github.com/"+expectedRepo+"/pull/") ||
          !/^\d+$/.test(pr.url.split("/").at(-1))) throw new Error("publisher did not verify ready PR");
      const out={status:"opened-for-review",issue,head:request.head,url:pr.url,at};
      saveTrusted(root,result,out);
      return out;
    } catch (e) {
      const out={status:"held",issue,head:hash(request?.head)?request.head:null,reason:message(e),at};
      try {saveTrusted(root,result,out);} catch {}
      firstHeld??=out;
    }
  }
  return firstHeld??{status:"empty"};
}
