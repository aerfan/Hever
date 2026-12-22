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
  const until = new Date(Date.now() + 3600e3).toISOString();
  const ctx = { S: { reviews: { modelLimits: [{ model: "claude-fable-5-2", until, provider: "claude" }, { model: "old", until: new Date(Date.now() - 1000).toISOString(), provider: null }] } }, MP_IDS: false, MP_HINT: {}, hm: () => "1:00 AM", hmDay: () => "1:00 AM" };
  const f = runInNewContext(`${cut("function mpName(id)", "const mpHint")}\n${cut("function modelLimits()", "function slotsCutText")}\n({ modelLimitText, modelLimits })`, ctx);
  assert.equal(f.modelLimitText(), "Fable 5.2 at its limit, back 1:00 AM.");
  assert.equal(f.modelLimitText(null, true), "", "a limit no PR waits for stays off the Running tab");
  ctx.S.reviews.modelLimits[0].waiting = 2;
  assert.equal(f.modelLimitText(null, true), "Fable 5.2 at its limit, back 1:00 AM. 2 PRs wait for it.");
  assert.equal(f.modelLimitText("claude"), f.modelLimitText());
  assert.equal(f.modelLimits().length, 1, "an ended model limit is not shown");
  ctx.S.reviews.modelLimits = [{ model: "fable", until, provider: "claude" }];
  assert.equal(f.modelLimitText(), "Fable at its limit, back 1:00 AM.");
  ctx.S.reviews.modelLimits[0].resetsAt = until;
  assert.equal(f.modelLimitText(), "Fable at its limit, resets 1:00 AM, tries again 1:00 AM.");
  const sent = new Map(), h = runInNewContext(`${cut("const handled =", "// A card that was handed")}\nhandled`, { sent });
  const card = { actions: [{ verb: "alert-retry", args: ["o/r#1-abc1234", "o/r#2-abc1234"], hides: true }, { url: "u", label: "#1" }, { verb: "alert-dismiss", args: ["o/r#1-abc1234", "o/r#2-abc1234"], hides: true }] };
  assert.equal(h(card), false);
  sent.set("alert-dismiss:o/r#1-abc1234,o/r#2-abc1234", Date.now());
  assert.equal(h(card), true, "a dismissed card hides at once");
  sent.set("alert-dismiss:o/r#1-abc1234,o/r#2-abc1234", Date.now() - 200_000);
  assert.equal(h(card), false, "it comes back if the next state still has it");
  assert.match(cut('if (verb === "alert-dismiss" || verb === "alert-retry")', "\n"), /part\.split\(","\)/, "the card buttons send each alert key as its own argument");
}

{
  const ctx = { UI: { links: {} }, S: {}, V: el, esc, dayKey: (t) => String(t).slice(0, 10), dayName: (k) => k, hm: (t) => String(t).slice(11, 16), tidy: (s) => s, filter: "all", actDays: 2, olderRows: null };
  const activity = runInNewContext(`${cut("function collapseRepeats(rows)", "let setView")}\nactivity`, ctx);
  const ago = (d) => new Date(Date.now() - d * 864e5).toISOString();
  const long = "a long line " + "x".repeat(240);
  const cutAt = ago(0.2);
  const x = { activity: [{ t: ago(0.1), src: "reviews", text: "recent line" }, { t: cutAt, src: "autopilot", text: long.slice(0, 200) }] };
  const older = [{ t: cutAt, src: "autopilot", text: long }, { t: ago(4), src: "autopilot", text: "older line" }];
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
  r = draw(7, [{ t: ago(1), src: "autopilot", text: "autopilot only" }]);
  assert.match(r.act, /recent line/, "older rows from one source never hide the live rows of another");
  assert.match(r.act, /autopilot only/);
  assert.match(r.more, /No older lines were found/);
  r = draw(7, [{ t: ago(1), src: "autopilot", text: "autopilot only" }], "reviews");
  assert.match(r.act, /recent line/, "the Reviews filter still shows the live reviews in the 7-day view");
  assert.ok(!/autopilot only/.test(r.act));
  r = draw(2, older);
  assert.match(r.act, /recent line/, "the 2-day view uses the live rows");
  assert.ok(!/older line/.test(r.act));
  x.activity = [];
  r = draw(7, []);
  assert.match(r.act, /Nothing in the last 2 days\./);
}

{
  const box = { innerHTML: "" };
  const ctx = { $: (id) => (id === "setup" ? box : el(id)), S: {}, esc, location: { hostname: "127.0.0.1" } };
  const show = runInNewContext(`${cut("function setupPage() {", '$("dlgClose")')}\n(setup) => { S = { setup }; setupPage(); setupPill(); return $("setup").innerHTML; }`, ctx);
  let h = show({ reason: "none" });
  assert.ok(!h.includes("undefined"));
  assert.match(h, /No brain is set/);
  assert.match(h, /reviewer\/brain\.mjs/);
  assert.ok(!/did not start/.test(h));
  assert.equal(el("setupPill").textContent, "No brain is set");
  h = show({ reason: "fails", detail: "exit 1 <boom>" });
  assert.match(h, /The agents' controller did not start/);
  assert.match(h, /exit 1 &lt;boom&gt;/, "the brain's error is shown escaped");
  assert.equal(el("setupPill").textContent, "The brain did not start");
}

const base = mkdtempSync(join(tmpdir(), "pitwall-panel-"));
let server = null;
try {
  const DATA = join(base, "data"), logs = join(base, "logs"), brainFile = join(base, "brain.mjs"), brainCalls = join(base, "brain-calls.txt");
  for (const d of ["autopilot/handoffs", "watcher"]) mkdirSync(join(logs, d), { recursive: true });
  mkdirSync(DATA, { recursive: true });
  writeFileSync(join(logs, "autopilot", "handoffs", "pack-1.md"), "2026-12-12T10:00:00Z handoff 7 written\n");
  writeFileSync(brainCalls, "");
  const day = 864e5, at = (n) => new Date(Date.now() - n * day).toISOString();
  const state = { control: {}, settings: {}, extra: {
    activity: [{ t: at(0.1), src: "reviews", text: "recent" }],
    activityAll: [...Array.from({ length: 5000 }, (_, i) => ({ t: at(25), src: "autopilot", text: `filler ${i}` })), { t: at(5), src: "autopilot", text: "five days" }, { t: at(1), src: "reviews", text: "one day" }, { t: at(20), src: "autopilot", text: "twenty days" }, { t: "not a time", src: "x", text: "bad" }, "junk", null],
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
    paths: { autopilot: join(logs, "autopilot"), watcher: join(logs, "watcher") } }));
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
  l = await get("/api/log?kind=handoff&id=pack-1.md");
  assert.equal(l.code, 200);
  assert.equal(l.body.name, "pack-1.md", "a log file that exists is read from disk");
  assert.match(l.body.lines[0], /handoff 7 written/);
  l = await get("/api/log?kind=events&id=x");
  assert.equal(l.code, 404);
  assert.equal(l.body.error, "No log yet.");
  for (const q of ["kind=..%2F..%2Fetc&id=x", "kind=watcher&id=..%2F..%2Fx", "kind=run&id=..%2Fx", "kind=1bad&id=x", "kind=watcher&id=..", "kind=notes&id=a..b"]) {
    const r = await get(`/api/log?${q}`);
    assert.equal(r.code, 404, `refused: ${q}`);
  }
  const asked = readFileSync(brainCalls, "utf8").split("\n").filter((x) => x.startsWith("log "));
  assert.deepEqual(asked, ["log watcher x", "log events x"], "the brain is asked only for a missing log with a safe kind and id");
  console.log("panel selftest: ok (activity fallback, no-brain page, activityAll, missing logs ask the brain)");
} finally {
  if (server) { server.kill("SIGTERM"); await new Promise((r) => { server.once("exit", r); setTimeout(r, 3000); }); }
  rmSync(base, { recursive: true, force: true });
}
