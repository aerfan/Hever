import {execFileSync} from "node:child_process";
import {assessDraft,githubDraftTransport} from "./draft-delivery.mjs";

const goodIssue = n => Number.isSafeInteger(n) && n > 0;
const login = s => typeof s === "string" && /^[a-z\d][a-z\d-]{0,38}$/i.test(s);
const sha = s => typeof s === "string" && /^[a-f\d]{40}$/.test(s);
const metadata = "url,state,isDraft,headRefOid,headRefName,baseRefName";
const fail = reason => { throw new Error(reason); };

function vetted(policy, request, io) {
  if (policy?.publication !== "review" || !goodIssue(policy?.issue) || request?.issue !== policy.issue || !login(policy?.owner))
    fail("review publication policy or approved issue is missing");
  if (!new RegExp("^fix/pitwall-review-" + policy.issue + "-[a-z0-9][a-z0-9-]{0,35}$").test(request.branch ?? ""))
    fail("candidate branch is outside the reserved review branch scope");
  const gate=assessDraft(policy,request,io.snapshot());
  if (!gate.ok) fail(gate.reason);
}
function issueAllowed(policy, io) {
  const issue=io.readIssue();
  if (issue?.state !== "OPEN" || !Array.isArray(issue.assignees) ||
      !issue.assignees.some(x=>String(x).toLowerCase()===policy.owner.toLowerCase()) ||
      !Array.isArray(issue.labels) || issue.labels.some(x=>/^(?:blocked|hold|wip|do not (?:merge|build))$/i.test(String(x).trim())))
    fail("issue is closed, blocked or no longer assigned to the approved owner");
}
function verify(request, pr) {
  const urlPrefix="https://github.com/"+request.repo+"/pull/";
  if (pr?.isDraft === true) fail("existing draft was left untouched");
  if (pr?.state !== "OPEN" || pr?.isDraft !== false || pr.headRefOid !== request.head ||
      pr.headRefName !== request.branch || pr.baseRefName !== request.base ||
      typeof pr.url !== "string" || !pr.url.startsWith(urlPrefix) || !/^\d+$/.test(pr.url.slice(urlPrefix.length)))
    fail("GitHub did not verify an open, ready PR and the exact head");
  return pr;
}
export function publishForReview(policy, request, io) {
  vetted(policy,request,io);
  issueAllowed(policy,io);
  const remote=io.remoteHead(), existing=io.findAny();
  if (remote && remote !== request.head) fail("remote review branch belongs to another head; nothing overwritten");
  if (existing) {
    if (remote !== request.head) fail("existing pull request no longer matches its remote branch");
    return verify(request,existing);
  }
  if (io.findLinkedOpen()) fail("another open PR already references the issue");
  if (!remote) io.push();
  if (io.remoteHead() !== request.head) fail("remote branch did not verify the exact head");
  vetted(policy,request,io);
  issueAllowed(policy,io);
  if (io.findLinkedOpen()) fail("another open PR already references the issue");
  return verify(request,io.createReady());
}

export function githubReviewTransport({policy,request,cwd}) {
  const core=githubDraftTransport({policy,request,cwd});
  if (!goodIssue(request.issue) || request.issue !== policy.issue || !sha(request.head))
    fail("issue identity or commit is not pinned");
  if (!request.body.includes("Part of #"+request.issue+".") ||
      /(?:^|\s)@[a-z\d]/i.test(request.body+"\n"+request.title) ||
      /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*(?:#|https?:)/i.test(request.body))
    fail("review body must link the issue without mentions or closing it");
  const run=args=>execFileSync("gh",args,{cwd,encoding:"utf8",timeout:45_000,maxBuffer:12*1024*1024,windowsHide:true,stdio:["ignore","pipe","pipe"]}).trim();
  const list=(args)=>JSON.parse(run(["pr","list","--repo",policy.repo,...args]));
  const issueTag=new RegExp("(?:#|/issues/)"+request.issue+"(?![0-9])","i");
  return {
    snapshot:core.snapshot,
    remoteHead:core.remoteHead,
    push:core.push,
    readIssue() {
      const r=JSON.parse(run(["issue","view",String(request.issue),"--repo",policy.repo,"--json","state,assignees,labels"]));
      return {state:r.state,assignees:r.assignees?.map(a=>a.login),labels:r.labels?.map(l=>l.name)};
    },
    findAny() {
      const xs=list(["--head",request.branch,"--state","all","--json",metadata,"--limit","2"]);
      if (!Array.isArray(xs) || xs.length>1) fail("multiple PRs already use the candidate branch");
      return xs[0]??null;
    },
    findLinkedOpen() {
      const xs=list(["--state","open","--limit","400","--json","number,title,body,headRefName,url"]);
      if (!Array.isArray(xs) || xs.length>=400) fail("could not rule out an existing PR; no PR opened");
      return xs.find(x=>x.headRefName!==request.branch && issueTag.test(String(x.title??"")+"\n"+String(x.body??"")))??null;
    },
    createReady() {
      const url=run(["pr","create","--repo",policy.repo,"--base",request.base,"--head",request.branch,"--title",request.title,"--body",request.body]);
      return JSON.parse(run(["pr","view",url,"--repo",policy.repo,"--json",metadata]));
    },
  };
}
