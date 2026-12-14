// node builder/selftest.mjs: checks of the builder's GitHub reads, limit pause and settings. Calls no real GitHub and
// starts no claude job: `gh` is a fake (core/fakegh.cjs) that answers from a file. Exits 1 on any failure.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { fakeGh, rmDir, run, tempDir } from "../core/testkit.mjs";
import { otherInvocation, sizeFromLabels } from "../core/other-builder.mjs";
import { pidUp } from "./common.mjs";
import { NO_PUSH_HELPER, noPushEnv } from "./jobkit.mjs";
import { execFileSync, spawnSync } from "node:child_process";

const HERE = dirname(fileURLToPath(import.meta.url));
const TICK = join(HERE, "tick.mjs"), BRAIN = join(HERE, "brain.mjs");
const checks = [];
const check = (name, ok, got) => checks.push({ name, ok: Boolean(ok), got });
const root = tempDir("builder-selftest");
const data = join(root, "data");
mkdirSync(data, { recursive: true });
const cfgFile = join(root, "builder.config.json");
const writeCfg = (extra = {}) => writeFileSync(cfgFile, JSON.stringify({ repo: "o/r", assignee: "me", label: "builder", dataDir: data, ...extra }));
writeCfg();
const gh = fakeGh(root);
try { const lib = join(dirname(realpathSync(process.execPath)), "..", "lib"); for (const f of readdirSync(lib).filter((x) => /^libnode\./.test(x))) symlinkSync(join(lib, f), join(root, "bin", f)); } catch {}
const env = (more = {}) => gh.env({ PITWALL_DATA: join(root, "pitwall"), ...more });
const issue = (n, over = {}) => ({ number: n, title: `issue ${n}`, updatedAt: "2026-01-01T00:00:00Z", author: { login: "me" }, labels: { nodes: [{ name: "builder" }] }, ...over });
const page = (nodes, next = null) => ({ data: { repository: { issues: { pageInfo: { hasNextPage: Boolean(next), endCursor: next }, nodes } } } });

// ---- 1. issues come from one GraphQL query, not `gh issue list` (which would use GitHub search with both flags) ----
gh.setReply({ reply: { "api graphql": page([issue(5), issue(9)]), "pr list": [] } });
let r = run(TICK, ["--dry", "--config", cfgFile], env());
let plan = {}; try { plan = JSON.parse(r.out.slice(r.out.indexOf("{"))); } catch {}
let calls = gh.calls();
check("1 dry run: the lowest eligible issue is picked", plan.wouldStart?.target === "5" && plan.report?.length === 2, { code: r.code, out: r.out.slice(0, 300), err: r.err.slice(0, 300) });
check("2 no `issue list` call; the query filters by assignee and label", !calls.some((c) => c.startsWith("issue list")) && calls.some((c) => c.startsWith("api graphql") && c.includes("l[]=builder") && c.includes("a=me") && c.includes("filterBy")), calls);

gh.clearCalls();
gh.setReply({ reply: { "api graphql": page([issue(5)], "cur1"), "pr list": [] } });
// a second page: the fake answers every graphql call the same, so only check that the cursor is sent on call two
const calls2 = (() => { run(TICK, ["--dry", "--config", cfgFile], env({ })); return gh.calls().filter((c) => c.startsWith("api graphql")); })();
check("3 a full page asks for the next one with its cursor (and stops after 5 pages)", calls2.length === 5 && calls2[1].includes("c=cur1"), calls2.length);

writeCfg({ label: "" });
gh.clearCalls(); gh.setReply({ reply: { "api graphql": page([issue(7, { labels: { nodes: [] } })]), "pr list": [] } });
r = run(TICK, ["--dry", "--config", cfgFile], env());
check("4 no label in the config: the query sends none", !gh.calls().some((c) => c.includes("l[]=")), gh.calls());
writeCfg();

// ---- 2. a used-up GitHub limit pauses the tick instead of being swallowed per PR ----
writeFileSync(join(data, "state.json"), JSON.stringify({ repo: "o/r", prs: { 7: { title: "a", openedAt: "2026-01-01T00:00:00Z", handledAt: "2026-01-01T00:00:00Z" }, 8: { title: "b", openedAt: "2026-01-01T00:00:00Z", handledAt: "2026-01-01T00:00:00Z" } } }));
gh.clearCalls();
gh.setReply({ limit: ["pr view"], reply: { "api rate_limit": { resources: { graphql: { remaining: 0, reset: Math.floor(Date.now() / 1000) + 600 } } } } });
r = run(TICK, ["--config", cfgFile], env());
const limitFile = join(root, "pitwall", "gh-limit.json");
let lim = null; try { lim = JSON.parse(readFileSync(limitFile, "utf8")); } catch {}
const views = gh.calls().filter((c) => c.startsWith("pr view"));
check("5 a limit on the first PR read ends the tick cleanly: one call, no retry, no second PR", r.code === 0 && views.length === 1, { code: r.code, views, err: r.err.slice(0, 300) });
check("6 the pause is recorded for the builder", lim?.who === "builder" && lim.bucket === "graphql" && Date.parse(lim.until) > Date.now(), lim);
gh.clearCalls();
r = run(TICK, ["--config", cfgFile], env());
check("7 while paused the next tick calls GitHub not at all", r.code === 0 && gh.calls().length === 0, gh.calls());
const st = JSON.parse(readFileSync(join(data, "state.json"), "utf8"));
check("8 state is saved with the PRs still watched", st.prs?.[7] && st.prs?.[8] && st.ghLimitLogged, st);

// ---- 3. settings the panel saves reach the config ----
const bEnv = { ...process.env, BUILDER_CONFIG: cfgFile, PITWALL_DATA: join(root, "pitwall-brain") };
const out = JSON.parse(run(BRAIN, ["--json"], bEnv).out);
check("9 the brain offers a rules catalog with the caps", out.rules?.catalog?.length >= 6 && out.rules.values["builder.caps.jobMinutes.build"] === 90 && out.rules.catalog.every((x) => x.key && x.section), out.rules);
let s = run(BRAIN, ["set", "rule.builder.caps.jobMinutes.build", "30"], bEnv);
const saved = JSON.parse(readFileSync(join(data, "settings.json"), "utf8"));
check("10 set saves to settings.json", s.code === 0 && saved.caps?.jobMinutes?.build === 30, { s, saved });
s = run(BRAIN, ["set", "rule.builder.caps.quietDeadMinutes", "25"], bEnv);
const out2 = JSON.parse(run(BRAIN, ["--json"], bEnv).out);
check("11 the saved values show again and the other cap is kept", out2.rules.values["builder.caps.jobMinutes.build"] === 30 && out2.rules.values["builder.caps.quietDeadMinutes"] === 25 && out2.rules.values["builder.caps.jobMinutes.fix"] === 45, out2.rules.values);
check("12 a bad value or an unknown key is refused", run(BRAIN, ["set", "rule.builder.caps.startsPer24h", "0"], bEnv).code === 1 && run(BRAIN, ["set", "rule.builder.model", "opus"], bEnv).code === 1 && run(BRAIN, ["set", "rule.builder.caps.startsPer24h", "abc"], bEnv).code === 1);
{
  const g1 = run(BRAIN, ["tell", "41", "Only change the wording, keep the table."], bEnv);
  const gOut = JSON.parse(run(BRAIN, ["--json"], bEnv).out).builder?.guides?.["41"];
  const g2 = run(BRAIN, ["untell", "41"], bEnv);
  const gGone = JSON.parse(run(BRAIN, ["--json"], bEnv).out).builder?.guides?.["41"];
  check("12r1 guidance is saved per issue, shown to the panel, and removed again", g1.code === 0 && gOut?.text === "Only change the wording, keep the table." && g2.code === 0 && gGone === undefined, { g1, gOut, g2 });
  gh.clearCalls(); gh.setReply({ reply: { "issue comment": "https://github.com/o/r/issues/42#issuecomment-1" } });
  const rp = run(BRAIN, ["reply", "42", "Use option 2 and skip the table."], { ...env({ BUILDER_CONFIG: cfgFile }), PITWALL_DATA: join(root, "pitwall-brain") });
  const ap = run(BRAIN, ["approve", "43"], { ...env({ BUILDER_CONFIG: cfgFile }), PITWALL_DATA: join(root, "pitwall-brain") });
  const ctlNow = JSON.parse(readFileSync(join(data, "control.json"), "utf8"));
  check("12r2 reply and approve post on the issue as you and put it first", rp.code === 0 && ap.code === 0 && gh.calls().some((c) => c.includes("issue comment 42") && c.includes("Use option 2")) && gh.calls().some((c) => c.includes("issue comment 43") && c.includes("approved")) && [42, 43].every((n) => ctlNow.buildFirst.includes(n)), { rp, ap, calls: gh.calls() });
  const stFile = join(data, "state.json"), keep = readFileSync(stFile, "utf8"), stNow = JSON.parse(keep);
  writeFileSync(stFile, JSON.stringify({ ...stNow, issues: { ...(stNow.issues ?? {}), 44: { status: "answered", at: new Date().toISOString(), note: "Posted a plan for approval." } } }));
  const bOut = JSON.parse(run(BRAIN, ["--json"], bEnv).out), card = (bOut.builderInbox?.asks ?? []).find((c) => c.n === 44);
  check("12r3b an issue that asks you is not a Needs you card on Home", !(bOut.needsYou ?? []).some((c) => /Issue 44/.test(c.text ?? "")));
  writeFileSync(stFile, keep);
  check("12r3 an issue that asks you is in the builder inbox with Approve, Reply and Open issue", card && card.actions.map((a) => a.label).join() === "Approve,Reply,Open issue" && card.actions[1].input?.title && card.actions[0].confirm, card);
  writeFileSync(join(data, "control.json"), JSON.stringify({ ...ctlNow, buildFirst: [] }));
}
{
  const { inClaudeDir } = await import("./common.mjs");
  const { homedir } = await import("node:os");
  check("12r4 a data folder inside ~/.claude sends run folders elsewhere", inClaudeDir(join(homedir(), ".claude", "control-panel")) && !inClaudeDir(join(homedir(), ".claude-other")) && !inClaudeDir(root));
}
{
  const git = (d, ...a) => execFileSync("git", ["-C", d, ...a], { encoding: "utf8", stdio: "pipe" }).trim();
  const mine = join(root, "mine"), work = join(root, "work");
  mkdirSync(mine); git(mine, "init", "-q", "-b", "design"); git(mine, "config", "user.email", "t@t"); git(mine, "config", "user.name", "t");
  writeFileSync(join(mine, "a.md"), "one\n"); git(mine, "add", "."); git(mine, "commit", "-qm", "start");
  execFileSync("git", ["clone", "-q", mine, work]); git(work, "config", "user.email", "t@t"); git(work, "config", "user.name", "t");
  git(work, "checkout", "-qb", "hever/fixes"); writeFileSync(join(work, "b.md"), "fix\n"); git(work, "add", "."); git(work, "commit", "-qm", "Fix b. Fixes #5");
  const cfg2 = join(root, "collect.json"); writeFileSync(cfg2, JSON.stringify({ ...JSON.parse(readFileSync(cfgFile, "utf8")), checkout: work, collect: { enabled: true, branch: "hever/fixes", base: "design", repoDir: mine } }));
  const env2 = { ...process.env, BUILDER_CONFIG: cfg2, PITWALL_DATA: join(root, "pitwall-brain") };
  writeFileSync(join(mine, "local.txt"), "mine\n");
  const add = run(BRAIN, ["collect-add"], env2);
  check("12c1 Add to my branch merges the collected fixes into the base, pushes nothing, and keeps uncommitted files", add.code === 0 && existsSync(join(mine, "b.md")) && readFileSync(join(mine, "local.txt"), "utf8") === "mine\n" && git(mine, "rev-parse", "--abbrev-ref", "HEAD") === "design", add);
  {
    const { replayCollected } = await import("./common.mjs");
    const r = join(root, "replay"); mkdirSync(r); git(r, "init", "-q", "-b", "design"); git(r, "config", "user.email", "t@t"); git(r, "config", "user.name", "t");
    writeFileSync(join(r, "a.md"), "top\nmid\nend\n"); writeFileSync(join(r, "c.md"), "c\n"); git(r, "add", "."); git(r, "commit", "-qm", "base");
    git(r, "checkout", "-qb", "hever/fixes");
    writeFileSync(join(r, "a.md"), "TOP fix\nmid\nend\n"); git(r, "commit", "-qam", "clash"); const clash = git(r, "rev-parse", "HEAD");
    writeFileSync(join(r, "b.md"), "new\n"); git(r, "add", "."); git(r, "commit", "-qm", "clean"); const clean = git(r, "rev-parse", "HEAD");
    writeFileSync(join(r, "c.md"), "c2\n"); git(r, "commit", "-qam", "same"); const same = git(r, "rev-parse", "HEAD");
    git(r, "checkout", "-q", "design"); writeFileSync(join(r, "a.md"), "TOP other\nmid\nend\n"); writeFileSync(join(r, "c.md"), "c2\n"); git(r, "commit", "-qam", "design moved");
    const g = (a) => git(r, ...a);
    git(r, "checkout", "-q", "hever/fixes"); try { git(r, "merge", "--no-edit", "-q", "design"); } catch {}
    const out = replayCollected(g, "hever/fixes", "design", [{ kind: "build", target: 1, commit: clash }, { kind: "build", target: 2, commit: clean }, { kind: "build", target: 3, commit: same }]);
    check("12c3 when design moves, the fixes branch is rebuilt on it, even from a merge left half done: a clean fix is kept, a fix already in design is dropped, a clashing fix is dropped to be redone", out.kept.map((c) => c.target).join() === "2" && out.already.map((c) => c.target).join() === "3" && out.gone.map((c) => c.target).join() === "1" && existsSync(join(r, "b.md")) && git(r, "status", "--porcelain") === "" && git(r, "rev-parse", "--abbrev-ref", "HEAD") === "hever/fixes", { out, status: git(r, "status", "--porcelain") });
  }
  git(mine, "checkout", "-qb", "other");
  const off = run(BRAIN, ["collect-add"], env2);
  check("12c2 it refuses when your folder is on another branch", off.code === 1 && /not design/.test(off.out), off);
}
// 12b: the CI trigger settings (choice and text): saved under ci.trigger, bad values refused, off by default.
const ciVals = () => JSON.parse(run(BRAIN, ["--json"], bEnv).out).rules.values;
const ciDefault = ciVals()["builder.ci.trigger.method"];
const ciSet = [["method", "comment"], ["comment", "jenkins rebuild"], ["url", "https://ci.example/job/x/build?pr={pr}&sha={sha}"], ["waitMinutes", "15"]].map(([k, v]) => run(BRAIN, ["set", `rule.builder.ci.trigger.${k}`, v], bEnv).code);
const ciNow = ciVals();
const ciBad = [["method", "always"], ["url", "javascript:alert(1)"], ["comment", "two\nlines"], ["waitMinutes", "0"]].map(([k, v]) => run(BRAIN, ["set", `rule.builder.ci.trigger.${k}`, v], bEnv).code);
check("12b CI trigger: off by default, choice and text saved, bad values refused", ciDefault === "off" && ciSet.every((c) => c === 0) && ciNow["builder.ci.trigger.method"] === "comment" && ciNow["builder.ci.trigger.comment"] === "jenkins rebuild" && /\{pr\}/.test(ciNow["builder.ci.trigger.url"]) && ciNow["builder.ci.trigger.waitMinutes"] === 15 && ciBad.every((c) => c === 1), { ciDefault, ciSet, ciNow, ciBad });
// 12c: the 2.10 methods. The method row is a dropdown with every method; each method's own row shows only for it
// (showWhen); the command is readOnly and never set from the panel, not even through settings.json.
const cat = JSON.parse(run(BRAIN, ["--json"], bEnv).out).rules.catalog, row = (k) => cat.find((r) => r.key === "builder.ci.trigger." + k);
check("12c method row: a dropdown with every method, Off first", row("method").dropdown === true && row("method").choices.join() === "off,comment,actions,url,empty,reopen,command" && row("method").default === "off", row("method"));
check("12d each method's row shows only for it, the wait for every method but Off", row("comment").showWhen.is.join() === "comment" && row("workflow").showWhen.is.join() === "actions" && row("url").showWhen.is.join() === "url" && row("command").showWhen.is.join() === "command" && !row("waitMinutes").showWhen.is.includes("off") && row("waitMinutes").showWhen.is.length === 6 && cat.filter((r) => r.showWhen).every((r) => r.showWhen.key === "builder.ci.trigger.method"), cat.filter((r) => r.showWhen).map((r) => [r.key, r.showWhen]));
const cmdSet = run(BRAIN, ["set", "rule.builder.ci.trigger.command", "calc.exe"], bEnv), wfSet = run(BRAIN, ["set", "rule.builder.ci.trigger.workflow", "ci.yml"], bEnv), acts = run(BRAIN, ["set", "rule.builder.ci.trigger.method", "actions"], bEnv);
check("12e the command is readOnly: set refused, the workflow and new methods saved", row("command").readOnly === true && cmdSet.code === 1 && /never from the panel/.test(cmdSet.out) && wfSet.code === 0 && acts.code === 0 && !JSON.stringify(JSON.parse(readFileSync(join(data, "settings.json"), "utf8"))).includes("calc"), { cmdSet, wfSet: wfSet.code, acts: acts.code });
writeCfg({ ci: { trigger: { method: "rerun", command: ["node", "ok.mjs", "{pr}"] } } });
const keepS = readFileSync(join(data, "settings.json"), "utf8");
writeFileSync(join(data, "settings.json"), JSON.stringify({ ci: { trigger: { method: "command", command: ["calc.exe"], commandTimeoutSec: 9999 } } }));
const inj = JSON.parse(run(BRAIN, ["--json"], bEnv).out).rules.values;
check("12f settings.json can't set the command: the config file's command shows, read-only", inj["builder.ci.trigger.command"] === "node ok.mjs {pr}" && inj["builder.ci.trigger.method"] === "command", inj);
writeFileSync(join(data, "settings.json"), JSON.stringify({}));
check("12g 2.8's \"rerun\" reads as GitHub Actions", JSON.parse(run(BRAIN, ["--json"], bEnv).out).rules.values["builder.ci.trigger.method"] === "actions");
writeFileSync(join(data, "settings.json"), keepS); writeCfg();
// 12h: a comment that only starts CI (the trigger phrase, or a bare /check, /retest, /azp run) is not a new comment
// asking for work: the builder posts it itself (found live: its own /check queued a fix job on 25 PRs).
const ciPr = (body) => {
  writeCfg({ ci: { trigger: { method: "comment", comment: "jenkins rebuild" } } });
  writeFileSync(join(data, "state.json"), JSON.stringify({ repo: "o/r", prs: { 9: { title: "pr 9", openedAt: "2026-01-01T00:00:00Z", handledAt: "2026-01-01T00:00:00Z" } } }));
  const sha = "d".repeat(40);
  gh.setReply({ reply: {
    "api graphql": { data: { repository: { issues: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] }, pullRequest: { reviewThreads: { nodes: [] } } } } },
    "pr list": [],
    "pr view": { number: 9, title: "pr 9", state: "OPEN", isDraft: false, headRefOid: sha, headRefName: "feat/x", reviewDecision: "REVIEW_REQUIRED", mergeable: "MERGEABLE", reviews: [], statusCheckRollup: [],
      comments: [{ author: { login: "me" }, body, createdAt: "2026-02-01T00:00:00Z" }] },
    "api --paginate repos/o/r/commits": JSON.stringify({ name: "build", status: "COMPLETED", conclusion: "success", url: "https://ci/x", slug: "jenkins", startedAt: "2026-02-01T00:00:00Z", completedAt: "2026-02-01T00:01:00Z" }) + "\n",
    "api repos/o/r/commits": "",
  } });
  const r9 = run(TICK, ["--dry", "--config", cfgFile], env({ PITWALL_DATA: join(root, "pitwall-12h") })); // no GitHub-limit pause from test 6
  let p9 = {}; try { p9 = JSON.parse(r9.out.slice(r9.out.indexOf("{"))); } catch {}
  return { fix: p9.wouldStart?.kind === "fix" && p9.wouldStart?.target === "9", need: p9.report?.find((x) => x.pr === 9)?.need ?? null, err: r9.err.slice(0, 300) };
};
const ciQuiet = ["/check", "/azp run", "jenkins rebuild"].map(ciPr), ciAsk = ciPr("please rename the helper");
check("12h a CI trigger comment (/check, /azp run, the configured phrase) is not a new comment; a real ask still is", ciQuiet.every((x) => !x.fix && !/new comment/.test(x.need ?? "")) && ciAsk.fix && /new comment/.test(ciAsk.need ?? ""), { ciQuiet, ciAsk });
writeCfg();
check("13 settings.json cannot change anything outside caps", (writeFileSync(join(data, "settings.json"), JSON.stringify({ claudeCommand: "evil", caps: { startsPer24h: 7 } })), JSON.parse(run(BRAIN, ["--json"], bEnv).out).rules.values["builder.caps.startsPer24h"] === 7));

const d = run(BRAIN, ["defaults"], bEnv), after = JSON.parse(run(BRAIN, ["--json"], bEnv).out), keep = JSON.parse(readFileSync(join(data, "settings.json"), "utf8"));
check("13b defaults puts every cap back, keeps a copy and the file's other content", d.code === 0 && after.rules.reset === true && after.rules.values["builder.caps.startsPer24h"] === 20 && keep.claudeCommand === "evil" && readdirSync(data).some((x) => x.startsWith("settings.json.bak-")));

const stateKeep = readFileSync(join(data, "state.json"), "utf8"), qLog = join(root, "queue-job.log"), qWait = "20 job starts in 24 h (cap 20): starting nothing";
writeFileSync(qLog, "Building issue 43\n");
const qState = (extra = {}) => writeFileSync(join(data, "state.json"), JSON.stringify({ repo: "o/r", waiting: qWait, lastReport: [
  { issue: 41, title: "first pick", pick: true, reason: "eligible" }, { issue: 42, title: "blocked one", pick: false, reason: "labelled as blocked" },
  { issue: 43, title: "second pick", pick: true, reason: "eligible" }, { pr: 9, need: "nothing to do" }], ...extra }));
const qCtl = (c) => writeFileSync(join(data, "control.json"), JSON.stringify(c));
const qCtlNow = () => JSON.parse(readFileSync(join(data, "control.json"), "utf8"));
const qJson = () => JSON.parse(run(BRAIN, ["--json"], bEnv).out);
const qJob = { pid: process.pid, kind: "build", target: "43", title: "second pick", builder: "cli", log: qLog, runDir: root, startedAt: new Date().toISOString() };
qState(); qCtl({ state: "on", buildFirst: [43, 77], holdKeep: { 5: "abc" } });
let q = qJson();
check("Q1 Next in line: the last check's picks, in its order, as build rows", q.builderDetail?.queue?.map((x) => `${x.kind}:${x.target}:${x.title}`).join() === "build:41:first pick,build:43:second pick" && q.builderDetail.queue.every((x) => typeof x.target === "string" && x.why), q.builderDetail?.queue);
check("Q2 the issues it won't build now carry issue, title, reason and the waiting group; PR rows stay out", JSON.stringify(q.builderDetail?.skipped) === JSON.stringify([{ issue: 42, title: "blocked one", reason: "labelled as blocked", group: "waiting" }]), q.builderDetail?.skipped);
check("Q3 Up next lists your picks in your order with the title from the last check; a pick the last check did not list won't start and is stuck", JSON.stringify(q.upNext) === JSON.stringify({ build: [{ n: 43, title: "second pick", why: qWait, stuck: false }, { n: 77, title: "", why: "Won't start: not an open issue assigned to me with the label \"builder\" at the last check.", stuck: true }] }), q.upNext);
qState({ waiting: null, job: qJob }); qCtl({ state: "on", buildFirst: [43, 41, 42] });
q = qJson();
const qPick = (n) => q.upNext?.build?.find((x) => x.n === n);
check("Q4 while a build runs: its issue leaves Next in line and reads Running now, a pick waits for it, a skipped pick is stuck with its reason", q.builderDetail?.queue?.map((x) => x.target).join() === "41" && qPick(43)?.why === "Running now." && qPick(41)?.why === "Waits for the job running now (build, issue 43)." && qPick(41)?.stuck === false && qPick(42)?.why === "Won't start: labelled as blocked." && qPick(42)?.stuck === true, { queue: q.builderDetail?.queue, upNext: q.upNext });
qState({ waiting: null }); qCtl({ state: "paused", buildFirst: [41] });
const qPaused = qJson().upNext?.build?.[0];
qCtl({ state: "on", buildFirst: [41] });
const qFree = qJson().upNext?.build?.[0];
check("Q4b a paused builder: a pick starts after you resume it; on, idle and with no wait line, it starts on the next tick", qPaused?.why === "The builder is paused; it starts after you resume it." && qPaused.stuck === false && qFree?.why === "Starts on the next tick." && qFree.stuck === false, { qPaused, qFree });
qState(); qCtl({ state: "on", buildFirst: [43, 77] });
const qDo1 = run(BRAIN, ["build", "41"], bEnv), qDo1List = qCtlNow().buildFirst?.join(), qDo2 = run(BRAIN, ["build", "77"], bEnv);
check("Q4c Do next (build <n>) puts the issue first, and a pick already in the list moves to the front once", qDo1.code === 0 && qDo1List === "41,43,77" && qDo2.code === 0 && qCtlNow().buildFirst?.join() === "77,41,43" && qJson().upNext?.build?.map((x) => x.n).join() === "77,41,43", { qDo1List, now: qCtlNow() });
qState({ lastReport: [{ issue: 50, title: "skipped one", pick: false, reason: "skipped: x\nmore." }, { issue: 51, title: "failed one", pick: false, reason: "failed 2 times; waits for an issue update" }, { issue: 52, title: "built one", pick: false, reason: "built as PR 7" }, { issue: 53, title: "stranger", pick: false, reason: "opened by bob, who is not the owner or in trustedAuthors" }] });
qCtl({ state: "on", buildFirst: [50, 51, 52, 53] });
const qOv = qJson().upNext?.build ?? [];
check("Q4d a skip your pick overrides is not stuck and says so on one line; built as a PR or opened by a stranger is stuck", qOv.length === 4 && qOv[0].stuck === false && qOv[0].why === "Your pick overrides the last check's skip (skipped: x more); the next check looks again." && qOv[1].stuck === false && /^Your pick overrides/.test(qOv[1].why) && qOv[2].stuck === true && qOv[2].why === "Won't start: built as PR 7." && qOv[3].stuck === true && /^Won't start: opened by bob/.test(qOv[3].why), qOv);
qState(); qCtl({ state: "on", buildFirst: [43, 77], holdKeep: { 5: "abc" } });
const qSet =run(BRAIN, ["order", "build", "43,41,77"], bEnv), qAfter = qCtlNow();
check("Q5 order build rewrites your picks: queued issues and picks with no row are kept, the rest of control.json too", qSet.code === 0 && qAfter.buildFirst?.join() === "43,41,77" && qAfter.state === "on" && qAfter.holdKeep?.["5"] === "abc" && qJson().upNext?.build?.map((x) => x.n).join() === "43,41,77", { qSet, qAfter });
const qRefused = [["build", "41,99"], ["build", "9"], ["build", "41,9"], ["review", "41"], ["build"], ["build", "41,x"], ["build", "41,41"], ["build", Array.from({ length: 51 }, (_, i) => i + 1).join(",")], ["build", "41", "43"], ["build", "none", "41"], ["build", "none,41"], ["build", "0"], ["build", "041"], ["build", ",41"], ["build", "41,"], ["build", "1234567"], ["build", "-41"], ["build", "41;77"], []].map((args) => {
  const before = readFileSync(join(data, "control.json"), "utf8"), res = run(BRAIN, ["order", ...args], bEnv);
  return { args: args.join(" ").slice(0, 40), code: res.code, same: readFileSync(join(data, "control.json"), "utf8") === before, out: res.out.trim().slice(0, 120) };
});
check("Q6 order refuses a number not queued (a PR row's number too), review, a missing or bad list, a leading zero, a repeat, more than 50, extra words; control.json stays as it was", qRefused.every((x) => x.code === 1 && x.same) && /99/.test(qRefused[0].out) && /\b9\b/.test(qRefused[1].out), qRefused);
const qBlocked = run(BRAIN, ["order", "build", "42,43"], bEnv), qB = qJson().upNext?.build;
check("Q6b order build takes an assigned issue the builder skips, and Up next shows it stuck with the reason", qBlocked.code === 0 && qCtlNow().buildFirst?.join() === "42,43" && qB?.[0]?.stuck === true && /labelled as blocked/.test(qB[0].why) && qB[1]?.stuck === false, { qBlocked, qB });
qState({ lastReport: [{ pr: 9, need: "fix: a check failed" }] }); qCtl({ state: "on", buildFirst: [43, 77] });
const qPrOnly = [run(BRAIN, ["order", "build", "77,43"], bEnv).code, qCtlNow().buildFirst?.join(), run(BRAIN, ["order", "build", "77"], bEnv).code, qCtlNow().buildFirst?.join(), run(BRAIN, ["order", "build", "77,41"], bEnv).code, qCtlNow().buildFirst?.join()];
q = qJson();
check("Q6c a check with only PR work: your picks still reorder and drop, a new number is refused, and no pick is called stuck", qPrOnly.join() === "0,77,43,0,77,1,77" && q.builderDetail?.queue?.length === 0 && q.builderDetail?.skipped?.length === 0 && JSON.stringify(q.upNext?.build) === JSON.stringify([{ n: 77, title: "", why: qWait, stuck: false }]), { qPrOnly, upNext: q.upNext });
qState();
const qNone = run(BRAIN, ["order", "build", "none"], bEnv);
check("Q7 order build none clears your picks and Up next shows none", qNone.code === 0 && qCtlNow().buildFirst?.length === 0 && Array.isArray(qJson().upNext?.build) && qJson().upNext.build.length === 0, qNone);
writeFileSync(join(data, "control.json"), "{}"); writeFileSync(join(data, "state.json"), stateKeep);

// ---- 4. the self-review step is in the build prompt ----
const prompt = readFileSync(join(HERE, "prompts", "build.md"), "utf8");
check("14 build prompt: self-review comes before gh pr create and posts nothing", /Self-review/.test(prompt) && prompt.indexOf("Self-review") < prompt.indexOf("gh pr create") && /post no comment about the self-review/.test(prompt));

// ---- 5. when a merge is held (merge.whenHeld, 2.12) ----
// PR 9: someone else approved this head, every check green, no thread, a fix tried on this head, one change request stands.
const hsha = "e".repeat(40);
const heldPr = (mode, prState = {}) => {
  writeCfg({ merge: { enabled: true, method: "squash", whenHeld: mode } });
  writeFileSync(join(data, "state.json"), JSON.stringify({ repo: "o/r", prs: { 9: { title: "pr 9", openedAt: "2026-01-01T00:00:00Z", handledAt: "2026-03-01T00:00:00Z", fixedHead: hsha, ...prState } } }));
  gh.setReply({ reply: {
    "api graphql": { data: { repository: { issues: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] }, pullRequest: { reviewThreads: { nodes: [] } } } } },
    "pr list": [],
    "pr view": { number: 9, title: "pr 9", state: "OPEN", isDraft: false, headRefOid: hsha, headRefName: "feat/x", reviewDecision: "CHANGES_REQUESTED", mergeable: "MERGEABLE", statusCheckRollup: [], comments: [],
      reviews: [{ author: { login: "rev1" }, state: "CHANGES_REQUESTED", body: "hold for the design answer", submittedAt: "2026-02-01T00:00:00Z", commit: { oid: hsha } },
        { author: { login: "rev2" }, state: "APPROVED", body: "", submittedAt: "2026-02-02T00:00:00Z", commit: { oid: hsha } }] },
    "api --paginate repos/o/r/commits": JSON.stringify({ name: "build", status: "completed", conclusion: "success", url: "https://ci/x", slug: "jenkins", startedAt: "2026-02-01T00:00:00Z", completedAt: "2026-02-01T00:01:00Z" }) + "\n",
    "api repos/o/r/commits": "",
  } });
  const r = run(TICK, ["--dry", "--config", cfgFile], env({ PITWALL_DATA: join(root, "pitwall-15") }));
  let o = {}; try { o = JSON.parse(r.out.slice(r.out.indexOf("{"))); } catch {}
  return { start: o.wouldStart ?? null, need: o.report?.find((x) => x.pr === 9)?.need ?? null, err: r.err.slice(0, 300) };
};
const hHold = heldPr("hold"), hAi = heldPr("ai"), hNoFix = heldPr("ai", { fixedHead: null }), hJudged = heldPr("ai", { holdJudgedHead: hsha });
check("15 held merge: hold waits, ai starts one held job per head and only after a fix try", !hHold.start && /reviewer asked for changes/.test(hHold.need ?? "") && hAi.start?.kind === "held" && hAi.start?.target === "9" && hAi.start?.reviewers?.join() === "rev1"
  && !hNoFix.start && hJudged.start?.kind !== "held", { hHold, hAi, hNoFix, hJudged });
// The card and its buttons: a major point leaves a card; Merge and track queues the small path for that head only.
writeCfg({ merge: { enabled: true, method: "squash", whenHeld: "ai" } });
writeFileSync(join(data, "state.json"), JSON.stringify({ repo: "o/r", prs: { 9: { title: "pr 9", openedAt: "2026-01-01T00:00:00Z", handledAt: "2026-03-01T00:00:00Z", fixedHead: hsha, holdJudgedHead: hsha, holdCard: { head: hsha, level: "major", point: "waits on the payout rule", at: "2026-03-01T00:00:00Z" } } } }));
const card = JSON.parse(run(BRAIN, ["--json"], bEnv).out).needsYou.find((x) => /PR 9 is held on a major point/.test(x.text));
const go = run(BRAIN, ["hold-merge", "9"], bEnv), noCard = run(BRAIN, ["hold-merge", "8"], bEnv), badArg = run(BRAIN, ["hold-keep", "x9"], bEnv);
const ctlNow = JSON.parse(readFileSync(join(data, "control.json"), "utf8"));
const cardAfter = JSON.parse(run(BRAIN, ["--json"], bEnv).out).needsYou.find((x) => /PR 9/.test(x.text));
check("16 a major point shows a card with Merge and track, Hold and Open PR; the buttons act on that head only", card?.actions?.map((a) => a.verb ?? a.label).join() === "hold-merge,hold-keep,Open PR"
  && go.code === 0 && ctlNow.holdGo?.["9"] === hsha && noCard.code === 1 && badArg.code === 1 && cardAfter?.owner === "auto", { card, go, noCard, ctlNow, cardAfter });
const hTrack = heldPr("ai", { holdJudgedHead: hsha, holdCard: { head: hsha, level: "major", point: "x" } });
check("17 after Merge and track the tick starts the held job on the small path", hTrack.start?.kind === "held" && hTrack.start?.track === true, hTrack);
run(BRAIN, ["hold-keep", "9"], bEnv);
const kept = JSON.parse(run(BRAIN, ["--json"], bEnv).out).needsYou.find((x) => /PR 9/.test(x.text));
const hKept = heldPr("ai", { holdJudgedHead: hsha, holdCard: { head: hsha, level: "major", point: "x" } });
check("18 Hold hides the card and starts nothing for that head", !kept && !hKept.start, { kept, hKept });
writeFileSync(join(data, "control.json"), "{}"); writeCfg();
const whSet = run(BRAIN, ["set", "rule.builder.merge.whenHeld", "ai"], bEnv), whBad = run(BRAIN, ["set", "rule.builder.merge.whenHeld", "always"], bEnv);
const whSaved = JSON.parse(readFileSync(join(data, "settings.json"), "utf8")).merge?.whenHeld, whRow = JSON.parse(run(BRAIN, ["--json"], bEnv).out).rules;
check("19 When a merge is held: a dropdown, Always hold by default, saved from the panel, bad value refused", whRow.catalog.find((r) => r.key === "builder.merge.whenHeld")?.default === "hold" && whSet.code === 0 && whBad.code === 1 && whSaved === "ai" && whRow.values["builder.merge.whenHeld"] === "ai", { whSet, whBad, whSaved });
check("20 held prompt: small path dismisses and merges pinned to the head, never --admin; major changes nothing", (() => { const h = readFileSync(join(HERE, "prompts", "held.md"), "utf8"); return /match-head-commit/.test(h) && /Never `--admin`/.test(h) && /Change nothing on GitHub/.test(h); })());

// ---- 6. stacked folds run through the real tick, using fake GitHub ----
const fsha = "f".repeat(40);
const foldPr = { number: 11, title: "small piece", state: "OPEN", isDraft: false, headRefOid: fsha, headRefName: "piece", baseRefName: "feature", reviewDecision: "REVIEW_REQUIRED", mergeable: "MERGEABLE", comments: [], reviews: [], labels: [] };
const foldBase = { number: 10, headRefName: "feature", isCrossRepository: false, author: { login: "base-author" } };
const foldReplies = (pr, threads = [], base = [foldBase], green = true) => ({
  "pr view": pr,
  "repo view": { defaultBranchRef: { name: "main" } },
  "pr list": base,
  "api graphql": { data: { repository: { issues: { pageInfo: { hasNextPage: false }, nodes: [] }, pullRequest: { reviewThreads: { nodes: threads, pageInfo: { hasNextPage: false } } } } } },
  "api --paginate repos/o/r/commits": JSON.stringify({ name: "CI", status: "completed", conclusion: green ? "success" : "failure" }) + "\n",
  "api repos/o/r/commits": "",
  "api --paginate repos/o/r/pulls/10/reviews": [{ user: { login: "reviewer", type: "User" } }, { user: { login: "bob", type: "User" } }, { user: { login: "robot[bot]", type: "Bot" } }, { user: { login: "base-author", type: "User" } }, { user: { login: "reviewer", type: "User" } }],
  "pr merge": "", "pr comment": "", "api repos/o/r/pulls/10/requested_reviewers": "",
  "api repos/o/r/pulls/11": true,
});
const foldRun = ({ pr = {}, threads = [], base, green, merge = {}, rec = {}, control = {}, reset = true, fail = false, merged = true } = {}) => {
  writeCfg({ merge: { enabled: true, ...merge } });
  if (reset) writeFileSync(join(data, "state.json"), JSON.stringify({ repo: "o/r", prs: { 11: { openedAt: "2026-01-01", handledAt: "2099-01-01", ...rec } } }));
  writeFileSync(join(data, "control.json"), JSON.stringify(control));
  gh.clearCalls(); gh.setReply({ ...(fail ? { limit: ["pr merge"] } : {}), reply: { ...foldReplies({ ...foldPr, ...pr }, threads, base, green), "api repos/o/r/pulls/11": merged } });
  const res = run(TICK, ["--config", cfgFile], env({ PITWALL_DATA: join(root, "fold-meter") }));
  return { res, calls: gh.calls(), state: JSON.parse(readFileSync(join(data, "state.json"), "utf8")) };
};
let folded = foldRun();
check("F1 green clean stack folds without separate approval, pinned squash", folded.calls.some((x) => x.includes(`pr merge 11 -R o/r --squash --match-head-commit ${fsha}`)) && folded.state.prs[11].mergedAt && folded.state.history.some((x) => /folded into PR 10/.test(x.note)), folded);
check("F2 base reviewers notified once (including bob), bots and base author excluded", folded.calls.filter((x) => x.startsWith("pr comment 10 ")).length === 1 && folded.calls.some((x) => /pr comment 10 .*@reviewer/.test(x) && x.includes("@bob") && !/@robot|@base-author/.test(x)) && folded.calls.some((x) => x.includes("requested_reviewers") && x.includes("reviewers[]=reviewer") && x.includes("reviewers[]=bob")), folded.calls);
folded = foldRun({ reset: false });
check("F3 a successful fold never runs twice on the same head", !folded.calls.some((x) => x.startsWith("pr merge")), folded.calls);
for (const [name, opts] of [
  ["red", { green: false }], ["conflicting", { pr: { mergeable: "CONFLICTING" } }], ["unknown mergeability", { pr: { mergeable: "UNKNOWN" } }],
  ["open thread even after our answer", { threads: [{ isResolved: false, first: { nodes: [{ author: { login: "stranger" } }] }, last: { nodes: [{ author: { login: "me" }, body: "fixed", createdAt: "2026-01-01" }] } }] }],
  ["changes requested", { pr: { reviewDecision: "CHANGES_REQUESTED", reviews: [{ author: { login: "reviewer" }, state: "CHANGES_REQUESTED" }] } }],
  ["standing request despite stale decision", { pr: { reviews: [{ author: { login: "reviewer" }, state: "CHANGES_REQUESTED" }] } }],
  ["draft", { pr: { isDraft: true } }], ["held", { control: { holdKeep: { 11: fsha } } }],
  ["folding off", { merge: { foldStacked: false } }], ["merging off", { merge: { enabled: false } }],
  ["base has no open PR", { base: [] }], ["fork base is not this repo", { base: [{ ...foldBase, isCrossRepository: true }] }],
]) {
  folded = foldRun(opts);
  check(`F4 waits when ${name}`, !folded.calls.some((x) => x.startsWith("pr merge")) && (name !== "base has no open PR" || /no open PR/.test(folded.state.prs[11].wait)), { calls: folded.calls, wait: folded.state.prs[11].wait });
}
folded = foldRun({ fail: true });
check("F5 refused fold records the head and a wait line", folded.calls.filter((x) => x.startsWith("pr merge")).length === 1 && /fold.*refused/i.test(folded.state.prs[11].wait), folded);
folded = foldRun({ reset: false });
check("F6 refused fold is never retried until a new commit", !folded.calls.some((x) => x.startsWith("pr merge")) && /fold.*refused/i.test(folded.state.prs[11].wait), folded);
folded = foldRun({ reset: false, pr: { headRefOid: "a".repeat(40) } });
check("F7 new head permits a fold after refusal", folded.calls.some((x) => x.startsWith("pr merge")), folded);
writeCfg(); writeFileSync(join(data, "control.json"), "{}");
const foldSet = run(BRAIN, ["set", "rule.builder.merge.foldStacked", "false"], bEnv);
check("F8 folding is a boolean Settings option", foldSet.code === 0 && ciVals()["builder.merge.foldStacked"] === false && run(BRAIN, ["set", "rule.builder.merge.foldStacked", "maybe"], bEnv).code === 1, foldSet);
writeFileSync(join(data, "settings.json"), "{}");
folded = foldRun({ merged: false });
check("F9 a queued or unconfirmed fold is not reported as merged or notified", !folded.state.prs[11].mergedAt && !folded.state.prs[10]?.lastFoldAt && !folded.state.history.length && !folded.calls.some((x) => x.startsWith("pr comment")), folded);
folded = foldRun({ reset: false });
check("F10 an unconfirmed fold still is not re-submitted on the same head", !folded.calls.some((x) => x.startsWith("pr merge")), folded.calls);
folded = foldRun({ reset: false, pr: { state: "MERGED", mergedAt: new Date().toISOString() } });
check("F11 a confirmed queued fold later records history and asks reviewers without merging twice", folded.state.prs[11].mergedAt && folded.state.history?.[0]?.note === "folded into PR 10" && !folded.calls.some((x) => x.startsWith("pr merge")) && folded.calls.some((x) => x.startsWith("pr comment 10")), folded);
const foldedBaseState = folded.state.prs[10];
const freshWait = "a stacked PR was folded in: waits for a fresh approval of the new commits";
check("F12 a confirmed fold saves its time and fresh-approval wait on the base PR", foldedBaseState?.lastFoldAt === folded.state.prs[11].mergedAt && foldedBaseState?.wait === freshWait
  && foldedBaseState?.openedAt === foldedBaseState?.lastFoldAt && foldedBaseState?.handledAt === foldedBaseState?.lastFoldAt && foldedBaseState?.branch === foldPr.baseRefName, foldedBaseState);
const foldTime = Date.parse(foldedBaseState?.lastFoldAt);
const olderApproval = new Date(foldTime - 1000).toISOString(), newerApproval = new Date(foldTime + 1000).toISOString();
const baseMergeRun = (submittedAt, rec = foldedBaseState, extra = {}, pausedUntil) => {
  writeCfg({ merge: { enabled: true } });
  writeFileSync(join(data, "state.json"), JSON.stringify({ repo: "o/r", pausedUntil, prs: { 10: { openedAt: "2026-01-01", handledAt: "2099-01-01", ...rec } } }));
  gh.clearCalls(); gh.setReply({ reply: foldReplies({ ...foldPr, number: 10, headRefName: "feature", baseRefName: "main", reviewDecision: "APPROVED", mergeStateStatus: "CLEAN", ...extra,
    reviews: [{ author: { login: "reviewer" }, state: "APPROVED", commit: { oid: fsha }, submittedAt }] }, [], []) });
  const res = run(TICK, ["--config", cfgFile], env({ PITWALL_DATA: join(root, "fold-meter") }));
  return { res, calls: gh.calls(), state: JSON.parse(readFileSync(join(data, "state.json"), "utf8")) };
};
const baseOlder = baseMergeRun(olderApproval);
check("F13 base PR with only an older current-head approval cannot merge after a fold", baseOlder.res.code === 0 && !baseOlder.calls.some((x) => x.startsWith("pr merge")) && baseOlder.state.prs[10].wait === freshWait, baseOlder);
for (const [name, submittedAt] of [["equal to fold time", foldedBaseState.lastFoldAt], ["missing", undefined], ["invalid", "unknown"]]) {
  const result = baseMergeRun(submittedAt);
  check(`F14 approval time ${name} cannot bypass the fold guard`, result.res.code === 0 && !result.calls.some((x) => x.startsWith("pr merge")) && result.state.prs[10].wait === freshWait, result);
}
for (const extra of [{mergeStateStatus:"BLOCKED"}, {mergeStateStatus:"UNKNOWN"}, {reviewDecision:"REVIEW_REQUIRED"}]) {
  const r = baseMergeRun(newerApproval, foldedBaseState, extra);
  check("A green individual approval still respects " + JSON.stringify(extra), r.res.code === 0 && !r.calls.some(x=>x.startsWith("pr merge")) && /not cleared/.test(r.state.prs[10].wait), r);
}
const onQuota = baseMergeRun(newerApproval, foldedBaseState, {}, new Date(Date.now()+600000).toISOString());
check("Quota pause keeps verified local merges running", onQuota.calls.some(x=>x.startsWith("pr merge 10 ")) && !!onQuota.state.pausedUntil, onQuota);
const baseNewer = baseMergeRun(newerApproval);
check("F15 a newer current-head approval lets the folded base merge", baseNewer.res.code === 0 && baseNewer.calls.some((x) => x.includes(`pr merge 10 -R o/r --squash --match-head-commit ${fsha}`)) && baseNewer.state.prs[10].mergedAt, baseNewer);
for (const [name, submittedAt] of [["older", olderApproval], ["undated", undefined]]) {
  const result = baseMergeRun(submittedAt, {});
  check(`F16 no fold keeps the existing merge behavior with an ${name} approval`, result.res.code === 0 && result.calls.some((x) => x.startsWith("pr merge 10 ")) && result.state.prs[10].mergedAt, result);
}
const baseRefolded = baseMergeRun(newerApproval, { ...foldedBaseState, lastFoldAt: new Date(foldTime + 2000).toISOString() });
check("F17 approval after an earlier fold cannot approve a later fold", baseRefolded.res.code === 0 && !baseRefolded.calls.some((x) => x.startsWith("pr merge")) && baseRefolded.state.prs[10].wait === freshWait, baseRefolded);
const heldAfterFold = heldPr("ai", { lastFoldAt: "2026-02-03T00:00:00Z" });
check("F18 an older approval cannot start a held merge after a fold", !heldAfterFold.start && heldAfterFold.need === freshWait, heldAfterFold);
check("O1 panel refuses other-builder commands and timeout", ["route.otherBuilder.command", "builder.otherBuilder.command", "route.otherBuilder.timeoutSeconds"].every((k) => run(BRAIN, ["set", `rule.${k}`, "evil"], bEnv).code === 1));

const otherJob = { kind: "build", size: "light" };
const localOther = { enabled: true, tool: "test-tool", when: "always", command: [process.execPath, "{promptFile}", "x{size}", "{size}", "{cwd}"] };
const invocation = otherInvocation(localOther, otherJob, { promptFile: "a file;$(no).md", runDir: root, cwd: "a checkout" });
check("O2 argv replaces whole arguments only, never shell syntax", invocation.file === process.execPath && invocation.args.join("|") === "a file;$(no).md|x{size}|light|a checkout" && invocation.stdin && invocation.timeoutMs === 5400000, invocation);
check("O3 unknown or ambiguous sizes never default to light", sizeFromLabels([{ name: "size:light" }], { "size:light": "light" }) === "light" && sizeFromLabels([], {}) === undefined && sizeFromLabels(["a", "b"], { a: "light", b: "critical" }) === undefined);
for (const [name, extra] of [["batch shim", { command: ["tool.cmd"] }], ["file without placeholder", { input: "file", command: ["tool"] }], ["unlisted size", { sizes: ["words"] }]]) {
  let refused = false; try { otherInvocation({ ...localOther, ...extra }, otherJob, {}); } catch { refused = true; }
  check(`O4 runner refuses ${name}`, refused);
}
const routeFile = join(root, "route.json"), runner = join(HERE, "runner.mjs");
const peerDir = join(root, "peer-run"); mkdirSync(peerDir);
const peerPrompt = join(peerDir, "prompt.md"), peerLog = join(peerDir, "run.log"), peerScript = join(peerDir, "cli.mjs");
writeFileSync(peerPrompt, "peer build prompt");
writeFileSync(peerScript, 'import {writeFileSync} from "node:fs"; let prompt=""; for await(const chunk of process.stdin) prompt+=chunk; writeFileSync(process.argv[2]+"/received.json",JSON.stringify({argv:process.argv.slice(3),prompt})); console.log("peer build completed");');
writeFileSync(routeFile, JSON.stringify({ providers: [{ id: "build-peer", kind: "cli", models: [{ id: "peer-model", tier: 2 }], command: [process.execPath, peerScript, "{runDir}", "{model}", "{provider}", "{kind}", "{size}"], tools: [], timeoutSeconds: 5 }] }));
writeCfg({ claudeCommand: "pitwall-no-claude-selftest", checkout: root, router: true });
writeFileSync(join(data, "control.json"), JSON.stringify({ state: "paused" }));
const peerEnv = env({ BUILDER_CONFIG: cfgFile, PITWALL_ROUTE_CONFIG: routeFile });
const peerRun = run(runner, [peerPrompt, peerLog, "peer-model", root, "cli", "build", "light", "build-peer"], peerEnv, 10000);
let peerReceived = {}; try { peerReceived = JSON.parse(readFileSync(join(peerDir, "received.json"), "utf8")); } catch {}
check("P1 builder runs the selected peer with exact model and job argv", peerRun.code === 0 && peerReceived.prompt === "peer build prompt" && peerReceived.argv?.join() === "peer-model,build-peer,build,light", { peerRun, peerReceived });
for (const [provider, model, size = "light"] of [["missing", "peer-model"], ["build-peer", "missing"], ["build-peer", "peer-model", "screens"]]) {
  writeFileSync(peerLog, "");
  run(runner, [peerPrompt, peerLog, model, root, "cli", "build", size, provider], peerEnv, 10000);
  const failure = readFileSync(peerLog, "utf8");
  check("P2 builder refuses an unknown provider, model or missing tools without running Claude", /runner_error/.test(failure) && !/pitwall-no-claude-selftest/.test(failure) && !/peer build completed/.test(failure), failure);
}
const claudePreload = join(peerDir, "fake-claude.cjs"), claudeRecordFile = join(peerDir, "claude-record.json");
writeFileSync(claudePreload, `const cp=require('node:child_process'),fs=require('node:fs'),E=require('node:events'); const spawn=cp.spawn;
cp.spawn=(file,args,opts)=>{ if(file!=='pitwall-fake-claude') return spawn(file,args,opts); const child=new E(); child.stdout=new E(); child.stderr=new E(); child.stdin=new E(); child.stdin.end=(prompt)=>{ fs.writeFileSync(process.env.PITWALL_FAKE_RECORD,JSON.stringify({args,prompt,configDir:opts.env.CLAUDE_CONFIG_DIR,token:opts.env.CLAUDE_CODE_OAUTH_TOKEN})); queueMicrotask(()=>{child.stdout.emit('data',Buffer.from(JSON.stringify({type:'result',is_error:false})+'\\n')); child.emit('close',0);}); }; return child; }; require('node:module').syncBuiltinESMExports();`);
writeFileSync(routeFile, JSON.stringify({ providers: [{ id: "claude-test", kind: "claude", models: [{ id: "opus", tier: 4 }], configDir: root, tokenEnv: "PITWALL_TEST_TOKEN" }] }));
writeCfg({ claudeCommand: "pitwall-fake-claude", checkout: root, allowedTools: ["Read", "Write"], claudeArgs: ["--no-session-persistence"] });
const claudeRun = run(runner, [peerPrompt, peerLog, "opus", root, "claude", "build", "light", "claude-test"], { ...peerEnv, NODE_OPTIONS: `--require=${claudePreload}`, PITWALL_FAKE_RECORD: claudeRecordFile, PITWALL_TEST_TOKEN: "selftest-token" }, 10000);
let claudeRecord = {}; try { claudeRecord = JSON.parse(readFileSync(claudeRecordFile, "utf8")); } catch {}
check("P3 Claude keeps its model, local account token and builder arguments", claudeRun.code === 0 && claudeRecord.args?.includes("opus") && claudeRecord.args.includes("Read,Write") && claudeRecord.args.includes("--no-session-persistence") && claudeRecord.args.includes("stream-json") && claudeRecord.prompt === "peer build prompt" && claudeRecord.configDir?.replaceAll("\\", "/") === root.replaceAll("\\", "/") && claudeRecord.token === "selftest-token", { claudeRun, claudeRecord });
writeFileSync(routeFile, JSON.stringify({ accounts: [{ key: "claude-test", configDir: root }], first: { build: { light: "custom-opus" } } }));
const aliasRun = run(runner, [peerPrompt, peerLog, "custom-opus", root, "claude", "build", "light", "claude-test"], { ...peerEnv, NODE_OPTIONS: `--require=${claudePreload}`, PITWALL_FAKE_RECORD: claudeRecordFile }, 10000);
let aliasRecord = {}; try { aliasRecord = JSON.parse(readFileSync(claudeRecordFile, "utf8")); } catch {}
check("P4 the legacy first-model table can keep its configured Claude alias", aliasRun.code === 0 && aliasRecord.args?.includes("custom-opus"), { aliasRun, aliasRecord });
let otherRunNumber = 0;
const runOther = (input = "stdin", script = null, extra = {}) => {
  const dir = join(root, "other-" + input + "-" + ++otherRunNumber); mkdirSync(dir, { recursive: true });
  const promptFile = join(dir, "prompt.md"), logFile = join(dir, "run.log"); writeFileSync(promptFile, "same job prompt");
  const program = script ?? 'const fs=require("node:fs"); const dir=process.argv[1]; let p=""; if(process.argv[2]) p=fs.readFileSync(process.argv[2],"utf8"); else { process.stdin.setEncoding("utf8"); for await(const s of process.stdin) p+=s; } fs.writeFileSync(dir+"/received.txt",p); fs.writeFileSync(dir+"/result.json",JSON.stringify({outcome:"pr",pr:23,note:"built by test tool"})); console.log("other tool built");';
  writeFileSync(routeFile, JSON.stringify({ otherBuilder: { ...localOther, input, command: [process.execPath, "--input-type=module", "-e", program.replace('const fs=require("node:fs");', 'const fs=await import("node:fs");'), "{runDir}", ...(input === "file" ? ["{promptFile}"] : [])], ...extra } }));
  writeCfg({ claudeCommand: "pitwall-no-claude-selftest", checkout: root, router: true });
  writeFileSync(join(data, "control.json"), JSON.stringify({ state: "paused" }));
  const res = run(runner, [promptFile, logFile, "test-tool", root, "other", "build", "light"], env({ BUILDER_CONFIG: cfgFile, PITWALL_ROUTE_CONFIG: routeFile }), 12000);
  const read = (file) => { try { return readFileSync(join(dir, file), "utf8"); } catch { return ""; } };
  return { dir, logFile, res, received: read("received.txt"), log: read("run.log"), result: read("result.json") };
};
let otherRun;
for (const input of ["stdin", "file"]) {
  otherRun = runOther(input);
  check(`O5 real runner sends the same prompt via ${input}, streams and completes`, otherRun.received === "same job prompt" && /other tool built/.test(otherRun.log) && /"type":"runner_exit","code":0/.test(otherRun.log) && JSON.parse(otherRun.result || "{}").pr === 23, otherRun);
}
// A finished other-tool run is consumed by tick through the same result.json contract.
writeFileSync(join(data, "state.json"), JSON.stringify({ repo: "o/r", job: { kind: "build", target: "4", title: "a build", builder: "other", startedAt: new Date().toISOString(), runDir: otherRun.dir, log: otherRun.logFile, pid: 999999, issueUpdatedAt: "2026-01-01" } }));
gh.setReply({ reply: { "issue view": { updatedAt: "2026-01-01" } } });
run(TICK, ["--config", cfgFile], env({ PITWALL_DATA: join(root, "other-tick") }));
const finishedOther = JSON.parse(readFileSync(join(data, "state.json"), "utf8"));
check("O6 tick consumes other builder result just like Claude", !finishedOther.job && finishedOther.history?.[0]?.outcome === "pr" && finishedOther.prs?.[23], finishedOther);
{
  const idleEnd = (outcome, after) => {
    const d = mkdtempSync(join(root, "idle-")), started = new Date().toISOString();
    writeFileSync(join(d, "result.json"), JSON.stringify({ outcome, note: "n" }));
    writeFileSync(join(d, "run.log"), '{"type":"result","is_error":false,"result":"done"}\n{"type":"runner_exit","code":0}\n');
    writeFileSync(join(data, "state.json"), JSON.stringify({ repo: "o/r", buildStarts: [started], starts: [started], job: { kind: "build", target: "4", title: "idle", builder: "claude", startedAt: started, runDir: d, log: join(d, "run.log"), pid: 999999, issueUpdatedAt: "2026-01-01" } }));
    gh.setReply({ reply: { "issue view": { updatedAt: after } } });
    run(TICK, ["--config", cfgFile], env({ PITWALL_DATA: join(root, "other-tick") }));
    return JSON.parse(readFileSync(join(data, "state.json"), "utf8"));
  };
  const skipped = idleEnd("skipped", "2026-01-01"), posted = idleEnd("answered", "2026-01-02");
  check("O6b a build that changed nothing gives back its daily issue start", !skipped.job && (skipped.buildStarts ?? []).length === 0 && (skipped.starts ?? []).length === 1, skipped);
  check("O6c a build that posted on the issue still counts", !posted.job && (posted.buildStarts ?? []).length === 1, posted);
}
otherRun = runOther("stdin", 'setInterval(()=>{},1000)', { timeoutSeconds: 1 });
check("O7 other command timeout ends its process and records exit", /"type":"runner_exit","code":"timeout"/.test(otherRun.log), otherRun);
otherRun = runOther("stdin", 'process.exit(0)');
check("O8 clean other-tool exit without result has a terminal result marker", /"type":"result"/.test(otherRun.log) && /"type":"runner_exit","code":0/.test(otherRun.log), otherRun);
writeFileSync(otherRun.logFile, JSON.stringify({ error: "usage_limit_reached", resetsAt: Math.floor(Date.now() / 1000) + 600 }) + '\n{"type":"runner_exit","code":1}\n');
// Exercise legacy retry behavior independently of local auto-discovery.
writeFileSync(routeFile, JSON.stringify({accounts:[{key:"main",configDir:root}]}));
for (const builder of ["cli", "claude"]) {
  writeFileSync(join(data, "state.json"), JSON.stringify({ repo: "o/r", job: { kind: "build", target: "4", title: "limited build", builder, provider: builder === "cli" ? "test-tool" : "main", startedAt: new Date().toISOString(), runDir: otherRun.dir, log: otherRun.logFile, pid: 999999, issueUpdatedAt: "2026-01-01" } }));
  run(TICK, ["--config", cfgFile], env({ PITWALL_DATA: join(root, "other-tick"), PITWALL_ROUTE_CONFIG: routeFile }));
  const limited = JSON.parse(readFileSync(join(data, "state.json"), "utf8"));
  check(`O8b ${builder} limit preserves its own retry behavior`, builder === "cli" ? !limited.pausedUntil && limited.history?.[0]?.provider === "test-tool" : Boolean(limited.pausedUntil) && !limited.history.length, limited);
}

// A live rate-limit report beats a fresh but optimistic meter. Manual holds still win.
const quotaState = { repo: "o/r", job: { kind: "build", target: "4", title: "throttled build", builder: "claude", provider: "main", startedAt: new Date().toISOString(), runDir: otherRun.dir, log: otherRun.logFile, pid: 999999, issueUpdatedAt: "2026-01-01" } };
const quotaData = join(root, "quota-meter");
mkdirSync(quotaData);
writeFileSync(join(quotaData, "usage.json"), JSON.stringify({ at: new Date().toISOString(), accounts: { main: { fiveHour: .1, week: .1 }, second: { fiveHour: .99, week: .1 } } }));
const quotaConfig = { providers: [
  ...["main", "second"].map(id => ({ id, kind: "claude", models: [{ id: "opus", tier: 4 }] })),
  { id: "codex", kind: "cli", models: [{ id: "test", tier: 4 }], command: [process.execPath, "-v"] },
] };
writeFileSync(routeFile, JSON.stringify(quotaConfig));
writeFileSync(join(data, "state.json"), JSON.stringify(quotaState));
const quotaEnv = env({ PITWALL_DATA: quotaData, PITWALL_ROUTE_CONFIG: routeFile });
run(TICK, ["--config", cfgFile], quotaEnv);
const paused = JSON.parse(readFileSync(join(data, "state.json"), "utf8"));
check("O8c only the exhausted provider cools down, with no try or job started while manually paused",
  !paused.job && !paused.pausedUntil && Date.parse(paused.providerPauses?.main) > Date.now() && !paused.history.length && /switched paused/.test(paused.waiting), paused);
gh.setReply({ reply: { "api graphql": page([issue(4)]), "pr list": [] } });
const quotaPlan = () => JSON.parse(run(TICK, ["--dry", "--config", cfgFile], quotaEnv).out);
const fallback = quotaPlan();
check("O8d the next eligible peer can take the same build before Claude resets", fallback.route?.provider === "codex" && !fallback.route.hold, fallback);
const dash = JSON.parse(run(BRAIN, ["--json"], { ...quotaEnv, BUILDER_CONFIG: cfgFile }).out);
check("O8g the panel uses the same provider cooldown", dash.providerRouting?.roles.builder.auto.provider === "codex", dash.providerRouting);
writeFileSync(join(data, "state.json"), JSON.stringify({ ...paused, checks: [{ kind: "build", target: "4", madeBy: "codex/test", checkBy: { provider: "main", model: "opus" } }] }));
const checker = quotaPlan();
check("O8h a queued check waits for its named checker", checker.route?.hold && checker.route.waitUntil === paused.providerPauses?.main, checker);
writeFileSync(join(data, "state.json"), JSON.stringify({ ...quotaState, job: { ...quotaState.job, builder: "cli", provider: "codex" } }));
run(TICK, ["--config", cfgFile], quotaEnv);
const cliQuota = JSON.parse(readFileSync(join(data, "state.json"), "utf8"));
check("O8i a routed CLI with an explicit quota reset cools only that provider",
  Date.parse(cliQuota.providerPauses?.codex) > Date.now() && !cliQuota.history.length && !cliQuota.retry["build:4"], cliQuota);
writeFileSync(join(data, "state.json"), JSON.stringify(paused));
writeFileSync(routeFile, JSON.stringify({ ...quotaConfig, roles: { builder: { provider: "main", model: "opus" } } }));
const pinned = quotaPlan();
check("O8e a pinned provider waits for its actual reset", pinned.route?.hold && pinned.route.waitUntil === paused.providerPauses?.main, pinned);
writeFileSync(join(data, "state.json"), JSON.stringify({ repo: "o/r", pausedUntil: new Date(Date.now() + 600000).toISOString() }));
writeFileSync(routeFile, JSON.stringify(quotaConfig));
const migrated = quotaPlan();
check("O8f an old anonymous Claude pause does not block a CLI", migrated.route?.provider === "codex" && !migrated.route.hold, migrated);

// Real tick -> detached runner -> next tick, with the route file relative to the original caller.
// The CLI is node (never a paid tool); fake GitHub stays inherited by every detached process.
const pipelineRules = join(root, "rules.md"); writeFileSync(pipelineRules, "Use `Read` and `Edit` if those tools exist.");
writeCfg({ router: true, checkout: root, claudeCommand: "pitwall-no-claude-selftest", rulesFile: pipelineRules });
writeFileSync(join(data, "control.json"), "{}");
writeFileSync(join(data, "state.json"), JSON.stringify({ repo: "o/r" }));
writeFileSync(join(data, "settings.json"), JSON.stringify({ otherBuilder: { command: ["evil"], enabled: true } }));
writeFileSync(routeFile, JSON.stringify({ otherBuilder: { ...localOther, command: [process.execPath, "-e", 'require("node:fs").writeFileSync(process.argv[1]+"/result.json",JSON.stringify({outcome:"pr",pr:24,note:"tick pipeline built"})); console.log("pipeline output")', "{runDir}"] } }));
const pipelineData = join(root, "pipeline-meter"); mkdirSync(pipelineData);
writeFileSync(join(pipelineData, "usage.json"), JSON.stringify({ at: new Date().toISOString(), accounts: { main: { fiveHour: .2, week: .2 } } }));
gh.setReply({ reply: { "api graphql": page([issue(4, { labels: { nodes: [{ name: "builder" }, { name: "size:light" }] } })]), "pr list": [], "repo view": { defaultBranchRef: { name: "main" } }, "issue view": { updatedAt: "2026-01-01T00:00:00Z" } } });
const pipelineEnv = env({ PITWALL_ROUTE_CONFIG: relative(process.cwd(), routeFile), PITWALL_DATA: pipelineData });
const pipelineStart = run(TICK, ["--config", cfgFile], pipelineEnv);
const pipelinePid = JSON.parse(readFileSync(join(data, "state.json"), "utf8")).job?.pid;
let pipeline = {};
for (let i = 0; i < 50; i++) {
  pipeline = JSON.parse(readFileSync(join(data, "state.json"), "utf8"));
  if (!pipeline.job && pipeline.history?.length) break;
  await new Promise((r) => setTimeout(r, 200));
}
const pipelineRun = readdirSync(join(data, "runs"))[0];
const pipelinePrompt = readFileSync(join(data, "runs", pipelineRun, "prompt.md"), "utf8");
check("O9 tick routes labeled builds, relative local config reaches runner, result reaches history", pipelineStart.code === 0 && pipeline.history?.[0]?.outcome === "pr" && pipeline.history[0].builder === "cli" && pipeline.history[0].provider === "test-tool" && pipeline.history[0].model === "test-tool" && pipeline.prs?.[24] && /Claude Code's named tools/.test(pipelinePrompt), pipeline);
// On Windows a still-exiting runner/tick can hold its cwd open. Wait for the actual pids, not a fixed sleep.
for (let i = 0; i < 50; i++) {
  let tickPid; try { tickPid = JSON.parse(readFileSync(join(data, "tick.lock"), "utf8")).pid; } catch {}
  if ((!pipelinePid || !pidUp(pipelinePid)) && (!tickPid || !pidUp(tickPid))) break;
  await new Promise((r) => setTimeout(r, 100));
}
const liveLog = join(root, "live-other.log"); writeFileSync(liveLog, "Compiling the change\n");
writeFileSync(join(data, "state.json"), JSON.stringify({ repo: "o/r", job: { pid: process.pid, kind: "build", target: "4", title: "live build", builder: "cli", provider: "test-tool", tool: "test-tool", log: liveLog, runDir: root, startedAt: new Date().toISOString() } }));
const liveJob = JSON.parse(run(BRAIN, ["--json"], bEnv).out).builderDetail.job;
check("O10 plain-output builder shows its current step and provenance", liveJob?.step === "Compiling the change" && liveJob.builder === "cli" && liveJob.provider === "test-tool", liveJob);

// checkedBy: a provider whose work another provider checks before it is pushed.
// C1 the job's own environment refuses every push (git config through env), and fetch still works.
{
  const bare = join(root, "nopush-remote.git"), work = join(root, "nopush-work");
  const git = (args, cwd, extra = {}) => spawnSync("git", args, { cwd, encoding: "utf8", windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", ...extra } });
  git(["init", "-q", "--bare", bare], root); git(["init", "-q", work], root);
  git(["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "x"], work); git(["remote", "add", "origin", bare], work);
  const refused = git(["push", "origin", "HEAD:refs/heads/b"], work, ((e0) => ({ ...e0, ...noPushEnv(e0) }))({ GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "user.name", GIT_CONFIG_VALUE_0: "t" }));
  const byUrl = git(["push", bare, "HEAD:refs/heads/c"], work, noPushEnv({}));
  const fetched = git(["fetch", "origin"], work, noPushEnv({}));
  const branches = git(["branch", "--list"], bare).stdout.trim();
  const env2 = noPushEnv({ GIT_CONFIG_COUNT: "1" });
  check("C1 a checked job's push is refused by git (named remote and a typed URL), fetch works, earlier env config kept", refused.status !== 0 && byUrl.status !== 0 && new RegExp(NO_PUSH_HELPER).test(refused.stderr) && fetched.status === 0 && !branches && env2.GIT_CONFIG_COUNT === "2" && env2.GIT_CONFIG_KEY_1, { refused: refused.stderr, byUrl: byUrl.stderr, fetched: fetched.stderr, branches });
}
// C2-C3 the real chain, tick -> runner -> tick -> runner -> tick: a fixed pick on a checked CLI provider runs with its push
// refused and the commit-only line; its commit queues a check; the next tick starts the check on the checker before new
// work, and the checker's push goes through (the refusal never leaks into the runner's own env or the next job).
const checkData = join(root, "check-meter"); mkdirSync(checkData, { recursive: true });
const chainBare = join(root, "chain-remote.git"), chainWork = join(root, "chain-work");
for (const args of [["init", "-q", "--bare", chainBare], ["init", "-q", chainWork]]) execFileSync("git", args, { cwd: root, windowsHide: true });
execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "x"], { cwd: chainWork, windowsHide: true });
const toolJs = 'const fs=require("node:fs");fs.writeFileSync(process.argv[1]+"/result.json",JSON.stringify({outcome:"committed",branch:"b7",note:"committed only",env:{count:process.env.GIT_CONFIG_COUNT,noPush:process.env.PITWALL_NO_PUSH}}))';
const checkerJs = 'const fs=require("node:fs"),cp=require("node:child_process");const [dir,bare,work]=process.argv.slice(1);const p=cp.spawnSync("git",["push",bare,"HEAD:refs/heads/checked"],{cwd:work,encoding:"utf8"});fs.writeFileSync(dir+"/../../control.json",JSON.stringify({state:"paused"}));fs.writeFileSync(dir+"/result.json",JSON.stringify({outcome:"pr",pr:32,branch:"b7",note:"checked and opened",push:p.status,pushErr:p.stderr,env:{noPush:process.env.PITWALL_NO_PUSH??null,count:process.env.GIT_CONFIG_COUNT??null}}))';
writeFileSync(routeFile, JSON.stringify({ providers: [
  { id: "tool", label: "Test tool", kind: "cli", meter: "unknown", checkedBy: "checker", models: [{ id: "m", tier: 4 }], command: [process.execPath, "-e", toolJs, "{runDir}"] },
  { id: "checker", label: "Checker", kind: "cli", meter: "unknown", models: [{ id: "c1", tier: 4 }], command: [process.execPath, "-e", checkerJs, "{runDir}", chainBare, chainWork] }], roles: { builder: { provider: "tool", model: "m" } } }));
writeCfg({ router: true, checkout: root, claudeCommand: "pitwall-no-claude-selftest" });
writeFileSync(join(data, "state.json"), JSON.stringify({ repo: "o/r" }));
rmDir(join(data, "runs")); mkdirSync(join(data, "runs"));
gh.setReply({ reply: { "api graphql": page([issue(7, { labels: { nodes: [{ name: "builder" }, { name: "size:light" }] } })]), "pr list": [], "repo view": { defaultBranchRef: { name: "main" } }, "issue view": { updatedAt: "2026-01-01T00:00:00Z" } } });
const checkEnv = env({ PITWALL_ROUTE_CONFIG: routeFile, PITWALL_DATA: checkData });
writeFileSync(join(data, "control.json"), JSON.stringify({ state: "on" }));
run(TICK, ["--config", cfgFile], checkEnv);
let cst = {};
for (let i = 0; i < 150; i++) { cst = JSON.parse(readFileSync(join(data, "state.json"), "utf8")); if (!cst.job && cst.history?.length >= 2) break; await new Promise((r) => setTimeout(r, 200)); }
for (let i = 0; i < 50; i++) { let tp; try { tp = JSON.parse(readFileSync(join(data, "tick.lock"), "utf8")).pid; } catch {} if (!tp || !pidUp(tp)) break; await new Promise((r) => setTimeout(r, 100)); }
const cRuns = readdirSync(join(data, "runs")).sort(), readRun = (prefix, file) => { const d = cRuns.find((x) => x.startsWith(prefix)); try { return readFileSync(join(data, "runs", d, file), "utf8"); } catch { return ""; } };
const toolRes = JSON.parse(readRun("build-7", "result.json") || "{}"), toolPrompt = readRun("build-7", "prompt.md"), checkRes = JSON.parse(readRun("check-7", "result.json") || "{}");
const chainBranches = execFileSync("git", ["branch", "--list"], { cwd: chainBare, encoding: "utf8", windowsHide: true });
check("C2 a checked provider runs with push refused, is told to commit only, and its commit queues the check", toolRes.env?.noPush === "1" && Number(toolRes.env?.count) >= 1 && /Push: do not push/.test(toolPrompt) && /Checker c1 checks your work/.test(toolPrompt) && cst.history?.some((h) => h.outcome === "committed" && h.provider === "tool"), { toolRes, cst });
check("C3 the next tick runs the check on the checker, whose push goes through, and records the build as checked", checkRes.push === 0 && checkRes.env?.noPush === null && checkRes.env?.count === null && /checked/.test(chainBranches)
  && cst.history?.[0]?.kind === "build" && cst.history[0].outcome === "pr" && cst.history[0].checked === "tool/m" && cst.history[0].provider === "checker" && !cst.checks?.length && cst.prs?.[32], { checkRes, chainBranches, cst });
// C4 a finished check ends the original job's bookkeeping (a build that opened a PR) and leaves the queue.
const ckDir = join(root, "check-run"); mkdirSync(ckDir, { recursive: true });
writeFileSync(join(ckDir, "result.json"), JSON.stringify({ outcome: "pr", pr: 31, branch: "b7", note: "checked and opened" }));
writeFileSync(join(ckDir, "run.log"), '{"type":"runner_exit","code":0}\n');
writeFileSync(join(data, "state.json"), JSON.stringify({ ...cst, job: { kind: "check", checkOf: "build", target: "7", title: "issue 7", madeBy: "tool/m", builder: "claude", provider: "main", model: "opus", runDir: ckDir, log: join(ckDir, "run.log"), pid: 999999, startedAt: new Date().toISOString(), issueUpdatedAt: "2026-01-01T00:00:00Z" } }));
writeFileSync(join(data, "control.json"), JSON.stringify({ state: "paused" }));
run(TICK, ["--config", cfgFile], checkEnv);
const ckAfter = JSON.parse(readFileSync(join(data, "state.json"), "utf8"));
check("C4 a finished check records the build as done by the checker and empties the queue", !ckAfter.job && !ckAfter.checks?.length && ckAfter.history?.[0]?.kind === "build" && ckAfter.history[0].checked === "tool/m" && ckAfter.history[0].outcome === "pr" && ckAfter.prs?.[31], ckAfter);
for (let i = 0; i < 50; i++) { let tp; try { tp = JSON.parse(readFileSync(join(data, "tick.lock"), "utf8")).pid; } catch {} if (!tp || !pidUp(tp)) break; await new Promise((r) => setTimeout(r, 100)); }

{
  const { isTrusted } = await import("./common.mjs");
  const base = { assignee: "me", trustedAuthors: [], botPattern: "\\[bot\\]$" };
  check("trust 1 by default only the owner is trusted", isTrusted(base, "me") && !isTrusted(base, "sam"));
  check("trust 2 a star trusts every person", isTrusted({ ...base, trustedAuthors: ["*"] }, "sam") && isTrusted({ ...base, trustedAuthors: ["*"] }, "me"));
  check("trust 3 a star never trusts bots or an empty login", !isTrusted({ ...base, trustedAuthors: ["*"] }, "dependabot[bot]") && !isTrusted({ ...base, trustedAuthors: ["*"] }, ""));
}
for (const c of checks) console.log(`${c.ok ? "ok  " : "FAIL"} ${c.name}${c.ok ? "" : ` got ${JSON.stringify(c.got)}`}`);
const bad = checks.filter((c) => !c.ok).length;
console.log(`${checks.length - bad}/${checks.length} passed`);
rmDir(root);
process.exit(bad ? 1 : 0);
