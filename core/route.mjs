#!/usr/bin/env node
// Route jobs across peer providers, or preserve the Claude-only legacy table.
// New configs select by role, model tier, required tools, room and weekly pace.
// Returns {provider, builder, model, account, rung, hold, why, waitUntil} plus account metadata.
// Local commands are resolved only by runners; no executable configuration leaves the catalog.
import { refreshAuto } from './auto.mjs';
import { DEFAULTS, loadRouteConfig } from "./config.mjs";
import { readCache, readUsage } from "./meter.mjs";
import { pacePlan, readHistory, SLOWNESS } from "./pace.mjs";
import { providersFor, roleFor, rolePick, localDecision } from './providers.mjs';
import { dirname } from "node:path";
import { peerRoute, peerState } from './peer-route.mjs';
import { readProviderUsage } from './provider-meter.mjs';
import { appendFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dataDir } from "./config.mjs";

const pct = (x) => `${Math.round(x * 100)}%`;
const iso = (ms) => new Date(ms).toISOString();

export function firstModel(config, kind, size) {
  const t = config.first[kind] ?? config.first["*"] ?? {};
  const want = t[size] ?? t["*"] ?? config.first["*"]?.["*"] ?? config.models[0];
  const rank = (m) => config.models.indexOf(m);
  // Clip to the ceiling. A model that is not in the ladder is used as it is.
  return rank(want) >= 0 && rank(config.ceiling) >= 0 && rank(want) > rank(config.ceiling) ? config.ceiling : want;
}

// What one account has left, now: windows that already reset count as empty. null when it cannot be read.
function room(a, now) {
  if (!a || a.error) return null;
  const f = a.fiveHour == null ? null : a.fiveResets && a.fiveResets <= now ? 0 : a.fiveHour;
  const w = a.week == null ? null : a.weekResets && a.weekResets <= now ? 0 : a.week;
  if (f == null && w == null) return null;
  return { five: f ?? 0, week: w ?? 0, fiveResets: a.fiveResets ?? null, weekResets: a.weekResets ?? null };
}

function legacyRoute({ kind, size }, { usage, config = loadRouteConfig(), now = Date.now(), running = 0, history } = {}) {
  const cfg = config;
  const accounts = cfg.accounts;
  let model = firstModel(cfg, kind, size);
  const base = (acc, extra) => ({ kind, size: size ?? null, role: roleFor({ kind }), provider: acc.key, builder: "claude", model, account: acc.key, accountLabel: acc.label, configDir: acc.configDir, tokenEnv: acc.tokenEnv || "", rung: 0, hold: false, waitUntil: null, ...extra });
  const fresh = usage?.at && now - Date.parse(usage.at) <= cfg.staleMinutes * 60_000;
  const reads = accounts.map((acc) => ({ acc, r: fresh ? room(usage.accounts?.[acc.key], now) : null }));
  const readable = reads.filter((x) => x.r);
  if (!readable.length) return base(accounts[0], { why: `${fresh ? "no account could be read" : "no fresh usage reading"}: first model, first account, no limit check` });
  let plan = null;
  try { plan = pacePlan(usage, { history: history ?? (cfg.pace?.enabled === false ? [] : readHistory(30)), now, pace: cfg.pace, caps: Object.fromEntries(accounts.map((a) => [a.key, a.key === cfg.reserve?.account ? cfg.reserve.week / 100 : 1])) }); } catch {}
  const st = (x) => plan?.[x.acc.key]?.state ?? null;

  // Caps per model: a cheaper model uses less of a window, so config.caps.byModel may let it fill an account further.
  const capsFor = (m) => ({ ...cfg.caps, ...(cfg.caps.byModel?.[m] ?? {}) });
  // The reserved account is for your own sessions: jobs use it only while it is under the reserve levels.
  const reserveKey = cfg.reserve?.account;
  const limitsFor = (key, m) => (key === reserveKey ? [cfg.reserve.fiveHour / 100, cfg.reserve.week / 100] : [capsFor(m).fiveHour / 100, capsFor(m).week / 100]);
  // With pacing the week has room until it reaches its goal; the reserve account keeps its own week level.
  const fits = (m) => (x) => { const [lf, lw] = limitsFor(x.acc.key, m); const s = st(x); return x.r.five < lf && (s && x.acc.key !== reserveKey ? s !== "out" : x.r.week < lw); };
  const load = (x) => Math.max(x.r.five, x.r.week);
  const reading = (x) => `${x.acc.key} 5 h ${pct(x.r.five)}, week ${pct(x.r.week)}${st(x) ? ` (${st(x)})` : ""}`;
  const slow = (x) => SLOWNESS[st(x)] ?? 1;
  const best = (list) => list.reduce((b, x) => (slow(x) < slow(b) || (slow(x) === slow(b) && load(x) < load(b)) ? x : b));

  const go = (rung, m, x, why) => {
    const top = Math.max(...limitsFor(x.acc.key, m));
    const advice = load(x) >= 0.85 * top || (running > 0 && load(x) >= 0.7 * top)
      ? `rung 2 (advisory): ${x.acc.key} is close to its caps, run fewer jobs at once${running > 0 ? ` (${running} running)` : ""}` : null;
    const s = st(x);
    // Behind: the leftover would expire anyway, so the job may use the ceiling model.
    if (s === "behind" && (cfg.pace?.liftModel ?? true) && rung === 1 && cfg.models.indexOf(cfg.ceiling) > cfg.models.indexOf(m) && cfg.models.indexOf(m) >= 0) {
      why = `${why}; ${x.acc.key} is behind its pace, lifted ${m} to ${cfg.ceiling}`; m = cfg.ceiling;
    }
    return { ...base(x.acc, { why: `${why}; ${reading(x)}` }), model: m, rung, ...(s ? { pace: s } : {}), ...(advice ? { advice } : {}) };
  };

  // 1. the model the table asks for
  const fit1 = readable.filter(fits(model));
  if (fit1.length) return go(1, model, best(fit1), "fits");

  // 3. one step down at a time, never below the floor, never for a size that keeps its model
  const rank = cfg.models.indexOf(model), floor = Math.max(cfg.models.indexOf(cfg.floor), 0);
  if (rank > 0 && !(cfg.noStepDown ?? []).includes(size))
    for (let i = rank - 1; i >= floor; i--) {
      const fit3 = readable.filter(fits(cfg.models[i]));
      if (fit3.length) return go(3, cfg.models[i], best(fit3), `${model} has no room anywhere, stepped down to ${cfg.models[i]}`);
    }


  // when does an account fit again: the later of the reset times of the windows that block it
  const blockedUntil = (x) => {
    const [lf, lw] = limitsFor(x.acc.key, model);
    const weekFull = st(x) && x.acc.key !== reserveKey ? st(x) === "out" : x.r.week >= lw;
    const t = [x.r.five >= lf ? x.r.fiveResets : null, weekFull ? x.r.weekResets : null].filter((v) => Number.isFinite(v));
    return t.length ? Math.max(...t) : null;
  };
  const times = readable.map(blockedUntil).filter((t) => t && t > now);
  const waitUntil = times.length ? Math.min(...times) : now + 60 * 60_000;
  const why = readable.map(reading).join("; ");

  // 5. wait for the reset
  return { ...base(readable[0].acc, { why: `no account has room (${why}); waits for the limit to reset at ${iso(waitUntil)}` }), rung: 5, hold: true, waitUntil: iso(waitUntil) };
}

const localHold = (kind) => ({ kind, role: null, provider: null, model: null, account: null, builder: null, hold: true, rung: 5, waitUntil: null, why: 'Local decision only; no model can approve or merge.' });

export function route(job, { usage, config = loadRouteConfig(), now = Date.now(), running = 0, history } = {}) {
  if (localDecision(job.kind)) return localHold(job.kind);
  const cfg = { ...DEFAULTS, ...config };
  try {
    const legacy = cfg.providers === undefined && !cfg.otherBuilder?.enabled && !cfg.requirements && !cfg.engine && !job.needs?.length && rolePick(cfg, roleFor(job)) === 'auto';
    if (legacy) return legacyRoute(job, { usage, config: cfg, now, running, history });
    return peerRoute(job, { usage, config: cfg, now, running, history: history ?? (cfg.pace?.enabled === false ? [] : readHistory(30)) });
  } catch (e) {
    return { kind: job.kind, size: job.size ?? null, role: roleFor(job), provider: null, model: null, account: null, builder: 'claude', rung: 5, hold: true, waitUntil: null, why: `Route config needs attention: ${e.message}` };
  }
}

// Read-only dashboard data: never probes a CLI and never includes executable configuration.
export function routingState({ config = loadRouteConfig(), usage = readCache(), now = Date.now(), history = readHistory(30), recent } = {}) {
  const cfg = { ...DEFAULTS, ...config };
  try { const st = peerState(cfg, readProviderUsage(cfg, usage), now, history, route); const decisions = cfg.engine ? decisionsState({ config: cfg, usage, now, history, recent }) : null; return decisions ? { ...st, decisions } : st; }
  catch (e) { return { providers: [], roles: {}, error: `Route config needs attention: ${e.message}` }; }
}

// ---- Provider engine view (config.engine): what sample jobs would get now, and the last real decisions. --------------
// The panel shows them in Who does what as providerRouting.decisions (docs/state-schema.md).
export const SAMPLE_JOBS = [{ kind: "build" }, { kind: "fix", size: "light" }, { kind: "fix", size: "critical" }, { kind: "build", size: "critical" }, { kind: "fix", size: "screens" }];
export const decisionsFile = () => `${dataDir()}/provider-decisions.jsonl`;
const nameOf = (config, provider, model) => { try { return providersFor(config).find((p) => p.id === provider)?.models.find((m) => m.id === model)?.name ?? model; } catch { return model; } };
export const decisionBrief = (config, r) => ({ provider: r.provider ?? null, providerLabel: r.accountLabel ?? r.provider ?? null, model: r.model ?? null, modelName: r.model ? nameOf(config, r.provider, r.model) : null, hold: !!r.hold, why: r.why ?? null, candidates: r.candidates ?? [] });
// Appends one routed job (engine on) to the decisions log; trims it past 2 MB. Never throws.
export function recordDecision(r, target = null, { file = decisionsFile(), config = loadRouteConfig(), at = new Date().toISOString() } = {}) {
  try {
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, JSON.stringify({ at, target: target == null ? null : String(target), kind: r.kind, lane: r.size ?? null, ...decisionBrief(config, r) }) + "\n");
    if (statSync(file).size > 2_000_000) writeFileSync(file, readFileSync(file, "utf8").trim().split("\n").slice(-2000).join("\n") + "\n");
  } catch {}
}
// { now: [one line per sample job], recent: [newest first, up to 15] }, or null when the config has no engine. Pure apart
// from reading the decisions log; never throws.
// `recent`: pass a list to use instead of the log (the demo does).
export function decisionsState({ config = loadRouteConfig(), usage = readCache(), now = Date.now(), history = readHistory(30), file = decisionsFile(), limit = 15, recent: given } = {}) {
  const cfg = { ...DEFAULTS, ...config };
  if (!cfg.engine) return null;
  try {
    const u = readProviderUsage(cfg, usage);
    const rows = SAMPLE_JOBS.map((job) => ({ kind: job.kind, lane: job.size ?? null, ...decisionBrief(cfg, route(job, { usage: u, config: cfg, now, history })) }));
    let recent = Array.isArray(given) ? given.slice(0, limit) : [];
    if (!Array.isArray(given)) try { recent = readFileSync(file, "utf8").trim().split("\n").slice(-limit).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean).reverse(); } catch {}
    return { now: rows, recent };
  } catch (e) { return { now: [], recent: [], error: `Route config needs attention: ${e.message}` }; }
}

// Convenience for a brain: read the meter (cached) and route. Never throws; any failure gives the no-reading answer.
export async function routeNow(job, { config, running = 0, force = false, providerPauses } = {}) {
  if (localDecision(job.kind)) return localHold(job.kind);
  const cfg = config ?? loadRouteConfig();
  let usage = null;
  try { usage = readProviderUsage(cfg, await readUsage({ config: cfg, force })); await refreshAuto(cfg, usage); }
  catch (e) { return { kind: job.kind, role: roleFor(job), provider: null, model: null, account: null, builder: 'claude', rung: 5, hold: true, waitUntil: null, why: `Route config or meter needs attention: ${e.message}` }; }
  return route(job, { usage: { ...usage, providerPauses }, config: cfg, running });
}

if (/route\.mjs$/.test(process.argv[1] ?? "")) {
  const args = process.argv.slice(2);
  const val = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
  const skip = new Set(["--config", "--running"].flatMap((n) => { const i = args.indexOf(n); return i >= 0 ? [i, i + 1] : []; }));
  const pos = args.filter((a, i) => !a.startsWith("--") && !skip.has(i));
  if (!pos[0]) { console.error("usage: node core/route.mjs <kind> [size] [--json] [--config file] [--running N]"); process.exit(2); }
  const r = await routeNow({ kind: pos[0], size: pos[1] }, { config: loadRouteConfig(val("--config")), running: Number(val("--running") ?? 0) });
  console.log(args.includes("--json") ? JSON.stringify(r, null, 1) : `${r.hold ? (r.draftOnly ? `DRAFT (${r.draftOnly}), ` : "HOLD, ") : ""}${r.model} on ${r.account} (rung ${r.rung}): ${r.why}`);
}
