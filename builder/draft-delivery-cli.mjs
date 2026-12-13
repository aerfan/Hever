import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { assessDraft, githubDraftTransport, publishDraft } from "./draft-delivery.mjs";

const [policyFile, requestFile, checkout, execute, ...rest] = process.argv.slice(2);
if (!policyFile || !requestFile || !checkout || rest.length || (execute !== undefined && execute !== "--execute")) {
  console.error("Usage: node builder/draft-delivery-cli.mjs <trusted-policy.json> <trusted-receipt.json> <checkout> [--execute]");
  process.exit(2);
}
try {
  const policy = JSON.parse(readFileSync(resolve(policyFile),"utf8").replace(/^\uFEFF/,""));
  const request = JSON.parse(readFileSync(resolve(requestFile),"utf8").replace(/^\uFEFF/,""));
  const io = githubDraftTransport({policy,request,cwd:resolve(checkout)});
  if (execute !== "--execute") {
    const gate = assessDraft(policy,request,io.snapshot());
    console.log(JSON.stringify({...gate,mode:"read-only",repo:request.repo,head:request.head}));
    process.exitCode = gate.ok ? 0 : 1;
  } else {
    const pr = publishDraft(policy,request,io);
    console.log(JSON.stringify({ok:true,draft:pr.url,head:pr.headRefOid,mode:"draft-only"}));
  }
} catch(e) {
  console.error(String(e.message).split(/\r?\n/)[0].slice(0,240));
  process.exitCode = 1;
}
