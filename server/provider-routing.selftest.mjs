// Provider choices stay local-config-only. Exercise the demo, server gate and page rendering without a live brain.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import * as demo from "./demo.mjs";

const initial = demo.state().providerRouting;
assert.ok(initial, "demo exposes provider routing");
assert.equal(initial.roles.reviewer.auto.hold, false, 'demo has working tool bindings for screen reviews');
assert.equal(initial.providers.length >= 2, true, "demo offers peer providers");
const roles = ["builder", "reviewer", "quick", "live"];
for (const role of roles) {
  assert.equal(initial.roles[role].pick, "auto");
  assert.equal(initial.roles[role].fallbackToAuto, false);
  assert.ok(initial.roles[role].auto, `${role} has an Auto preview`);
  assert.equal(Object.hasOwn(initial.roles[role].auto, "configDir"), false, "preview omits local paths");
  assert.equal(Object.hasOwn(initial.roles[role].auto, "tokenEnv"), false, "preview omits credential environment names");
}
const peer = initial.providers.find((p) => p.kind !== "claude");
assert.ok(peer);
const pick = `${peer.id}/${peer.models[0].id}`;
assert.equal(demo.act("set", ["route.roles.builder.pick", pick]).ok, true);
assert.equal(demo.state().providerRouting.roles.builder.pick, pick);
assert.equal(demo.act("set", ["route.roles.builder.fallbackToAuto", "on"]).ok, true);
assert.equal(demo.state().providerRouting.roles.builder.fallbackToAuto, true);
assert.equal(demo.act("set", ["route.roles.builder.pick", "missing/model"]).ok, false);
assert.equal(demo.act("set", ["route.providers.command", "node"]).ok, false);
for (const key of ["route.engine.minCapability", "route.providers.codex.checkedBy", "route.capability", "route.jobCost"]) assert.equal(demo.act("set", [key, "0"]).ok, false, `demo refuses ${key}`);
assert.equal(demo.state().providerRouting.roles.builder.pick, pick, "refusal keeps the saved selection");

const { validateRoleSetting } = await import("../core/provider-settings.mjs");
const server = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
const gate = server.slice(server.indexOf("const SET_KEYS ="), server.indexOf("// ---- logs:"));
const argsFor = runInNewContext(`${gate}\nargsFor`, {
  CFG: { setKeys: ["route.providers.command", "route.roles.builder.command", "providers.shell", "route.roles.builder.pick", "route.reviewMcpConfig"] },
  DEMO: true, demo, cache: { data: {} }, validateRoleSetting, loadRouteConfig: demo.routeConfig,
});
for (const role of roles) {
  assert.deepEqual(Array.from(argsFor("set", [`route.roles.${role}.pick`, pick])), [`route.roles.${role}.pick`, pick]);
  assert.ok(argsFor("set", [`route.roles.${role}.pick`, "auto"]));
  assert.ok(argsFor("set", [`route.roles.${role}.fallbackToAuto`, "off"]));
}
for (const [key, value] of [
  ["route.roles.builder.pick", "missing/model"], ["route.roles.builder.pick", `${peer.id}/missing`],
  ["route.roles.builder.fallbackToAuto", "maybe"], ["route.roles.merge.pick", "auto"],
  ["route.roles.builder.command", "node"], ["route.providers.command", "node"], ["providers.shell", "node"],
  ["rule.route.providers.command", "node"], ["route.roles", "auto"], ["route.roles.builder", "auto"],
  ["route.roles.builder.pick", "../../program"], ["route.otherBuilder.command", "node"],
  ["route.engine.minCapability", "0"], ["rule.route.providers.checkedBy", "x"], ["route.capability", "9"], ["route.jobCost", "1"], ["engine", "{}"],
  ["rule.reviewMcpConfig", "/tmp/server.json"], ["rule.reviewAllowedTools", "Bash"], ["rule.timeoutSeconds", "30"], ["route.reviewMcpConfig", "server.json"],
]) assert.equal(argsFor("set", [key, value]), null, `server refuses ${key}=${value}`);

const page = readFileSync(new URL("./index.html", import.meta.url), "utf8");
const fragment = page.slice(page.indexOf("// Provider routing:"), page.indexOf("function settings()"));
assert.ok(fragment.startsWith("// Provider routing:"), "page has provider routing renderer");
const nodes = new Map();
const element = (id) => { if (!nodes.has(id)) nodes.set(id, { html: "", hidden: false }); return nodes.get(id); };
const state = structuredClone(demo.state());
const ctx = {
  S: state, $: element, V: element, document: { activeElement: null },
  esc: (s) => String(s ?? "").replace(/[&<>\"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c])),
  when: (v) => String(v),
};
const [render, peerControl, hidesLimits] = runInNewContext(`${fragment}\n[providerRoutingView, peerControl, hidesLimits]`, ctx);
render();
assert.match(element("providerSettings").html, /Who does what/);
assert.equal((element("providerSettings").html.match(/<select /g) ?? []).length, 4);
assert.equal((element("providerSettings").html.match(/role="switch"/g) ?? []).length, 1, "fallback switch appears only for fixed picks");
assert.match(element("providerSettings").html, /Auto would choose/);
assert.match(element("providerSettings").html, /Tier [1-4]/);
assert.match(element("providerSummary").html, /Builder:/);
assert.equal(element("providerSummary").hidden, false);
state.providerRouting.providers[0].label = '<script>alert("provider")</script>';
render();
assert.ok(!element("providerSettings").html.includes('<script>alert("provider")</script>'), "provider labels are escaped");
state.providerRouting.roles.builder.pick = "removed/missing";
render();
assert.match(element("providerSettings").html, /Unavailable: removed · missing/);
state.providerRouting.roles.builder.pick = "auto";
render();
assert.equal((element("providerSettings").html.match(/role="switch"/g) ?? []).length, 0);
// Provider engine: why each job goes where, recent decisions, every provider compared; all escaped.
assert.match(element("providerSummary").html, /Examples for new jobs/);
assert.match(element("providerSummary").html, /Light fix/);
assert.match(element("providerSettings").html, /How Pitwall chooses models/);
assert.match(element("providerSettings").html, /Recent decisions \(4\)/);
assert.match(element("providerSettings").html, /checks it before it is pushed/);
assert.match(element("providerSettings").html, /<ul class="pcands"/);
state.providerRouting.decisions.recent[0].candidates = ['<img src=x onerror=alert(1)>'];
state.providerRouting.decisions.now[0].why = '<b onclick=x>why</b>';
render();
assert.ok(!element("providerSettings").html.includes("<img src=x") && !element("providerSummary").html.includes("<b onclick"), "decision text is escaped");
assert.equal(peerControl(), true, "a brain that offers roles hands control to the panel");
// A brain that routes by itself: readOnly shows its picks and reasons, offers no pickers, keeps the older controls.
const ro = structuredClone(demo.state().providerRouting); ro.readOnly = true; delete ro.roles.live;
state.providerRouting = ro; element("ladderCard").hidden = false;
render();
assert.equal((element("providerSettings").html.match(/<select /g) ?? []).length, 0, "read-only offers no role pickers");
assert.equal((element("providerSettings").html.match(/role="switch"/g) ?? []).length, 0);
assert.match(element("providerSettings").html, /selected automatically/);
assert.ok(!/Live:/.test(element("providerSummary").html) && /Builder:/.test(element("providerSummary").html), "only the roles the brain sent");
assert.equal(element("ladderCard").hidden, false, "read-only keeps the fallback ladder");
assert.equal(peerControl(), false, "read-only keeps the account and Codex controls");
// keepLimits: the pickers are offered and obeyed, and the brain's own limit controls stay on the page.
const kl = structuredClone(demo.state().providerRouting); kl.keepLimits = true;
state.providerRouting = kl; element("ladderCard").hidden = false; element("limitLine").hidden = false;
render();
assert.ok((element("providerSettings").html.match(/<select /g) ?? []).length > 0, "keepLimits still offers role pickers");
assert.equal(peerControl(), true);
assert.equal(hidesLimits(), false, "keepLimits keeps the account and Codex controls");
assert.equal(element("ladderCard").hidden, false, "keepLimits keeps the fallback ladder");
assert.equal(element("limitLine").hidden, false, "keepLimits keeps the limits line");
state.providerRouting = structuredClone(demo.state().providerRouting);
assert.equal(hidesLimits(), true, "without keepLimits the pickers replace the limit controls");
state.providerRouting = { readOnly: true, decisions: ro.decisions };
render();
assert.equal(element("providerSummary").hidden, false, "decisions alone show");
delete state.providerRouting;
render();
assert.equal(element("providerSettings").hidden, true, "old brains hide provider controls");
assert.equal(element("providerSummary").hidden, true);
demo.act("set", ["route.roles.builder.fallbackToAuto", "off"]);
demo.act("set", ["route.roles.builder.pick", "auto"]);
assert.equal(demo.act("set", ["route.roles.builder.fallbackToAuto", "on"]).ok, false, "fallback requires a fixed choice");
// Control acknowledgements reflect the post-action read, not a phone clock or an optimistic switch.
const controls = page.slice(page.indexOf("const PART ="), page.indexOf("const css ="));
const actions = page.slice(page.indexOf("let queue = Promise.resolve()"), page.indexOf("// ---- Up next and Do next"));
const accept = page.slice(page.indexOf("function accept(next)"), page.indexOf("// First load:"));
const messages = [];
const initialState = { control: { builder: { state: "paused", by: "meter", why: "account <100%>" }, reviews: { state: "paused", by: "user" } },
  builderDetail: { localWork: { providerLabel: "Codex", state: "running", target: "33", unsubmitted: true } },
  routing: { prefs: { review: { mode: "off" } } }, accounts: [{ key: "review" }] };
let answer, requestCount = 0;
const ui = { ...ctx, S: structuredClone(initialState), render: () => controlsUI.topControls(), AbortController, clearTimeout, setTimeout,
  toast: (text, kind) => messages.push([text, kind]), tidy: String, poll() {}, offline: false, lastOk: 0, notLive: () => false,
  fetch: async () => { requestCount++; return { ok: answer.http !== false, status: 403, json: async () => answer }; } };
const controlsUI = runInNewContext(controls + actions + accept + "\n({topControls,act,accept,pending:()=>pendingN})", ui);
controlsUI.topControls();
assert.match(element("controlNote").html, /Builder.*quota.*&lt;100%&gt;/i);
assert.match(element("controlNote").html, /reviews.*manually paused/i);
assert.match(element("controlNote").html, /review.*off/i);
assert.match(element("controlNote").html, /Local Codex.*33.*running/i);
assert.match(element("controlNote").html, /href="#accounts"/);
assert.equal(element("bResumeAll").hidden, false);
answer = { http: false, error: "bad origin" };
await controlsUI.act("resume", ["all"]);
assert.equal(messages.at(-1)[1], "bad");
assert.equal(ui.S.control.reviews.state, "paused");
assert.equal(controlsUI.pending(), 0);
const confirmed = structuredClone(initialState);
confirmed.extra = { at: "2025-12-12T00:00:00Z" }; // server clock behind phone
confirmed.control.reviews.state = "on";
confirmed.builderDetail.localWork.state = "review-patch-ready";
answer = { ok: true, output: "Everything is now on", state: confirmed };
await Promise.all([controlsUI.act("resume", ["all"]), controlsUI.act("resume", ["all"])]);
assert.equal(requestCount, 2, "duplicate tap sends no second request");
assert.equal(ui.S.control.reviews.state, "on");
assert.equal(element("bResumeAll").hidden, true, "meter-only pauses cannot be lifted here");
assert.match(messages.at(-1)[0], /Builder.*quota/i);
assert.doesNotMatch(messages.at(-1)[0], /everything is now on/i);
assert.match(element("controlNote").html, /ready.*not submitted/i);
controlsUI.accept({ ...initialState, extra: { at: "2025-12-11T00:00:00Z" } });
assert.equal(ui.S.control.reviews.state, "on", "a previous read cannot undo the confirmed state");
controlsUI.accept({ control: { builder: { state: "on" } }, extra: { at: "2025-12-12T00:00:01Z" } });
assert.equal(ui.S.control.builder.state, "on", "phone clock cannot block fresh server pushes");
answer = { ok: true, state: { ...initialState, stale: "no response" } };
await controlsUI.act("pause", ["all"]);
assert.equal(messages.at(-1)[1], "bad");
assert.equal(ui.S.control.builder.state, "on", "stale acknowledgements do not overwrite live state");
assert.equal(controlsUI.pending(), 0);
assert.match(page, /V\("limitDecisions"\).html = decisionsBlock/, "Limits shows decisions from the latest state");
assert.match(page, /localWork\(S\).*jobRow|jobRow\(j\).*localWork\(S\)/, "Running now does not mislabel local work as idle");
assert.match(page, /hidesLimits\(\) \? "" : .*step\("route.codex.weekCap"/, "keepLimits includes the Codex cap");
// A quota pause controls new starts; local work may still be running on the same target.
const current = structuredClone(initialState);
current.control.builder.light = true;
current.control.reviews.state = "on";
current.builder = { state: "paused", enabled: false, eligible: 3, pausedUntil: "12:30" };
current.builderDetail.job = { kind: "build", target: 33, account: "codex" };
ui.S = current;
ui.UI = { tzLabel: "UTC" };
ui.jobRow = j => "job " + j.target;
ui.plural = (n, noun) => n + " " + noun + "s";
const meters = page.slice(page.indexOf("function workMeter("),page.indexOf("function reviewTiming("));
const header = meters + page.slice(page.indexOf("const isPrWork ="), page.indexOf("function followStatus(")) + page.slice(page.indexOf("function progressNote("),page.indexOf("function followUp()")) + page.slice(page.indexOf("function projectInfo("), page.indexOf('V("bldQueue").html'));
const inspectBuilder = runInNewContext(controls + header + '\n}\n(() => {builder({}); return runningNow("builder")})', { ...ui, sent: new Map() });
const running = inspectBuilder();
assert.equal(running.length, 1, "job and localWork refer to one running job");
assert.match(element("bldState").html, /new starts paused/i);
assert.doesNotMatch(element("bldState").html, /light: no new builds/i);
assert.match(element("bldHead").textContent, /Local Codex #33: running, not submitted/);
assert.doesNotMatch(element("bldHead").textContent, /can be built|Idle|waiting for the Claude limit/);
assert.match(element("bldCtl").html, /new jobs/i);
assert.match(element("bldCtl").html, /data-do="stop:builder"/);
assert.match(element("bldJob").html, /job 33/);
controlsUI.topControls();
assert.match(element("allState").html, /Builder queue paused/);
assert.match(element("controlNote").html, /Builder queue: quota pause/);
delete current.builderDetail.job;
assert.equal(inspectBuilder().length, 1, "local-only activity keeps the stop confirmation");
current.builderDetail.localWork.state = "review-patch-ready";
assert.equal(inspectBuilder().length, 0, "ready is not running");
assert.match(element("bldHead").textContent, /ready for review/);
current.builderDetail.localWork.readyCount = 3;
current.builderDetail.localWork.providerLabel = "Codex";
inspectBuilder();
assert.match(element("bldHead").textContent, /3 patches ready for review, not submitted/);
current.builderDetail.localWork.state = "running";
inspectBuilder();
assert.match(element("bldHead").textContent, /running.*3 patches ready/);
delete current.builderDetail.localWork;
current.control.builder = { state: "on" };
assert.equal(inspectBuilder().length, 0);
assert.match(element("bldHead").textContent, /Idle/);
assert.equal(element("bldState").html, "");

const partial = structuredClone(demo.state().providerRouting);
delete partial.roles.live;
state.providerRouting = partial;
render();
assert.equal((element("providerSettings").html.match(/<select /g) ?? []).length, 3);
assert.doesNotMatch(element("providerSettings").html + element("providerSummary").html, /provider-live|Live:/);
const openPrs = runInNewContext(page.slice(page.indexOf("function prLine()"), page.indexOf("function overview(")) + "\nprLine", { ...ctx, ICON: { ok: "", warn: "" } });
state.prs = [{ decision: "APPROVED" }, { decision: "APPROVED", base: "main", ci: "green" }];
openPrs();
assert.doesNotMatch(element("prLine").innerHTML, /ready to merge/i);
assert.match(element("prLine").innerHTML, /1 with green CI/);
const skipped = runInNewContext(page.slice(page.indexOf("const SKG ="), page.indexOf("function skips(")) + "\nskRow", { ...ctx, isL: String });
assert.match(skipped({ issue: 42, actions: ["hide"] }), /aria-label="Hide issue 42"/);
const tab = runInNewContext(page.slice(page.indexOf("function reviews(x)"), page.indexOf("const isPrWork =")) + "\nreviews", {
  ...ctx, reviewSelector() {}, reviewRow: () => "", statePill: () => "", ctl: () => "", upNext() {}, dayKey: String, dayName: String, hm: String, prL: String, repoOf: String,
  S: { control: { reviews: { state: "on" } } },
});
tab({ verdicts: [{ t: 1, n: 21, posted: false, verdict: "LOOKS_GOOD", event: "SAVED" }, { t: 2, n: 22, posted: true, verdict: "BLOCKERS", event: "COMMENT" }] });
assert.match(element("verdicts").html, /looks good.*saved locally/i);
assert.match(element("verdicts").html, /blockers.*comment posted/i);
assert.doesNotMatch(element("verdicts").html, /approved|changes requested/i);
tab({ verdicts: [{ t: 3, n: 24, event: "SAVED", verdict: "APPROVE", posted: false, publication: "unverified" }] });
assert.match(element("verdicts").html, /github status not verified/i);
assert.doesNotMatch(element("verdicts").html, />approved</i);
tab({ verdicts: [{ t: 3, n: 23, event: "APPROVE" }] });
assert.match(element("verdicts").html, /approved/, "actual GitHub events remain visible");
const aggregate = runInNewContext(server.slice(server.indexOf("function stats("), server.indexOf("\n}", server.indexOf("function stats(")) + 2) + "\nstats", { localDay: (n) => new Date(n).toISOString().slice(0, 10) });
const day = new Date().toISOString();
assert.equal(aggregate([{ t: day, event: "SAVED", posted: false }, { t: day, event: "COMMENT", posted: true }], []).at(-1).comment, 1);
// Demo actions must not announce a job that did not start or keep a skipped PR in Up next.
assert.ok(demo.act("review", ["1257"]).ok);
assert.ok(demo.act("review-stop", ["1257"]).ok);
assert.ok(!demo.state().upNext.review.some(row => row.n === 1257));
assert.ok(demo.act("stop", ["builder"]).ok);
assert.doesNotMatch(demo.act("build", ["444"]).output, /building issue 444 now/i);
assert.equal(demo.state().builderDetail.job, null);
assert.equal(demo.state().upNext.build[0]?.n, 444);
console.log("provider routing selftest: ok (demo choices, server refusal, conditional controls and escaping)");

// Progress is a claim about a local worker, independent of GitHub readiness.
const progressUi = runInNewContext(meters + page.slice(page.indexOf("function progressNote("), page.indexOf("function followUp()")) + "\nprogressNote", {
  esc:ctx.esc, plural:ui.plural, notLive:()=>false, ago:()=>"now"
});
const line = progressUi({n:18,progress:{stage:"tested",passed:45,detail:"<script>unsafe</script>"}},true);
assert.match(line,/45 tests passed/);
assert.match(line,/&lt;script&gt;/);
assert.doesNotMatch(line,/<script>|approved|merged/);
assert.match(progressUi({progress:{stage:"repair",at:"2020-01-01T00:00:00Z"}}), /Last reported/);

// Resolve a manual review to one specific open PR and revision.
{
 const resolve = runInNewContext(page.slice(page.indexOf("function reviewTarget("), page.indexOf("function reviewSelector(")) + "\nreviewTarget");
 const row = repo => ({repo, n:12, head:"a".repeat(40), target:repo+"#12@"+"a".repeat(40)});
 const docs = row("example/docs"), app = row("example/app");
 const catalog = {repos:[docs.repo, app.repo], rows:[docs,app]};
 assert.equal(resolve(" #12 ", docs.repo, catalog), docs.target);
 assert.equal(resolve("https://github.com/example/app/pull/12#files","",catalog),app.target);
 assert.throws(()=>resolve("12","",catalog), /Multiple/);
 assert.throws(()=>resolve("13","",catalog), /eligible/);
 assert.throws(()=>resolve("https://github.com/example/app/pull/12",docs.repo,catalog), /differ/);
 assert.throws(()=>resolve("https://example.com/example/docs/pull/12","",catalog));
 assert.throws(()=>resolve("12","other/repo",catalog));
 assert.equal(resolve("12",""),"12");
 assert.equal(resolve("12","",{...catalog,rows:[docs]}),docs.target);
 assert.throws(()=>resolve("12","",{...catalog,rows:[{...docs,head:"b".repeat(40)}]}));
 assert.throws(()=>resolve("12","",{...catalog,rows:[{...docs,head:"bad",target:docs.repo+"#12@bad"}]}));
}

{
  const reviewsPage = page.split('id="p-reviews"')[1].split("</section>")[0];
  assert.match(reviewsPage, /id="revPr"[\s\S]*id="revUp"[\s\S]*id="revList"/, "Long queues must never push the manual review form off screen");
}

await import("../core/independent-check.selftest.mjs");

await import("../core/controller-policy.selftest.mjs");

await import("../core/review-message.selftest.mjs");

const {reviewHistory} = await import("./review-history.mjs");
const receipt = {repo:"docs", n:13, id:"123", head:"a".repeat(40), state:"CHANGES_REQUESTED", t:day};
const saved = {repo:"docs",n:13,head:receipt.head,posted:false,event:"SAVED",t:day};
const receipts = [receipt,receipt,{...receipt,id:"14",state:"PENDING"},{...receipt,id:"15",t:"invalid"}].map(x=>JSON.stringify(x));
const rows = reviewHistory([saved,{...saved,n:14}],["{",...receipts],()=>null);
assert.equal(rows.length,2);
assert.equal(aggregate(rows,[]).at(-1).changes,1);
assert.equal(rows.filter(v=>v.posted===false).length,1);
const urls={pr:"https://github.com/demo/{repo}/pull/{n}",issue:"https://github.com/demo/{repo}/issues/{n}",defaultRepo:"app"};
const activityLink=runInNewContext(page.slice(page.indexOf("function activityLinks("),page.indexOf("function activity(x)"))+"\nactivityLinks",{
  esc:ctx.esc, lk:(u,t)=>"["+t+"]("+u+")",linkTo:(tpl,repo,n)=>tpl.replace("{repo}",repo).replace("{n}",n)
});
const linked=(t,src)=>activityLink(t,src,urls,["demo/docs","demo/app"]);
assert.match(linked("review of docs 73 in docs","reviews"),/docs\/pull\/73/);
assert.match(linked("PR 82: tracked in #91","builder"),/app\/pull\/82.*app\/issues\/91/);
assert.match(linked("started build 51","builder"),/app\/issues\/51/);
assert.match(linked("issue #9","actions"),/issues\/9/);
assert.doesNotMatch(linked("run 15 min, 2026-12-13, #123abc <img>","builder"),/https:|<img>/);
