// node core/route.selftest.mjs: scenario checks for route.mjs with made-up usage. Exits 1 on any failure.
import { route } from "./route.mjs";
import { parseProbe } from "./meter.mjs";
import { DEFAULTS } from "./config.mjs";

const NOW = Date.parse("2026-01-01T12:00:00Z");
const HOUR = 3600_000;
const cfg = (over = {}) => ({ ...DEFAULTS, accounts: [{ key: "a", label: "A", configDir: "/a", tokenEnv: "" }, { key: "b", label: "B", configDir: "/b", tokenEnv: "" }], ...over });
const acc = (five, week, fiveIn = 2, weekIn = 48) => ({ fiveHour: five, week, fiveResets: NOW + fiveIn * HOUR, weekResets: NOW + weekIn * HOUR });
const usage = (a, b, at = NOW) => ({ at: new Date(at).toISOString(), accounts: { a, b } });

const checks = [];
const check = (name, got, ok) => checks.push({ name, ok: Boolean(ok), got });
const R = (job, u, c = cfg(), extra = {}) => route(job, { usage: u, config: c, now: NOW, history: [], ...extra });

let r = R({ kind: "review", size: "screens" }, usage(acc(0.2, 0.3), acc(0.5, 0.5)));
check("1 plenty of room: first model, account with most room", r, r.rung === 1 && r.model === "opus" && r.account === "a" && !r.hold);

r = R({ kind: "review", size: "light" }, usage(acc(0.2, 0.3), acc(0.1, 0.1)));
check("2 light review is sonnet, on the emptier account", r, r.model === "sonnet" && r.account === "b");

r = R({ kind: "review", size: "screens" }, usage(acc(0.95, 0.3), acc(0.3, 0.3)));
check("3 first account full: moves to the other one, same model", r, r.rung === 1 && r.account === "b" && r.model === "opus");

r = R({ kind: "review", size: "screens" }, usage(acc(0.92, 0.5), acc(0.93, 0.5)));
check("4 opus has no room but sonnet cap is higher: steps down (rung 3)", r, r.rung === 3 && r.model === "sonnet" && !r.hold);

r = R({ kind: "review", size: "critical" }, usage(acc(0.92, 0.5), acc(0.93, 0.5)));
check("5 critical never steps down: waits (rung 5)", r, r.rung === 5 && r.hold && r.waitUntil === new Date(NOW + 2 * HOUR).toISOString());

r = R({ kind: "review", size: "screens" }, usage(acc(0.99, 0.5), acc(0.99, 0.5)));
check("6 nothing fits: hold until the earliest reset, says so in words", r, r.hold && r.rung === 5 && /waits for the limit to reset at /.test(r.why));

r = R({ kind: "review", size: "screens" }, usage(acc(0.99, 0.5, 3), acc(0.5, 0.99, 3, 72)), cfg({ draftTool: { enabled: true, name: "other-tool", kinds: ["review"] } }));
check("7 deprecated draftTool cannot launch an unconfigured provider", r, r.rung === 5 && !r.draftOnly && r.hold);

r = R({ kind: "review", size: "light" }, usage(acc(0.2, 0.2), acc(0.2, 0.2), NOW - 3 * HOUR));
check("8 stale reading: rung 0, first account, not held", r, r.rung === 0 && r.account === "a" && !r.hold);

r = R({ kind: "review", size: "light" }, usage({ error: "login expired" }, acc(0.3, 0.3)));
check("9 unreadable account is skipped", r, r.account === "b" && r.rung === 1);

r = R({ kind: "review", size: "light" }, usage(acc(0.99, 0.99, -1, -1), acc(0.99, 0.99)));
check("10 a window that already reset counts as empty", r, r.account === "a" && !r.hold);

r = R({ kind: "review", size: "light" }, usage(acc(0.7, 0.2), acc(0.1, 0.1)), cfg({ reserve: { account: "b", fiveHour: 5, week: 5 } }));
check("11 reserved account is skipped once over its reserve level", r, r.account === "a");

r = R({ kind: "review", size: "screens" }, usage(acc(0.2, 0.2), acc(0.3, 0.3)), cfg({ ceiling: "sonnet" }));
check("12 ceiling clips the table's model", r, r.model === "sonnet");

r = R({ kind: "review", size: "light" }, usage(acc(0.85, 0.2), acc(0.95, 0.2)), cfg(), { running: 2 });
check("13 close to the cap with jobs running: advisory rung 2 text", r, r.advice && /fewer jobs/.test(r.advice));

const p = parseProbe('{"unifiedWindows":{"five_hour":{"utilization":0.25,"resetsAt":1800000000},"seven_day":{"utilization":0.5,"resetsAt":1800500000}}}');
check("14 meter parses the rate-limit windows", p, p.fiveHour === 0.25 && p.week === 0.5 && p.fiveResets === 1800000000000);

r = R({ kind: "review", size: "words" }, usage(acc(0.2, 0.2), acc(0.3, 0.3)));
check("15 review lanes: a words review is sonnet, a critical one is opus", r, r.model === "sonnet" && R({ kind: "review", size: "critical" }, usage(acc(0.2, 0.2), acc(0.3, 0.3))).model === "opus");

r = R({ kind: "review", size: "critical" }, usage(acc(0.92, 0.5), acc(0.93, 0.5)));
check("16 a critical review waits for the reset instead of stepping down", r, r.hold && r.rung === 5 && r.model === "opus");

r = R({ kind: "review", size: "screens" }, usage(acc(0.92, 0.5), acc(0.93, 0.5)));
check("17 a screens review steps down to sonnet when opus has no room", r, r.rung === 3 && r.model === "sonnet" && !r.hold);

// Pacing: history = readings 20 h apart, as the meter appends them.
const hist = (aFrom, bFrom, aNow, bNow) => [{ at: new Date(NOW - 20 * HOUR).toISOString(), a: { a: { w: aFrom }, b: { w: bFrom } } }, { at: new Date(NOW).toISOString(), a: { a: { w: aNow }, b: { w: bNow } } }];
// a spends 20% in 20 h with 96 h left (budget about 4% a day): too fast. b spends 1% with 30 h left at 40%: behind.
let u2 = usage(acc(0.1, 0.6, 2, 96), acc(0.1, 0.4, 2, 30));
r = R({ kind: "review", size: "light" }, u2, cfg(), { history: hist(0.4, 0.39, 0.6, 0.4) });
check("P1 pacing: the job goes to the account that is behind, on the ceiling model", r, r.account === "b" && r.pace === "behind" && r.model === "opus" && r.rung === 1);

r = R({ kind: "review", size: "light" }, usage(acc(0.1, 0.985, 2, 40), acc(0.5, 0.7, 2, 40)), cfg(), { history: hist(0.9, 0.6, 0.985, 0.7) });
check("P2 pacing: an account at its 98% week goal takes nothing new", r, r.account === "b");

r = R({ kind: "review", size: "screens" }, usage(acc(0.1, 0.96, 2, 40), acc(0.95, 0.5, 2, 40)), cfg(), { history: hist(0.9, 0.4, 0.96, 0.5) });
check("P3 pacing: a week past the fixed 95% cap still runs until the goal", r, r.account === "a" && !r.hold);

r = R({ kind: "review", size: "screens" }, usage(acc(0.1, 0.96, 2, 40), acc(0.95, 0.5, 2, 40)), cfg({ pace: { enabled: false } }), { history: hist(0.9, 0.4, 0.96, 0.5) });
check("P4 pacing off: the fixed week cap applies again", r, r.rung !== 1 || r.account !== "a");

r = R({ kind: "review", size: "light" }, usage(acc(0.2, 0.3, 2, 100), acc(0.2, 0.3, 2, 100)), cfg(), { history: [] });
check("P5 too few readings: counts as on pace, nothing lifted", r, r.model === "sonnet" && r.pace === "on");

// Provider engine (config.engine): the same eight cases as a real setup's engine selftest, plus off, size room,
// refusals and the check after a checked provider. Pace states come from history like P1-P3.
const cap = (words, light, screens, design, critical) => ({ words, light, screens, design, critical });
const eProviders = [
  { id: "primary", label: "Claude primary", kind: "claude", tools: ["pen", "browser"], models: [{ id: "fable", tier: 4, capability: cap(9, 9, 10, 10, 10) }, { id: "opus", tier: 4, capability: cap(9, 8, 8, 8, 8) }] },
  { id: "review", label: "Claude review", kind: "claude", tools: ["pen", "browser"], models: [{ id: "fable", tier: 4, capability: cap(9, 9, 10, 10, 10) }, { id: "opus", tier: 4, capability: cap(9, 8, 8, 8, 8) }] },
  { id: "codex", label: "Codex", kind: "cli", tools: [], meter: "unknown", command: ["codex", "exec", "-"], checkedBy: ["primary", "review"], jobCost: { review: 0.01 },
    models: [{ id: "codex-max", tier: 4, capability: { words: 8, light: 9, critical: 9 } }, { id: "codex-strong", tier: 3, capability: { words: 8, light: 8, critical: 7 } }] },
];
const eCfg = (over = {}) => ({ ...DEFAULTS, providers: eProviders, engine: { minCapability: 8 }, ...over });
// p, r, c = { w: week now, f: 5 h now, was: week 20 h ago (pace) }; no "was" = too few readings = on pace.
const eRun = (job, p, r, c, over = {}) => {
  const rd = (x) => x && { fiveHour: x.f ?? 0.1, week: x.w, fiveResets: NOW + 2 * HOUR, weekResets: NOW + 48 * HOUR };
  const was = Object.fromEntries(Object.entries({ primary: p, review: r, codex: c }).filter(([, x]) => x?.was != null).map(([k, x]) => [k, { w: x.was }]));
  const history = Object.keys(was).length ? [{ at: new Date(NOW - 20 * HOUR).toISOString(), a: was }] : [];
  return route(job, { usage: { at: new Date(NOW).toISOString(), providers: { primary: rd(p), review: rd(r), codex: rd(c) } }, config: eCfg(over), now: NOW, history });
};
const out = { w: 0.985 }, fast = { w: 0.8, was: 0.4 }, fresh = { w: 0 }, onP = { w: 0.3 };
const E = (name, r, provider, model) => check(`E ${name}`, r, r.provider === provider && (model == null || r.model === model) && (provider ? !r.hold : r.hold));
E("1 Claude out or fast, Codex fresh: Codex takes a light fix", eRun({ kind: "review", size: "light" }, out, fast, fresh), "codex", "codex-strong");
E("2 critical review: Codex's top model", eRun({ kind: "review", size: "critical" }, out, fast, fresh), "codex", "codex-max");
E("4 a screens review never goes to a provider without Pen", eRun({ kind: "review", size: "screens" }, out, fast, fresh), null, null);
E("5 all on pace: Claude Fable beats Codex on light", eRun({ kind: "review", size: "light" }, onP, onP, onP), "primary", "fable");
E("6 Codex behind, Claude on: Codex takes light", eRun({ kind: "review", size: "light" }, onP, onP, { w: 0.05, was: 0.04 }), "codex", "codex-strong");
E("7 Codex at its goal: Claude", eRun({ kind: "review", size: "light" }, onP, onP, { w: 0.985 }), "primary", "fable");
E("8 no Claude room for the check: Codex not used", eRun({ kind: "review", size: "light" }, { w: 0.5, f: 0.95 }, { w: 0.5, f: 0.95 }, fresh), null, null);
r = eRun({ kind: "review", size: "light" }, out, fast, fresh);
check("E9 a checked provider's route names who checks it, and every provider gets a line", r, r.checkBy?.provider === "review" && r.checkBy.model === "fable" && r.candidates?.length === 3 && r.candidates.some((l) => /Claude primary: .*goal/.test(l)) && r.category === "light" && r.scale === "medium" && /checks it before it is pushed/.test(r.why));
r = eRun({ kind: "review", size: "light" }, onP, onP, { w: 0.94 }, { pace: { enabled: false } });
check("E10 job size needs room: a medium fix needs 2 x jobCost", r, r.provider === "primary" && r.candidates.some((l) => /Codex: too little room for a medium job/.test(l)));
r = eRun({ kind: "review", size: "light" }, onP, onP, fresh, { engine: undefined });
check("E11 engine off: today's routing (lowest suitable tier), no scores, no capability filter", r, r.provider === "codex" && r.model === "codex-strong" && !r.candidates && r.category === undefined);
r = eRun({ kind: "review", size: "words" }, onP, onP, fresh, { engine: { minCapability: 9 } });
check("E12 minCapability filters weaker models", r, r.provider === "primary" && r.candidates.some((l) => /Codex: not strong enough for words work/.test(l)));
for (const [name, over] of [["capability above 10", { providers: [{ ...eProviders[0], models: [{ id: "x", tier: 4, capability: { light: 11 } }] }] }],
  ["checkedBy naming no provider", { providers: [{ ...eProviders[2], checkedBy: ["nobody"] }] }], ["checkedBy itself", { providers: [{ ...eProviders[2], checkedBy: "codex" }] }],
  ["jobCost above 1", { providers: [{ ...eProviders[0], jobCost: { review: 2 } }] }], ["an unknown job scale", { engine: { jobScale: { review: "huge" } } }], ["an engine that is not an object", { engine: "on" }]]) {
  r = eRun({ kind: "review", size: "light" }, onP, onP, fresh, over);
  check(`E13 refused: ${name}`, r, r.hold && /config/i.test(r.why));
}

r = eRun({ kind: "review", size: "critical" }, onP, onP, fresh, { roles: { reviewer: { provider: "codex", model: "codex-strong" } } });
check("E14 a fixed pick keeps its model: engine filters apply to Auto only", r, r.provider === "codex" && r.model === "codex-strong" && !r.hold && r.checkBy);
r = route({ kind: "review", size: "light" }, { usage: usage(acc(0.2, 0.3), acc(0.5, 0.5)), config: cfg({ engine: { minCapability: 0 } }), now: NOW, history: [] });
check("E15 engine on an accounts-only config routes through the engine (candidates), not the legacy table", r, !r.hold && Array.isArray(r.candidates) && r.candidates.length === 2);

let failed = 0;
for (const c of checks) { if (!c.ok) failed++; console.log(`${c.ok ? "ok  " : "FAIL"} ${c.name}${c.ok ? "" : "\n     got " + JSON.stringify(c.got)}`); }
console.log(failed ? `${failed} of ${checks.length} failed` : `all ${checks.length} passed`);
process.exit(failed ? 1 : 0);
