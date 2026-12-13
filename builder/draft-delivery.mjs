import { execFileSync } from "node:child_process";

const sha = x => typeof x === "string" && /^[0-9a-f]{40}$/.test(x);
const repoId = x => typeof x === "string" && /^[a-z0-9][a-z0-9-]*\/[a-z0-9][a-z0-9._-]*$/i.test(x);
const branchPart = "[a-z0-9][a-z0-9-]{0,70}";
const branchPrefixes = new Set(["pitwall/draft/", "fix/", "feat/", "docs/", "test/", "chore/", "refactor/"]);
const validPath = p => typeof p === "string" && /^[\w ./+-]{1,220}$/.test(p) && p.split("/").every(s => s && !s.startsWith("."));
const identity = x => typeof x?.provider === "string" && /^[a-z0-9._-]+$/i.test(x.provider) && typeof x?.model === "string" && /^[a-z0-9._/-]+$/i.test(x.model) ? `${x.provider}/${x.model}`.toLowerCase() : null;
const refuse = reason => ({ok:false,reason});

function scope(policy, request) {
  if (!repoId(policy?.repo) || policy.repo !== request?.repo || !branchPrefixes.has(policy?.prefix) ||
      !new RegExp(`^${branchPart}$`).test(policy?.base ?? "") || policy.base !== request.base)
    return refuse("repository or base is outside the trusted draft policy");
  if (!new RegExp(`^${policy.prefix}${branchPart}$`).test(request.branch ?? "")) return refuse("branch is not an authorised draft branch");
  if (!sha(request.head) || !sha(request.baseSha) || request.head === request.baseSha) return refuse("head or base commit is not pinned");
  if (!Array.isArray(policy.paths) || !policy.paths.length || policy.paths.some(p => !validPath(p))) return refuse("trusted changed paths are missing or invalid");
  return {ok:true};
}
export function assessDraft(policy, request, observed) {
  const initial = scope(policy, request);
  if (!initial.ok) return initial;
  if (observed?.repo !== policy.repo || observed?.visibility !== "PRIVATE") return refuse("private repository not verified");
  if (observed.remoteBase !== request.baseSha || !Array.isArray(observed.parents) || observed.parents.join(" ") !== request.baseSha) return refuse("base moved or draft is not a single commit on the pinned base");
  if (observed.localHead !== request.head) return refuse("local head differs from the candidate");
  if (observed.clean !== true) return refuse("checkout is not clean");
  if (!Array.isArray(observed.paths) || !observed.paths.length || observed.paths.some(p => !validPath(p) || !policy.paths.includes(p))) return refuse("changed paths are outside the trusted scope");
  if (request.checks?.head !== request.head || request.checks.passed !== true) return refuse("required checks did not pass for this head");
  const a = identity(request.codes), b = identity(request.review);
  const solo = policy.publication === "draft" && policy.allowSelfReview === true &&
    policy.requireIndependentReview !== true && request.review?.mode === "self" && a === b;
  if (!a || !b || (!solo && (request.review.mode === "self" || a === b || request.codes.model.toLowerCase() === request.review.model.toLowerCase()))) return refuse("distinct writer and review models were not recorded");
  if (request.review.head !== request.head || request.review.verdict !== "pass") return refuse("review did not pass for this head");
  return {ok:true};
}

export function publishDraft(policy, request, transport) {
  const gate = scope(policy,request);
  if (!gate.ok) throw new Error(gate.reason);
  const result = assessDraft(policy, request, transport.snapshot());
  if (!result.ok) throw new Error(result.reason);
  const prefix = `https://github.com/${request.repo}/pull/`;
  const verify = pr => {
    if (!pr || pr.isDraft !== true || pr.state !== "OPEN" || pr.headRefOid !== request.head ||
      pr.headRefName !== request.branch || pr.baseRefName !== request.base ||
      typeof pr.url !== "string" || !pr.url.startsWith(prefix) || !/^\d+$/.test(pr.url.slice(prefix.length))) throw new Error("GitHub did not verify the expected draft and exact head");
    return pr;
  };
  const original = transport.remoteHead();
  if (original && original !== request.head) throw new Error("remote draft branch belongs to a different head; nothing overwritten");
  if (original) {
    const existing = transport.find();
    if (existing) return verify(existing);
  } else transport.push();
  if (transport.remoteHead() !== request.head) throw new Error("remote branch did not confirm the exact head");
  const refreshed = assessDraft(policy, request, transport.snapshot());
  if (!refreshed.ok) throw new Error(refreshed.reason);
  return verify(transport.create());
}

const columns = "isDraft,state,headRefOid,headRefName,baseRefName,url";
export function githubDraftTransport({ policy, request, cwd }) {
  const gate = scope(policy,request);
  if (!gate.ok) throw new Error(gate.reason);
  const run = (name, args) => execFileSync(name,args,{cwd,encoding:"utf8",timeout:60000,maxBuffer:1024*1024,windowsHide:true,stdio:["ignore","pipe","pipe"]}).trim();
  const git = args => run("git",args);
  const gh = args => run("gh",args);
  const trusted = new Set([`https://github.com/${policy.repo}.git`,`https://github.com/${policy.repo}`,`git@github.com:${policy.repo}.git`,`git@github.com:${policy.repo}`]);
  if (![git(["remote","get-url","origin"]),git(["remote","get-url","--push","origin"])].every(x=>trusted.has(x))) throw new Error("origin does not match the trusted GitHub repository");
  const remote = ref => git(["ls-remote","--refs","origin",ref]).split(/\s+/)[0] || null;
  const view = target => JSON.parse(gh(["pr","view",target,"--repo",policy.repo,"--json",columns]));
  const title = String(request.title ?? "");
  const body = String(request.body ?? "");
  if (!title.trim() || title.startsWith("-") || title.length>120 || /[\0\r\n]/.test(title) || !body.trim() || body.length>8000 || /\0/.test(body)) throw new Error("draft title or body is invalid");
  return {
    snapshot() {
      const g = JSON.parse(gh(["repo","view",policy.repo,"--json","nameWithOwner,visibility"]));
      const [head,...parents] = git(["rev-list","--parents","-1","HEAD"]).split(/\s+/);
      return {repo:g.nameWithOwner,visibility:g.visibility,localHead:head,parents,remoteBase:remote(`refs/heads/${policy.base}`),
        paths:git(["diff","--no-renames","--name-only","-z",request.baseSha,request.head,"--"]).split("\0").filter(Boolean),clean:git(["status","--porcelain=v1"]) === ""};
    },
    remoteHead:()=>remote(`refs/heads/${request.branch}`),
    push:()=>git(["push","origin",`${request.head}:refs/heads/${request.branch}`]),
    find:()=>{const hit=JSON.parse(gh(["pr","list","--repo",policy.repo,"--head",request.branch,"--base",policy.base,"--state","open","--json",columns]));if(hit.length>1)throw new Error("multiple draft candidates; no new PR created");return hit[0]??null;},
    create:()=>{
      const url=gh(["pr","create","--repo",policy.repo,"--base",policy.base,"--head",request.branch,"--draft","--title",title,"--body",request.review?.mode === "self" ? "Self-reviewed by the writer. Independent review pending.\n\n"+body : body]);
      return view(url);
    }
  };
}
