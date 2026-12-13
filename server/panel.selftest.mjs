import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import * as demo from "./demo.mjs";

const page = readFileSync(new URL("./index.html", import.meta.url), "utf8");
const cut = (from, to) => { const a = page.indexOf(from), b = page.indexOf(to, a); assert.ok(a >= 0 && b > a, `page has ${from}`); return page.slice(a, b); };
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const nodes = new Map();
const el = (id) => { if (!nodes.has(id)) nodes.set(id, { html: "", hidden: false }); return nodes.get(id); };

{
  const ctx = { S: null, $: el, V: el, esc, qh: () => "", isLocal: () => false, document: { activeElement: null }, limitsHidden: false };
  ctx.hidesLimits = () => ctx.limitsHidden;
  const settings = runInNewContext(`${cut("function settings()", "\nfunction render()")}\nsettings`, ctx);
  const draw = (s, hidden = false) => { ctx.S = s; ctx.limitsHidden = hidden; el("settings").hidden = false; el("settings").html = "stale"; settings(); return el("settings"); };
  const selects = (h) => (h.match(/<select /g) ?? []).length;
  for (const [name, s] of [["no settings", {}], ["empty settings", { settings: {} }], ["other keys only", { settings: { "rule.x": 1 } }]]) {
    const c = draw(s);
    assert.equal(c.hidden, true, `${name}: the card is not drawn`);
    assert.equal(c.html, "", `${name}: no rows with made-up values`);
  }
  assert.equal(draw({ settings: { "review.model": "opus" } }, true).hidden, true, "the Jobs at once card needs review.slots");
  let c = draw({ settings: { "review.slots": 3 } }, true);
  assert.equal(c.hidden, false);
  assert.match(c.html, /Jobs at once/);
  assert.equal(selects(c.html), 1);
  assert.match(c.html, /<option selected>3<\/option>/);
  c = draw({ settings: structuredClone(demo.state().settings), modelChoices: demo.state().modelChoices });
  assert.match(c.html, /Models and jobs at once/);
  assert.equal(selects(c.html), 5);
  assert.match(c.html, /data-set="review\.model"><option >fable<\/option><option selected>opus<\/option>/, "the brain's review model is the selected one");
  assert.match(c.html, /data-set="review\.slots"><option >1<\/option><option selected>2<\/option>/);
  c = draw({ settings: { "review.model": "opus" } });
  assert.equal(selects(c.html), 1, "only the rows the brain sent");
  assert.ok(!/Reviews side by side/.test(c.html));
  c = draw({ settings: { "review.slots": 1 } });
  assert.match(c.html, /Jobs at once/);
  assert.ok(!/Models and jobs at once/.test(c.html));
  c = draw({ settings: { "review.model": "opus-max" } });
  assert.match(c.html, /<option selected>opus-max<\/option>/, "a value outside the list shows as itself");
  c = draw({ settings: { "review.model": "<b>x</b>" }, modelChoices: ["<i>m</i>"] });
  assert.ok(!c.html.includes("<b>x</b>") && !c.html.includes("<i>m</i>"), "values and model choices are escaped");
}

{
  const ctx = { V: el, esc, dayKey: (t) => String(t).slice(0, 10), dayName: (k) => k, hm: (t) => String(t).slice(11, 16), tidy: (s) => s, filter: "all", actDays: 2, olderRows: null };
  const activity = runInNewContext(`${cut("function collapseRepeats(rows)", "let setView")}\nactivity`, ctx);
  const ago = (d) => new Date(Date.now() - d * 864e5).toISOString();
  const long = "a long line " + "x".repeat(240);
  const x = { activity: [{ t: ago(0.1), src: "reviews", text: "recent line" }, { t: ago(0.2), src: "builder", text: long.slice(0, 200) }] };
  const older = [{ t: ago(0.2), src: "builder", text: long }, { t: ago(4), src: "builder", text: "older line" }];
  const draw = (days, rows, f = "all") => { ctx.actDays = days; ctx.olderRows = rows; ctx.filter = f; activity(x); return { act: el("act").html, more: el("actMore").html }; };
  const count = (h, re) => (h.match(re) ?? []).length;
  let r = draw(7, []);
  assert.match(r.act, /recent line/, "an empty 7-day answer falls back to the recent rows");
  assert.match(r.more, /No older lines were found, so this shows the last 2 days\./);
  r = draw(30, null);
  assert.match(r.act, /recent line/);
  r = draw(7, older);
  assert.match(r.act, /older line/);
  assert.match(r.act, /recent line/, "the longer view keeps every row the 2-day view has");
  assert.equal(count(r.act, /a long line/g), 1, "a line the brain cut at 200 characters is shown once");
  assert.ok(r.act.indexOf("recent line") < r.act.indexOf("older line"), "newest first");
  assert.match(r.more, /Showing the last 7 days\./);
  r = draw(7, [{ t: ago(1), src: "builder", text: "builder only" }]);
  assert.match(r.act, /recent line/, "older rows from one source never hide the live rows of another");
  assert.match(r.act, /builder only/);
  assert.match(r.more, /No older lines were found/);
  r = draw(7, [{ t: ago(1), src: "builder", text: "builder only" }], "reviews");
  assert.match(r.act, /recent line/, "the Reviews filter still shows the live reviews in the 7-day view");
  assert.ok(!/builder only/.test(r.act));
  r = draw(2, older);
  assert.match(r.act, /recent line/, "the 2-day view uses the live rows");
  assert.ok(!/older line/.test(r.act));
  x.activity = [];
  r = draw(7, []);
  assert.match(r.act, /Nothing in the last 2 days\./);
}

{
  const box = { innerHTML: "" };
  const ctx = { $: (id) => (id === "setup" ? box : el(id)), S: { extra: { port: 47800 } }, esc, when: (t) => String(t), location: { hostname: "127.0.0.1", port: "47800" } };
  const show = runInNewContext(`${cut("let SU = null", 'document.addEventListener("input"')}\n(s) => { SU = s; setupPage(); }`, ctx);
  const draw = (over) => {
    show({ tools: { list: [], ok: true, login: "octo" }, project: { state: "ok", values: { repo: "octo/hello", assignee: "octo", label: "pitwall", checkout: "/w/hello" }, problems: [], saved: true, file: "/d/builder.config.json", suggest: "/h/pitwall-work" },
      dry: { state: "ok", ok: true, at: "2026-12-12T10:00:00Z", report: [], wouldStart: null }, brainOn: false, on: false, platform: "darwin", models: ["sonnet"], ...over });
    return box.innerHTML;
  };
  const launchd = { kind: "launchd", label: "com.pitwall.builder", plist: "/h/Library/LaunchAgents/com.pitwall.builder.plist", stop: "launchctl bootout gui/501/com.pitwall.builder", exists: true, cron: false, line: "x" };
  let h = draw({ schedule: { kind: "cron", exists: false, line: "*/5 * * * * node tick.mjs # pitwall-builder /d" } });
  assert.ok(!h.includes("undefined"), "the old server's cron shape still draws");
  assert.match(h, /Adds this line to your crontab/);
  assert.match(h, /data-su="enable"/);
  h = draw({ schedule: launchd, brain: "both", brainOn: true, on: true });
  assert.ok(!h.includes("undefined"));
  assert.match(h, /The launchd agent <b>com\.pitwall\.builder<\/b> runs it every 5 minutes/);
  assert.match(h, /combined one \(brains\/both\.mjs\)/);
  assert.match(h, /launchctl bootout gui\/501\/com\.pitwall\.builder/);
  assert.ok(!/data-su="enable"/.test(h), "no Turn it on while launchd runs it");
  assert.ok(!/data-su="disable"/.test(h), "no Turn it off for an agent Pitwall did not make");
  assert.ok(!/crontab/.test(h));
  h = draw({ schedule: { ...launchd, cron: true }, brain: "both", brainOn: true, on: true });
  assert.match(h, /Pitwall's own cron line also runs the builder/);
  assert.match(h, /data-su="disable" data-ask="cron"/);
  h = draw({ schedule: { kind: "cron", exists: false, cron: false, line: "x" }, brain: "bothOther" });
  assert.match(h, /with another builder config, so Turn it on changes nothing/);
  assert.ok(!/Remove the old schedule/.test(h));
  assert.ok(!/data-su="enable"/.test(h), "no Turn it on that would only be refused");
  assert.equal((h.match(/data-su="check"/g) ?? []).length, 2, "Check again in step 4 too");
  h = draw({ schedule: { ...launchd, loaded: false, exists: false, stop: null, start: "launchctl bootstrap gui/501 /h/Library/LaunchAgents/com.pitwall.builder.plist" }, brain: "both", brainOn: true, on: false });
  assert.ok(!h.includes("undefined"));
  assert.match(h, /is not loaded now\. Pitwall did not make that agent, so it adds no cron line beside it/);
  assert.match(h, /To start it, run this in a terminal/);
  assert.match(h, /data-copy="launchctl bootstrap gui\/501 /);
  assert.ok(!/data-su="enable"/.test(h), "no Turn it on while a stopped agent owns the schedule");
  assert.ok(!/bootout/.test(h));
  h = draw({ schedule: { kind: "cron", exists: false, cron: false, line: "x" }, brain: "both", brainOn: true });
  assert.ok(!/Remove the old schedule/.test(h), "nothing to remove for a both.mjs brain without a schedule");
  h = draw({ schedule: { kind: "cron", exists: false, cron: false, line: "x" }, brain: "builder", brainOn: true });
  assert.match(h, /Remove the old schedule/);
  h = draw({ schedule: { kind: "schtasks", name: "Pitwall builder", exists: true, status: "Ready" }, brain: "builder", brainOn: true, on: true, platform: "win32" });
  assert.ok(!h.includes("undefined"));
  assert.match(h, /Creates the Windows task <b>Pitwall builder<\/b>/);
  assert.match(h, /data-su="disable"/);
}

const base = mkdtempSync(join(tmpdir(), "pitwall-panel-"));
let server = null;
try {
  const DATA = join(base, "data"), logs = join(base, "logs"), brainFile = join(base, "brain.mjs"), brainCalls = join(base, "brain-calls.txt");
  for (const d of ["autopilot", "watcher", "builder", "runs", "reviews"]) mkdirSync(join(logs, d), { recursive: true });
  mkdirSync(DATA, { recursive: true });
  writeFileSync(join(logs, "builder", "builder.log"), "2026-12-12T10:00:00Z build 7 started\n");
  writeFileSync(brainCalls, "");
  const day = 864e5, at = (n) => new Date(Date.now() - n * day).toISOString();
  const state = { control: {}, settings: {}, extra: {
    activity: [{ t: at(0.1), src: "reviews", text: "recent" }],
    activityAll: [...Array.from({ length: 5000 }, (_, i) => ({ t: at(25), src: "builder", text: `filler ${i}` })), { t: at(5), src: "builder", text: "five days" }, { t: at(1), src: "reviews", text: "one day" }, { t: at(20), src: "builder", text: "twenty days" }, { t: "not a time", src: "x", text: "bad" }, "junk", null],
  } };
  writeFileSync(brainFile, [
    `import { appendFileSync } from "node:fs";`,
    `const a = process.argv.slice(2);`,
    `appendFileSync(${JSON.stringify(brainCalls)}, a.join(" ") + "\\n");`,
    `if (a[0] === "--json") process.stdout.write(${JSON.stringify(JSON.stringify(state))} + "\\n");`,
    `else if (a[0] === "log" && a[1] === "watcher") console.log(JSON.stringify({ name: "watcher from the brain", lines: ["one", "two"] }));`,
    `else { console.log(a[0] + " is not supported by this brain"); process.exitCode = 1; }`,
  ].join("\n"));
  writeFileSync(join(DATA, "config.json"), JSON.stringify({ brain: [process.execPath, brainFile], port: 47861,
    paths: { autopilot: join(logs, "autopilot"), watcher: join(logs, "watcher"), builder: join(logs, "builder"), buildRuns: join(logs, "runs"), reviewRuns: join(logs, "reviews") } }));
  server = spawn(process.execPath, [fileURLToPath(new URL("./server.mjs", import.meta.url)), "--port", "47861"], { env: { ...process.env, PITWALL_DATA: DATA, PITWALL_DEMO: "" }, stdio: "ignore" });
  let port = null;
  for (let i = 0; i < 100 && !port; i++) {
    await new Promise((r) => setTimeout(r, 100));
    if (existsSync(join(DATA, "port.txt"))) port = Number(readFileSync(join(DATA, "port.txt"), "utf8").trim()) || null;
  }
  assert.ok(port && port >= 47861 && port <= 47881, "the test server started on its own port");
  const get = async (p) => { const r = await fetch(`http://127.0.0.1:${port}${p}`); return { code: r.status, body: await r.json() }; };
  const st = (await get("/api/state")).body;
  assert.equal(st.extra.activity[0].text, "recent");
  assert.ok(!JSON.stringify(st).includes("twenty days"), "30 days of activity are not pushed with every state");
  let a = (await get("/api/activity?days=7")).body;
  assert.deepEqual(a.rows.map((r) => r.text), ["one day", "five days"], "the brain's activityAll answers Show 7 days, newest first, bad rows dropped");
  a = (await get("/api/activity?days=30")).body;
  assert.deepEqual(a.rows.slice(0, 3).map((r) => r.text), ["one day", "five days", "twenty days"], "the newest rows are kept when a brain sends more than 5000, oldest first");
  assert.equal(a.rows.length, 3000);
  let l = await get("/api/log?kind=watcher&id=x");
  assert.equal(l.code, 200);
  assert.equal(l.body.name, "watcher from the brain", "a missing watcher.log asks the brain");
  assert.deepEqual(l.body.lines, ["one", "two"]);
  l = await get("/api/log?kind=builder&id=x");
  assert.equal(l.code, 200);
  assert.equal(l.body.name, "builder.log", "a log file that exists is read from disk");
  assert.match(l.body.lines[0], /build 7 started/);
  l = await get("/api/log?kind=events&id=x");
  assert.equal(l.code, 404);
  assert.equal(l.body.error, "No log yet.");
  for (const q of ["kind=..%2F..%2Fetc&id=x", "kind=watcher&id=..%2F..%2Fx", "kind=run&id=..%2Fx", "kind=1bad&id=x", "kind=watcher&id=..", "kind=notes&id=a..b"]) {
    const r = await get(`/api/log?${q}`);
    assert.equal(r.code, 404, `refused: ${q}`);
  }
  const asked = readFileSync(brainCalls, "utf8").split("\n").filter((x) => x.startsWith("log "));
  assert.deepEqual(asked, ["log watcher x", "log events x"], "the brain is asked only for a missing log with a safe kind and id");
  console.log("panel selftest: ok (settings card only with the brain's keys, activity fallback, activityAll, missing logs ask the brain)");
} finally {
  if (server) { server.kill("SIGTERM"); await new Promise((r) => { server.once("exit", r); setTimeout(r, 3000); }); }
  rmSync(base, { recursive: true, force: true });
}
