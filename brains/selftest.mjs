// node brains/selftest.mjs: checks of the combined brain. Starts the real builder and reviewer brains on temp
// folders; calls no GitHub and no claude. Exits 1 on any failure.
import { mkdirSync, readFileSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { rmDir, run, tempDir } from "../core/testkit.mjs";
import { isReviewRun, mergeStates, newestReviewRun, route } from "./merge.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const BOTH = join(HERE, "both.mjs");
const checks = [];
const check = (name, ok, got) => checks.push({ name, ok: Boolean(ok), got });

// ---- routing ----
const names = (p) => (Array.isArray(p) ? p.map((x) => `${x.name}:${x.args.join(" ")}`).join(",") : JSON.stringify(p));
check("1 build and note go to the builder; review and review-stop to the reviewer", names(route("build", ["5"])) === "builder:build 5" && names(route("note", ["hi"])) === "builder:note hi" && names(route("review", ["7"])) === "reviewer:review 7" && names(route("review-stop", ["7"])) === "reviewer:review-stop 7");
check("2 pause/resume/stop with a part go to its owner, with all to both", names(route("pause", ["builder"])) === "builder:pause builder" && names(route("stop", ["reviews"])) === "reviewer:stop reviews" && names(route("resume", ["all"])) === "builder:resume all,reviewer:resume all");
check("3 a part this brain does not have, an unknown verb and an unknown key are refused", route("pause", ["docker"]).error && route("okay", ["1"]).error && names(route("tell", ["1", "x"])) === "builder:tell 1 x" && names(route("approve", ["7"])) === "builder:approve 7" && route("set", ["rule.other.x", "1"]).error);
check("4 set goes by the key's prefix", names(route("set", ["rule.reviewer.post", "true"])) === "reviewer:set rule.reviewer.post true" && names(route("set", ["rule.builder.caps.startsPer24h", "9"])) === "builder:set rule.builder.caps.startsPer24h 9");
check("4b defaults goes to both parts", names(route("defaults", [])) === "builder:defaults,reviewer:defaults");
const oneLineError = (p) => typeof p?.error === "string" && p.error.length > 0 && !/[\r\n]/.test(p.error);
check("4c order build goes to the builder and order review to the reviewer, with the list unchanged", names(route("order", ["build", "409,418"])) === "builder:order build 409,418" && names(route("order", ["review", "none"])) === "reviewer:order review none");
check("4d order with any other first word, or none, is refused in one line", ["docker", "reviews", "builder", "constructor", "toString", "__proto__", "", "build\nx"].every((w) => oneLineError(route("order", [w, "1"]))) && oneLineError(route("order", [])) && /"build" or "review"/.test(route("order", ["docker", "1"]).error), route("order", ["build\nx", "1"]));
check("4e log review with a PR number is read by the combined brain itself", JSON.stringify(route("log", ["review", "34"])) === JSON.stringify({ log: "review", n: "34" }) && route("log", ["review", "0034"]).n === "34");
check("4f log review refuses anything but one number of 1 to 6 digits", [["review"], ["review", ""], ["review", "34x"], ["review", "../34"], ["review", "-3"], ["review", "3.4"], ["review", "1234567"], ["review", " 34"], ["review", "34", "5"], ["review", "34\n"]].every((a) => oneLineError(route("log", a))));
check("4g log builder goes to the builder part with a plain name only", JSON.stringify(route("log", ["builder", "x"])) === JSON.stringify({ log: "builder", args: ["builder", "x"] }) && ["../x", "a/b", "..", "a b", "x;rm", "-x", "--builder-config", "--config"].every((id) => oneLineError(route("log", ["builder", id]))) && oneLineError(route("log", ["builder", "x", "y"])));
check("4h log of another kind, or with no kind, is refused in one line", oneLineError(route("log", ["run", "abc"])) && oneLineError(route("log", ["fix", "a.log"])) && oneLineError(route("log", ["handoff", "a.md"])) && oneLineError(route("log", [])));
check("4i a review run folder matches only its own PR number", isReviewRun("o-r-34-abcdef1", "34") && isReviewRun("o-r-34-abcdef1-2", "34") && isReviewRun("my-org-my.repo-34-0123456-10", "34") && !isReviewRun("o-r-134-abcdef1", "34") && !isReviewRun("o-r-34-abcdef1", "4") && !isReviewRun("o-34-x-9-abcdef1", "34") && !isReviewRun("o-r-34-abcdef1x", "34") && !isReviewRun("o-r-34-ABCDEF1", "34") && !isReviewRun("o-r-34-abcdef1", "3.") && !isReviewRun("o-r-34-abcdef1", ".*"));
check("4j the newest run wins by time, not by name, and no run gives null", newestReviewRun([{ name: "o-r-34-aaaaaaa", t: 1 }, { name: "o-r-34-aaaaaaa-10", t: 2 }, { name: "o-r-34-aaaaaaa-2", t: 3 }, { name: "o-r-134-bbbbbbb", t: 9 }], "34") === "o-r-34-aaaaaaa-2" && newestReviewRun([{ name: "o-r-134-bbbbbbb", t: 9 }], "34") === null && newestReviewRun([], "34") === null);
const fifty = Array.from({ length: 50 }, (_, i) => i + 1).join(",");
check("4k order takes exactly one list, none or up to 50 numbers, and refuses anything else in one line", names(route("order", ["review", fifty])) === `reviewer:order review ${fifty}` && [["review"], ["build", ""], ["review", "--config"], ["review", "/x"], ["review", "1;rm"], ["review", "1,,2"], ["review", "-1"], ["review", "1,"], ["review", "1234567"], ["review", `${fifty},51`], ["review", "1", "2"], ["review", "1\n"], ["review", "--config", "/x"], ["build", "none", "extra"]].every((a) => oneLineError(route("order", a))));
check("4l verbs and parts named after Object.prototype keys are refused, never routed", ["constructor", "toString", "__proto__", "hasOwnProperty", "valueOf"].every((v) => oneLineError(route(v, ["1"])) && oneLineError(route("pause", [v])) && oneLineError(route("stop", [v])) && oneLineError(route("resume", [v]))));

// ---- merging ----
const card = { severity: "low", owner: "auto", text: "GitHub limit", status: "paused" };
const m = mergeStates(
  { control: { builder: { state: "on" } }, builder: { eligible: 2 }, health: [{ name: "Builder tick" }], needsYou: [card, { severity: "high", owner: "you", text: "B" }], accounts: [{ key: "main", role: "builder", doingNow: ["build 5"] }], rules: { catalog: [{ key: "builder.x" }], values: { "builder.x": 1 } }, extra: { builds: [1], activity: [{ t: "2026-01-02T00:00:00Z", src: "builder", text: "b" }] } },
  { control: { reviews: { state: "paused" }, reviewFirst: [3] }, reviews: { headline: "h" }, health: [{ name: "Reviewer tick" }], needsYou: [card], accounts: [{ key: "main", role: "reviewer", doingNow: ["o/r#3"] }], rules: { catalog: [{ key: "reviewer.y" }], values: { "reviewer.y": 2 } }, extra: { verdicts: [2], activity: [{ t: "2026-01-03T00:00:00Z", src: "reviews", text: "r" }] } },
);
check("5 control, health and the two parts' own fields all appear", m.control.builder.state === "on" && m.control.reviews.state === "paused" && m.control.reviewFirst[0] === 3 && m.health.length === 2 && m.builder.eligible === 2 && m.reviews.headline === "h");
check("6 the shared card shows once and high severity comes first", m.needsYou.length === 2 && m.needsYou[0].text === "B", m.needsYou);
check("7 one account entry with both parts' work", m.accounts.length === 1 && m.accounts[0].doingNow.join() === "build 5,o/r#3", m.accounts);
check("8 one rules catalog and values; history keeps builds and verdicts; activity is one list, newest first", m.rules.catalog.length === 2 && m.rules.values["builder.x"] === 1 && m.rules.values["reviewer.y"] === 2 && m.extra.builds.length === 1 && m.extra.verdicts.length === 1 && m.extra.activity[0].src === "reviews", m);
check("9 a part that answered nothing still merges", mergeStates({}, { reviews: { headline: "h" } }).reviews.headline === "h" && mergeStates({}, {}).needsYou.length === 0);

// ---- the real brains, on temp folders ----
const root = tempDir("both-brain");
const bData = join(root, "b"), rData = join(root, "r");
mkdirSync(bData, { recursive: true }); mkdirSync(rData, { recursive: true });
const bCfg = join(root, "builder.json"), rCfg = join(root, "reviewer.json");
writeFileSync(bCfg, JSON.stringify({ repo: "o/r", assignee: "me", dataDir: bData }));
writeFileSync(rCfg, JSON.stringify({ repos: ["o/r"], trustedAuthors: ["me"], dataDir: rData }));
const flags = ["--builder-config", bCfg, "--reviewer-config", rCfg];
const env = { ...process.env, PITWALL_DATA: join(root, "pitwall") };
const read = (d) => { try { return JSON.parse(readFileSync(join(d, "control.json"), "utf8")); } catch { return {}; } };
let r = run(BOTH, [...flags, "--json"], env);
let s = {}; try { s = JSON.parse(r.out); } catch {}
check("10 --json: both parts in one state", r.code === 0 && s.control?.builder?.state === "on" && s.control?.reviews?.state === "on" && s.builder && s.reviews && s.health?.length >= 4 && s.rules?.catalog?.length >= 15, { code: r.code, err: r.err.slice(0, 300), out: r.out.slice(0, 200) });
r = run(BOTH, [...flags, "pause", "all"], env);
check("11 pause all pauses both", r.code === 0 && read(bData).state === "paused" && read(rData).state === "paused", { r, b: read(bData), rv: read(rData) });
r = run(BOTH, [...flags, "resume", "reviews"], env);
check("12 resume reviews wakes only the reviewer", r.code === 0 && read(rData).state === "on" && read(bData).state === "paused", { b: read(bData), rv: read(rData) });
run(BOTH, [...flags, "build", "12"], env); run(BOTH, [...flags, "review", "34"], env);
check("13 build goes to the builder's control file, review to the reviewer's", read(bData).buildFirst?.[0] === 12 && read(rData).reviewFirst?.[0] === 34 && !read(bData).reviewFirst && !read(rData).buildFirst, { b: read(bData), rv: read(rData) });
r = run(BOTH, [...flags, "set", "rule.reviewer.maxParallel", "3"], env);
const r2 = run(BOTH, [...flags, "set", "rule.builder.caps.startsPer24h", "9"], env);
const s2 = JSON.parse(run(BOTH, [...flags, "--json"], env).out);
check("14 set reaches the right part and shows in the merged values", r.code === 0 && r2.code === 0 && s2.rules.values["reviewer.maxParallel"] === 3 && s2.rules.values["builder.caps.startsPer24h"] === 9, s2.rules?.values);
check("15 a refused verb exits non-zero with a reason", (r = run(BOTH, [...flags, "pause", "docker"], env)).code === 1 && /builder/.test(r.out), r);
const before = JSON.stringify([read(bData), read(rData)]);
r = run(BOTH, [...flags, "order", "docker", "1"], env);
check("16 order with an unknown first word exits non-zero, says why, and changes no control file", r.code === 1 && /"build" or "review"/.test(r.out) && r.out.trim().split(/\r?\n/).length === 1 && JSON.stringify([read(bData), read(rData)]) === before, r);
r = run(BOTH, [...flags, "order", "build", "12"], env);
check("17 order build never reaches the reviewer and is not refused by the combined brain", !/"build" or "review"/.test(r.out) && JSON.stringify(read(rData)) === JSON.stringify(JSON.parse(before)[1]), { r, rv: read(rData) });
const runsDir = join(rData, "runs");
const mkRun = (name, text, secs) => { const d = join(runsDir, name); mkdirSync(d, { recursive: true }); if (text !== null) { writeFileSync(join(d, "run.log"), text); utimesSync(join(d, "run.log"), secs, secs); } };
mkRun("o-r-34-abcdef1", "old line\n", 1_700_000_000);
mkRun("o-r-34-abcdef1-2", JSON.stringify({ type: "system", subtype: "init", model: "opus" }) + "\nnew line\n", 1_700_000_200);
mkRun("o-r-34-abcdef1-10", "middle line\n", 1_700_000_100);
mkRun("o-r-34-abcdef1-3", null, 0);
mkRun("o-r-134-abcdef1", "other PR\n", 1_700_000_900);
mkRun("o-34-x-9-abcdef1", "other repo\n", 1_700_000_900);
r = run(BOTH, [...flags, "log", "review", "34"], env);
let lg = null; try { lg = JSON.parse(r.out); } catch {}
check("18 log review prints the newest run log of that PR as {name, lines}", r.code === 0 && lg?.name === "o-r-34-abcdef1-2/run.log" && lg.lines.length === 2 && lg.lines[1] === "new line" && JSON.parse(lg.lines[0]).subtype === "init", r);
r = run(BOTH, [...flags, "log", "review", "35"], env);
check("19 log review of a PR with no run exits non-zero with one plain line", r.code === 1 && /No review log for PR 35/.test(r.out) && !/^\{/.test(r.out.trim()), r);
const refused = [["log", "review", "../34"], ["log", "review", "34x"], ["log", "review"], ["log", "review", "1234567"], ["log", "watcher", "x"], ["log"]].map((a) => run(BOTH, [...flags, ...a], env));
check("20 refused log calls exit non-zero, print one line and never a log", refused.every((x) => x.code === 1 && x.out.trim().split(/\r?\n/).length === 1 && !/^\{/.test(x.out.trim()) && !/(old|new|middle) line|other (PR|repo)/.test(x.out)), refused);
r = run(BOTH, [...flags, "log", "builder", "x"], env);
let bl = null; try { bl = JSON.parse(r.out); } catch {}
check("21 log builder asks the builder part: its {name, lines} when it has a log verb, else one plain line", (r.code === 0 && Array.isArray(bl?.lines)) || (r.code === 1 && /^The builder part could not show that log: /.test(r.out.trim()) && r.out.trim().split(/\r?\n/).length === 1), r);
const ctlBefore = JSON.stringify([read(bData), read(rData)]);
r = run(BOTH, [...flags, "order", "review", "99"], env);
check("22 order review of a PR not waiting reaches the reviewer, which refuses it in one line and changes no control file", r.code === 1 && r.out.trim().split(/\r?\n/).length === 1 && !/needs "build" or "review"|needs one list/.test(r.out) && JSON.stringify([read(bData), read(rData)]) === ctlBefore, r);
const badOrders = [["order", "review", "--config", rCfg], ["order", "review", "1;rm"], ["order", "review"], ["order", "build", "1", "2"]].map((a) => run(BOTH, [...flags, ...a], env));
check("23 a bad order list is refused by the combined brain itself, in one line, with no control file changed", badOrders.every((x) => x.code === 1 && x.out.trim().split(/\r?\n/).length === 1 && /needs one list/.test(x.out)) && JSON.stringify([read(bData), read(rData)]) === ctlBefore, badOrders);
r = run(BOTH, [...flags, "order", "review", "none"], env);
check("24 order review none reaches the reviewer and clears its picks; the builder's control file is untouched", r.code === 0 && JSON.stringify(read(rData).reviewFirst) === "[]" && JSON.stringify(read(bData)) === JSON.stringify(JSON.parse(ctlBefore)[0]), { r, b: read(bData), rv: read(rData) });
const big = Array.from({ length: 450 }, (_, i) => `line ${i} ${"x".repeat(300)}`).join("\n") + "\n";
mkRun("o-r-77-abcdef1", big, 1_700_000_000);
r = run(BOTH, [...flags, "log", "review", "77"], env);
let lgBig = null; try { lgBig = JSON.parse(r.out); } catch {}
check("25 a log bigger than a pipe buffer comes out whole: valid JSON with the last 400 lines", r.code === 0 && r.out.length > 100_000 && lgBig?.lines?.length === 400 && lgBig.lines[0].startsWith("line 50 ") && lgBig.lines[399].startsWith("line 449 "), { code: r.code, len: r.out.length, err: r.err.slice(0, 300) });
let linked = false;
try {
  const secretFile = join(root, "secret.txt"), secretDir = join(root, "secret-run");
  writeFileSync(secretFile, "secret file line\n");
  mkdirSync(secretDir, { recursive: true });
  writeFileSync(join(secretDir, "run.log"), "secret dir line\n");
  mkdirSync(join(runsDir, "o-r-34-abcdef1-4"), { recursive: true });
  symlinkSync(secretFile, join(runsDir, "o-r-34-abcdef1-4", "run.log"));
  symlinkSync(secretDir, join(runsDir, "o-r-34-abcdef1-5"), "dir");
  utimesSync(secretFile, 1_700_000_999, 1_700_000_999);
  utimesSync(join(secretDir, "run.log"), 1_700_000_999, 1_700_000_999);
  linked = true;
} catch {}
r = run(BOTH, [...flags, "log", "review", "34"], env);
let lgLink = null; try { lgLink = JSON.parse(r.out); } catch {}
check("26 a run.log or a run folder that is a symbolic link is never read, even when it is the newest", !linked || (r.code === 0 && lgLink?.name === "o-r-34-abcdef1-2/run.log" && !/secret/.test(r.out)), { linked, r });
const flagIds = ["--builder-config", "--reviewer-config", "--config"].map((id) => run(BOTH, [...flags, "log", "builder", id], env));
check("27 a config flag after the verb is never read as the combined brain's own flag: log builder refuses it in one line", flagIds.every((x) => x.code === 1 && x.out.trim().split(/\r?\n/).length === 1 && /^log builder takes one plain name/.test(x.out.trim())), flagIds);
rmDir(root);

for (const c of checks) console.log(`${c.ok ? "ok  " : "FAIL"} ${c.name}${c.ok ? "" : ` got ${JSON.stringify(c.got)}`}`);
const bad = checks.filter((c) => !c.ok).length;
console.log(`${checks.length - bad}/${checks.length} passed`);
process.exit(bad ? 1 : 0);
