// Isolated POSIX setup. No real git, provider, scheduler or GitHub access.
import assert from "node:assert/strict";
import {mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {makeSetup} from "./setup.mjs";
import {loadRouteConfig} from "../core/config.mjs";
import {route} from "../core/route.mjs";
import {providerInvocation} from "../core/providers.mjs";

if (process.platform === "win32") process.exit(0);
const root = mkdtempSync(join(tmpdir(),"pitwall-setup-"));
const DATA = join(root,"data"), CODE = join(root,"repo","server"), checkout = join(root,"src");
for (const p of [DATA,CODE,join(root,"repo","builder"),join(checkout,".git")]) mkdirSync(p,{recursive:true});
process.env.PATH = root;
process.env.HOME = root;
process.env.PITWALL_DATA = DATA;
delete process.env.ANTHROPIC_API_KEY;
delete process.env.PITWALL_ROUTE_CONFIG;
const mock = (name,body) => writeFileSync(join(root,name),"#!/bin/sh\n"+body+"\n",{mode:0o755});
const load = f => JSON.parse(readFileSync(join(DATA,f),"utf8"));
const cfg = () => { try {return load("config.json");} catch {return {};} };
const setup = makeSetup({DATA,CODE,readConfig:cfg,onBrain:()=>{}});
const step = async (name,body={}) => (await setup.handle(name,body)).body;
const form = {repo:"owner/repo",assignee:"owner",checkout,model:"auto",command:["ignored"]};
try {
  mock("git",'echo https://github.com/owner/repo.git');
  mock("gh",`case "$1" in
    repo) echo '{"nameWithOwner":"owner/repo","viewerPermission":"WRITE"}';;
    api) echo owner;;
    *) echo ok;;
  esac`);
  mock("crontab",`if [ "$1" = "-l" ]; then
    if [ -f "$HOME/no-read" ]; then echo denied >&2; exit 1; fi
    /bin/cat "$HOME/jobs"
  else
    if [ -f "$HOME/no-write" ]; then exit 1; fi
    /bin/cat > "$HOME/jobs"
  fi`);
  const jobs = join(root,"jobs");
  writeFileSync(join(DATA,"config.json"),JSON.stringify({primaryRepo:"owner/primary"}));
  for(const action of ["enable","disable","watch","clone","save","dry","unwatch"])assert.equal((await setup.handle(action,form)).code,409);
  rmSync(join(DATA,"config.json"));
  writeFileSync(jobs,"# other jobs\n");
  writeFileSync(join(root,"repo","builder","tick.mjs"),'if(process.argv.includes("--dry")) console.log(JSON.stringify({wouldStart:{kind:"build",target:7},route:{hold:true,why:"waiting for room"}}))');
  assert.equal((await step("save",form)).ok,false);
  assert.equal((await step("watch",form)).ok,true);
  assert.equal(cfg().brain[2],"owner/repo");
  assert.equal((await step("watch",form)).ok,false);
  assert.equal((await step("unwatch")).ok,true);
  assert.equal(cfg().brain,undefined);
  mock("codex","exit 0");
  const result=await step("save",form);
  assert.equal(result.ok,true,JSON.stringify(result.errors));
  const b=load("builder.config.json");
  assert.equal(b.router,true);
  const config=loadRouteConfig(b.setupRoute);
  const choice=route({kind:"build",size:"critical"},{config,history:[]});
  assert.equal(choice.provider,"codex",choice.why);
  assert.equal(providerInvocation(config,choice,{runDir:DATA,cwd:checkout}).file,"codex");
  assert.equal((await step("dry")).dry.route.hold,true);
  writeFileSync(join(DATA,"route-settings.json"),"{}");
  assert.equal((await step("enable")).ok,false);
  mock("claude",`echo '{"loggedIn":true}'`);
  assert.equal((await step("save",form)).ok,true);
  assert.deepEqual(load("setup-providers.json").providers.map(p=>p.id),["codex","claude"]);
  rmSync(join(root,"codex"));
  assert.equal((await step("save",form)).ok,true);
  assert.equal(route({kind:"build",size:"critical"},{config:loadRouteConfig(b.setupRoute),history:[]}).provider,"claude");
  await step("dry");
  writeFileSync(join(root,"no-read"),"");
  assert.equal((await step("enable")).ok,false);
  assert.equal(readFileSync(jobs,"utf8"),"# other jobs\n");
  rmSync(join(root,"no-read"));
  assert.equal((await step("enable")).ok,true);
  assert.match(readFileSync(jobs,"utf8"),/pitwall-builder/);
  writeFileSync(join(root,"no-write"),"");
  assert.equal((await step("disable")).ok,false);
  assert.ok(cfg().brain);
  rmSync(join(root,"no-write"));
  assert.equal((await step("disable")).ok,true);
  assert.ok(readFileSync(jobs,"utf8").startsWith("# other jobs\n"));
  console.log("Setup, CLI discovery, watch, preview and cron checks passed");
} finally {rmSync(root,{recursive:true,force:true});}
