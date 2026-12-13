#!/usr/bin/env node
// Usage meter: how much of each Claude account's 5-hour and weekly limit is used.
//
// How it reads: one tiny headless call per account (`claude -p ok --model haiku`, no tools, no MCP servers, no
// session saved). Claude Code's stream-json output carries the account's rate-limit windows ("unifiedWindows":
// five_hour and seven_day, each with a utilization and a reset time). That works for any subscription login.
// An API-key login has no such windows and reads as an error. The call costs a few tokens, so the result is cached
// in <data folder>/usage.json and reused until it is `ttlMinutes` old (default 30).
//
// Values are fractions 0..1 and times are epoch milliseconds:
//   { at, accounts: { <key>: { label, configDir, fiveHour, week, fiveResets, weekResets, readAt, error?, limited? } } }
//
//   node core/meter.mjs --json [--force] [--config file]     read (cached unless --force or stale) and print
//   node core/meter.mjs --show                               print the cache only, never probe
process.noDeprecation = true; // on Windows claude runs through the shell; the arguments are ours
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dataDir, loadRouteConfig, ownClaudeDir } from "./config.mjs";
import { recordReading } from "./pace.mjs";
import { providersFor } from './providers.mjs';
import { readProviderUsage } from './provider-meter.mjs';

export const cacheFile = () => `${dataDir()}/usage.json`;
export const readCache = () => { try { return JSON.parse(readFileSync(cacheFile(), "utf8")); } catch { return null; } };

// One account: the env points claude at its config folder, and at a long-lived token when tokenEnv names a variable.
export function probe(account, { timeoutMs = 180_000, claudeCommand = "claude" } = {}) {
  const env = { ...process.env };
  if (ownClaudeDir(account.configDir)) env.CLAUDE_CONFIG_DIR = account.configDir;
  if (account.tokenEnv && process.env[account.tokenEnv]) env.CLAUDE_CODE_OAUTH_TOKEN = process.env[account.tokenEnv];
  const args = ["-p", "ok", "--model", "haiku", "--strict-mcp-config", "--setting-sources", "project", "--tools", '""', "--no-session-persistence", "--output-format", "stream-json", "--verbose"];
  return new Promise((resolve) => {
    let c, stdout = "", stderr = "", timedOut = false;
    // shell:true on Windows finds the npm shim (claude.cmd); every argument here is ours.
    try { c = spawn(claudeCommand, args, { cwd: tmpdir(), env, shell: process.platform === "win32", windowsHide: true }); }
    catch (e) { return resolve({ error: String(e.message).slice(0, 200) }); }
    c.stdout.on("data", (d) => (stdout += d)); c.stderr.on("data", (d) => (stderr += d));
    const timer = setTimeout(() => {
      timedOut = true;
      try { process.platform === "win32" ? spawnSync("taskkill", ["/pid", String(c.pid), "/t", "/f"], { windowsHide: true }) : c.kill("SIGKILL"); } catch {}
    }, timeoutMs);
    c.on("error", (e) => { clearTimeout(timer); resolve({ error: String(e.message).slice(0, 200) }); });
    c.on("close", () => { clearTimeout(timer); resolve(parseProbe(`${stdout}\n${stderr}`, timedOut, timeoutMs)); });
  });
}

// Exported so it can be tested without calling claude.
export function parseProbe(out, timedOut = false, timeoutMs = 0) {
  if (timedOut) return { error: `no answer within ${Math.round(timeoutMs / 1000)} s` };
  const m = out.match(/"unifiedWindows":(\{"five_hour":\{[^}]*\},"seven_day":\{[^}]*\}\})/);
  if (m) {
    try { const w = JSON.parse(m[1]); return { fiveHour: w.five_hour.utilization, week: w.seven_day.utilization, fiveResets: w.five_hour.resetsAt * 1000, weekResets: w.seven_day.resetsAt * 1000 }; } catch {}
  }
  if (/usage_limit_reached|rate_limit.*rejected/i.test(out)) return { fiveHour: 1, week: null, limited: true };
  if (/cannot be renewed|run \/login|authentication_error|invalid_api_key|not logged in/i.test(out)) return { error: "login expired or missing: run claude auth login for this account", loginExpired: true };
  return { error: "no rate-limit windows in the answer (API-key logins have none)" };
}

// The cache while it is fresh, else a new reading of every account (in parallel). Never throws.
export async function readUsage({ force = false, config, ttlMinutes = 30 } = {}) {
  const cfg = config ?? loadRouteConfig();
  const cached = readCache();
  const accounts = providersFor(cfg).filter((p) => p.meter === 'claude').map((p) => ({ key: p.id, label: p.label, configDir: p.configDir, tokenEnv: p.tokenEnv }));
  const keys = accounts.map((a) => a.key).join(",");
  if (!force && cached?.at && Date.now() - Date.parse(cached.at) < ttlMinutes * 60_000 && Object.keys(cached.accounts ?? {}).join(",") === keys) {
    const out = readProviderUsage(cfg, cached); recordReading(out); return out;
  }
  const reads = await Promise.all(accounts.map((a) => probe(a, { claudeCommand: cfg.claudeCommand || "claude" })));
  const out = { at: new Date().toISOString(), accounts: {} };
  // An external meter may add optional tool windows. Preserve their original age when refreshing Claude,
  // so an old other-tool allowance never becomes fresh just because we probed a Claude account.
  if (cached?.tools) out.tools = Object.fromEntries(Object.entries(cached.tools).map(([key, value]) => [key, { ...value, at: value.at ?? cached.at }]));
  if (cached?.providers) out.providers = Object.fromEntries(Object.entries(cached.providers).filter(([key]) => !accounts.some((a) => a.key === key)).map(([key, value]) => [key, { ...value, at: value.at ?? value.readAt ?? cached.at }]));
  accounts.forEach((a, i) => { out.accounts[a.key] = { label: a.label, configDir: a.configDir, ...reads[i], readAt: out.at }; });
  try { mkdirSync(dataDir(), { recursive: true }); const f = cacheFile(); writeFileSync(f + ".tmp", JSON.stringify(out, null, 1)); renameSync(f + ".tmp", f); } catch {}
  const combined = readProviderUsage(cfg, out);
  recordReading(combined); // the raw material for pacing, including measured CLI providers
  return combined;
}

if (/meter\.mjs$/.test(process.argv[1] ?? "")) {
  const args = process.argv.slice(2);
  const ci = args.indexOf("--config");
  if (args.includes("--show")) { console.log(JSON.stringify(readCache() ?? {}, null, 1)); process.exit(0); }
  const u = await readUsage({ force: args.includes("--force"), config: loadRouteConfig(ci >= 0 ? args[ci + 1] : undefined) });
  const pct = (x) => (x == null ? "?" : Math.round(x * 100) + "%");
  if (args.includes("--json")) console.log(JSON.stringify(u, null, 1));
  else for (const [k, a] of Object.entries(u.accounts)) console.log(`${k} (${a.label}): ${a.error ? "unreadable: " + a.error : `5 h ${pct(a.fiveHour)}, week ${pct(a.week)}`}`);
}
