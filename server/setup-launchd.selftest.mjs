import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { makeSetup } from "./setup.mjs";

const CODE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(CODE, "..");
const TICK = join(ROOT, "builder", "tick.mjs"), BOTH = join(ROOT, "brains", "both.mjs"), BRAINJS = join(ROOT, "builder", "brain.mjs");
const base = mkdtempSync(join(tmpdir(), "pitwall-setup-"));
const readJson = (f, d) => { try { return JSON.parse(readFileSync(f, "utf8")); } catch { return d; } };

function world(name, { platform = "darwin", brain, agents = [], loaded = [], cron = null, task = false } = {}) {
  const dir = join(base, name), DATA = join(dir, "data"), HOME = join(dir, "home"), checkout = join(dir, "checkout");
  const agentsDir = join(HOME, "Library", "LaunchAgents");
  mkdirSync(join(checkout, ".git"), { recursive: true });
  mkdirSync(DATA, { recursive: true });
  mkdirSync(agentsDir, { recursive: true });
  const BCFG = join(DATA, "builder.config.json"), CFG = join(DATA, "config.json"), MARK = `# pitwall-builder ${DATA}`;
  writeFileSync(BCFG, JSON.stringify({ repo: "octo/hello", assignee: "octo", checkout }));
  const rev = createHash("sha256");
  for (const f of [BCFG, join(DATA, "route-settings.json"), join(DATA, "settings.json")]) rev.update(f).update(existsSync(f) ? readFileSync(f) : "missing");
  writeFileSync(join(DATA, "setup.json"), JSON.stringify({ dry: { ok: true, configAt: statSync(BCFG).mtimeMs, revision: rev.digest("hex") } }));
  if (brain) writeFileSync(CFG, JSON.stringify({ port: 47800, brain: brain(BCFG, DATA) }, null, 2) + "\n");
  const plists = new Map();
  for (const a of agents) {
    const file = join(agentsDir, a.file);
    const args = a.args(BCFG);
    writeFileSync(file, `<plist><dict><key>Label</key><string>${a.label}</string><key>ProgramArguments</key><array>${args.map((x) => `<string>${x}</string>`).join("")}</array></dict></plist>\n`);
    plists.set(file, { label: a.label, args });
  }
  let tab = cron == null ? null : cron.replaceAll("{MARK}", MARK).replaceAll("{TICK}", TICK);
  let taskOn = task;
  const calls = [], spawns = [], brains = [];
  const ok = (out = "") => ({ ok: true, missing: false, timedOut: false, out, err: "" });
  const no = (err) => ({ ok: false, missing: false, timedOut: false, out: "", err });
  const run = (cmd, args, opts) => {
    assert.equal(typeof cmd, "string");
    assert.ok(Array.isArray(args) && args.every((x) => typeof x === "string"), "every command gets an argument list");
    calls.push([cmd, ...args]);
    if (cmd === "crontab" && args[0] === "-l") return tab == null ? no("no crontab for octo") : ok(tab);
    if (cmd === "crontab" && args[0] === "-") { tab = opts.input; return ok(); }
    if (cmd === "plutil") {
      const p = plists.get(args.at(-1));
      if (!p) return no("plutil: no such file");
      if (args[1] === "ProgramArguments") return ok(JSON.stringify(p.args));
      if (args[1] === "Label") return ok(p.label + "\n");
      return no("plutil: unknown key");
    }
    if (cmd === "launchctl") return args[0] === "print" && loaded.some((l) => args[1] === `gui/501/${l}`) ? ok("state = not running\n") : no("Could not find service");
    if (cmd === "schtasks" && args[0] === "/Query") return taskOn ? ok('"Pitwall builder","12:05:00","Ready"\n') : no("ERROR: The system cannot find the file specified.");
    if (cmd === "schtasks" && args[0] === "/Delete") { taskOn = false; return ok(); }
    if (cmd === "schtasks" && args[0] === "/Create") { taskOn = true; return ok(); }
    if (cmd === "where") return ok(`C:\\bin\\${args[0]}.exe\n`);
    if (/(^|\\)(git|gh|claude)(\.exe)?$/.test(cmd)) {
      if (args[0] === "api") return ok("octo\n");
      if (args[0] === "auth" && /claude/.test(cmd)) return ok('{"loggedIn":true}');
      return ok(`${cmd} 1.0.0\n`);
    }
    return no(`fake: no ${cmd}`);
  };
  const s = makeSetup({ DATA, CODE, readConfig: () => readJson(CFG, {}), onBrain: (b) => brains.push(b),
    sys: { platform, home: HOME, uid: 501, run, spawn: (...a) => { spawns.push(a); return { unref() {} }; } } });
  const bytes = () => (existsSync(CFG) ? readFileSync(CFG, "utf8") : null);
  return { s, DATA, BCFG, CFG, MARK, calls, spawns, brains, bytes, cron: () => tab, wrote: () => calls.filter((c) => c[0] === "crontab" && c[1] === "-") };
}
const step = async (w, name) => (await w.s.handle(name, {})).body;
const agent = (label = "com.pitwall.builder", args = (cfg) => ["/opt/homebrew/bin/node", TICK, "--config", cfg]) => ({ file: `${label}.plist`, label, args });
const bothBrain = (cfg) => ["node", BOTH, "--builder-config", cfg, "--reviewer-config", "/x/reviewer.config.json"];

try {
  {
    const w = world("both-launchd", { brain: bothBrain, agents: [agent(), agent("com.other.thing", () => ["/bin/echo", "tick.mjs"])], loaded: ["com.pitwall.builder", "com.other.thing"] });
    const before = w.bytes();
    const st = await w.s.status(true);
    assert.equal(st.brain, "both");
    assert.equal(st.brainOn, true);
    assert.equal(st.schedule.kind, "launchd");
    assert.equal(st.schedule.label, "com.pitwall.builder");
    assert.equal(st.schedule.stop, "launchctl bootout gui/501/com.pitwall.builder");
    assert.equal(st.schedule.cron, false);
    assert.equal(st.on, true, "a both.mjs brain with this builder config and a loaded launchd agent count as on");
    const on = await step(w, "enable");
    assert.equal(on.ok, true, on.output);
    assert.match(on.output, /launchd agent com\.pitwall\.builder/);
    assert.equal(w.bytes(), before, "Turn it on never rewrites a both.mjs brain");
    assert.deepEqual(w.brains, []);
    assert.deepEqual(w.wrote(), [], "no cron line is added while launchd runs the tick");
    assert.deepEqual(w.spawns, [], "no extra tick is started while launchd runs the tick");
    const off = await step(w, "disable");
    assert.equal(off.ok, true);
    assert.match(off.output, /still runs every 5 minutes from the launchd agent com\.pitwall\.builder/);
    assert.match(off.output, /launchctl bootout gui\/501\/com\.pitwall\.builder/);
    assert.equal(w.bytes(), before, "Turn it off never removes a both.mjs brain");
    assert.deepEqual(w.wrote(), []);
    assert.equal(off.status.on, true);
    assert.ok(!w.calls.some((c) => c[0] === "launchctl" && c[1] !== "print"), "the launchd agent is only read, never changed");
  }
  {
    const w = world("both-launchd-stray-cron", { brain: bothBrain, agents: [agent()], loaded: ["com.pitwall.builder"], cron: "0 1 * * * /usr/bin/true\n*/5 * * * * node {TICK} {MARK}\n" });
    const before = w.bytes();
    const st = await w.s.status(false);
    assert.equal(st.on, true);
    assert.equal(st.schedule.cron, true, "Pitwall's own cron line is reported beside the launchd agent");
    const off = await step(w, "disable");
    assert.equal(off.ok, true);
    assert.match(off.output, /^Removed Pitwall's own cron line\./);
    assert.equal(w.wrote().length, 1);
    assert.ok(!w.cron().includes(w.MARK), "the cron line is gone");
    assert.ok(w.cron().includes("0 1 * * * /usr/bin/true"), "other cron lines stay");
    assert.equal(w.bytes(), before);
    assert.equal(off.status.on, true);
    assert.equal(off.status.schedule.cron, false);
  }
  {
    const w = world("both-eq-cron", { brain: (cfg, data) => ["node", BOTH, `--builder-config=${data}/./builder.config.json`] });
    const before = w.bytes();
    const st = await w.s.status(false);
    assert.equal(st.brain, "both", "--builder-config=<file> counts, with the path normalised");
    assert.equal(st.schedule.kind, "cron");
    assert.equal(st.on, false, "no schedule yet");
    const on = await step(w, "enable");
    assert.equal(on.ok, true, on.output);
    assert.equal(w.bytes(), before, "the both.mjs brain stays");
    assert.deepEqual(w.brains, []);
    assert.equal(w.wrote().length, 1);
    assert.ok(w.cron().includes(w.MARK));
    assert.equal(w.spawns.length, 1);
    assert.deepEqual(w.spawns[0][1], [TICK, "--config", w.BCFG]);
    assert.equal(on.status.on, true);
    const off = await step(w, "disable");
    assert.equal(off.ok, true);
    assert.match(off.output, /keeps its combined brain/);
    assert.equal(w.bytes(), before, "disable keeps the both.mjs brain");
    assert.ok(!w.cron().includes(w.MARK));
    assert.equal(off.status.on, false);
  }
  {
    const w = world("both-elsewhere", { brain: (cfg) => ["/usr/local/bin/node", "/elsewhere/pitwall/brains/both.mjs", "--builder-config", cfg], agents: [agent()], loaded: ["com.pitwall.builder"] });
    const before = w.bytes();
    assert.equal((await w.s.status(false)).brain, "both");
    const on = await step(w, "enable");
    assert.equal(on.ok, true);
    assert.equal(w.bytes(), before, "a both.mjs brain from another checkout is never replaced either");
  }
  for (const [name, brain] of [["both-other", (cfg) => ["node", BOTH, "--builder-config", "/somewhere/else.json"]], ["both-none", () => ["node", BOTH]]]) {
    const w = world(name, { brain, agents: [agent()], loaded: ["com.pitwall.builder"] });
    const before = w.bytes();
    const st = await w.s.status(false);
    assert.equal(st.brain, "bothOther");
    assert.equal(st.brainOn, false);
    assert.equal(st.on, false);
    const on = await step(w, "enable");
    assert.equal(on.ok, false, "Turn it on refuses a both.mjs brain with another builder config");
    assert.match(on.output, /changes nothing/);
    assert.equal(w.bytes(), before);
    assert.deepEqual(w.brains, []);
    assert.deepEqual(w.wrote(), []);
    assert.deepEqual(w.spawns, []);
    const off = await step(w, "disable");
    assert.equal(w.bytes(), before, "disable never removes a both.mjs brain");
    assert.equal(off.ok, true);
  }
  {
    const w = world("builder-cron", { brain: (cfg) => ["node", BRAINJS, "--config", cfg] });
    const st = await w.s.status(false);
    assert.equal(st.brain, "builder");
    assert.equal(st.on, false);
    const on = await step(w, "enable");
    assert.equal(on.ok, true);
    assert.equal(w.wrote().length, 1);
    assert.ok(w.cron().includes(w.MARK));
    assert.equal(w.spawns.length, 1);
    assert.deepEqual(readJson(w.CFG, {}).brain.slice(1), [BRAINJS, "--config", w.BCFG]);
    assert.equal(readJson(w.CFG, {}).port, 47800, "other config.json keys stay");
    assert.equal(on.status.on, true);
    const off = await step(w, "disable");
    assert.equal(off.ok, true);
    assert.match(off.output, /shows Setup again/);
    assert.equal(readJson(w.CFG, {}).brain, undefined, "the starter builder brain is removed");
    assert.deepEqual(w.brains.at(-1), null);
    assert.ok(!w.cron().includes(w.MARK));
    assert.equal(off.status.on, false);
  }
  {
    const w = world("none-launchd", { agents: [agent()], loaded: ["com.pitwall.builder"] });
    const on = await step(w, "enable");
    assert.equal(on.ok, true);
    assert.deepEqual(w.wrote(), []);
    assert.deepEqual(w.spawns, []);
    assert.deepEqual(readJson(w.CFG, {}).brain.slice(1), [BRAINJS, "--config", w.BCFG]);
    assert.equal(on.status.on, true);
    const off = await step(w, "disable");
    assert.equal(off.ok, true);
    assert.ok(readJson(w.CFG, {}).brain, "the brain stays while the launchd agent still runs the builder");
  }
  const refused = [
    ["agent-other-config", { agents: [agent("com.pitwall.builder", () => ["/opt/homebrew/bin/node", TICK, "--config", "/other/builder.config.json"])], loaded: ["com.pitwall.builder"] }],
    ["agent-no-config", { agents: [agent("com.pitwall.builder", () => ["/opt/homebrew/bin/node", TICK])], loaded: ["com.pitwall.builder"] }],
    ["agent-other-tick", { agents: [agent("com.pitwall.builder", (cfg) => ["/opt/homebrew/bin/node", "/other/builder/tick.mjs", "--config", cfg])], loaded: ["com.pitwall.builder"] }],
    ["agent-shell", { agents: [agent("com.pitwall.builder", (cfg) => ["/bin/sh", "-c", `node ${TICK} --config ${cfg}`])], loaded: ["com.pitwall.builder"] }],
    ["agent-bad-label", { agents: [agent("bad label;rm -rf x")], loaded: ["bad label;rm -rf x"] }],
  ];
  for (const [name, opt] of refused) {
    const w = world(name, { brain: bothBrain, ...opt });
    const st = await w.s.status(false);
    assert.equal(st.schedule.kind, "cron", `${name}: not counted as the schedule`);
    assert.equal(st.on, false, `${name}: not on`);
    assert.ok(!w.calls.some((c) => c[0] === "launchctl" && /\s|;/.test(c[2] ?? "")), `${name}: no odd label reaches launchctl`);
  }
  {
    const w = world("agent stopped", { brain: bothBrain, agents: [agent()], loaded: [] });
    const before = w.bytes();
    const st = await w.s.status(false);
    assert.equal(st.schedule.kind, "launchd", "a matching agent that is not loaded is still the schedule");
    assert.equal(st.schedule.loaded, false);
    assert.equal(st.schedule.exists, false);
    assert.equal(st.schedule.stop, null);
    const plist = join(w.DATA, "..", "home", "Library", "LaunchAgents", "com.pitwall.builder.plist");
    assert.equal(st.schedule.start, `launchctl bootstrap gui/501 '${plist}'`, "the start command quotes a path with a space");
    assert.equal(st.on, false);
    const on = await step(w, "enable");
    assert.equal(on.ok, false, "Turn it on refuses while the agent is stopped");
    assert.match(on.output, /not loaded now, so Pitwall adds no cron line/);
    assert.equal(w.bytes(), before);
    assert.deepEqual(w.wrote(), [], "no cron line beside a stopped launchd agent");
    assert.deepEqual(w.spawns, []);
    assert.deepEqual(w.brains, []);
    const off = await step(w, "disable");
    assert.equal(off.ok, true);
    assert.match(off.output, /is not loaded now, and Pitwall leaves it as it is/);
    assert.equal(w.bytes(), before);
    assert.ok(!w.calls.some((c) => c[0] === "launchctl" && c[1] !== "print"), "a stopped agent is never started or changed");
  }
  {
    const w = world("agent-loaded-wins", { brain: bothBrain, agents: [agent("a.old.builder"), agent()], loaded: ["com.pitwall.builder"] });
    const st = await w.s.status(false);
    assert.equal(st.schedule.label, "com.pitwall.builder", "a loaded agent wins over a stopped one");
    assert.equal(st.schedule.loaded, true);
    assert.equal(st.schedule.start, null);
    assert.equal(st.on, true);
  }
  {
    const w = world("empty-brain", { brain: () => [] });
    assert.equal((await w.s.status(false)).brain, null, "an empty brain list counts as no brain");
    const on = await step(w, "enable");
    assert.equal(on.ok, true, on.output);
    assert.deepEqual(readJson(w.CFG, {}).brain.slice(1), [BRAINJS, "--config", w.BCFG]);
  }
  {
    const w = world("linux", { platform: "linux", brain: bothBrain, agents: [agent()], loaded: ["com.pitwall.builder"] });
    const st = await w.s.status(false);
    assert.equal(st.schedule.kind, "cron");
    assert.ok(!w.calls.some((c) => ["plutil", "launchctl"].includes(c[0])), "launchd is only looked for on macOS");
  }
  {
    const w = world("windows-both", { platform: "win32", brain: bothBrain, task: true });
    const before = w.bytes();
    const st = await w.s.status(false);
    assert.equal(st.schedule.kind, "schtasks");
    assert.equal(st.on, true);
    const on = await step(w, "enable");
    assert.equal(on.ok, false, "Windows: an existing task is never replaced");
    assert.equal(w.bytes(), before, "Windows: Turn it on keeps a both.mjs brain");
    const off = await step(w, "disable");
    assert.equal(off.ok, true);
    assert.equal(w.bytes(), before, "Windows: Turn it off keeps a both.mjs brain");
    assert.equal(off.status.on, false);
  }
  {
    const w = world("unknown-step", { brain: bothBrain });
    assert.equal((await w.s.handle("launchctl", {})).code, 400, "an unknown setup step is refused");
  }
  console.log("setup selftest: ok (both.mjs brains kept, launchd agent counted, stopped agent gets no cron line, stray cron line removed, odd agents refused)");
} finally {
  rmSync(base, { recursive: true, force: true });
}
