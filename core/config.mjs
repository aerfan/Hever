// Shared config loading for meter.mjs and route.mjs. Standalone: imports nothing from the rest of Pitwall.
import { managed } from './auto.mjs';
import { readFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { OTHER_DEFAULTS } from "./other-builder.mjs";
import { readRoleSettings } from "./provider-settings.mjs";

export const CORE_DIR = dirname(fileURLToPath(import.meta.url));
const slash = (p) => String(p).split(String.fromCharCode(92)).join("/");
export const expand = (p) => (typeof p !== "string" || !p ? "" : slash(/^~(\/|\\|$)/.test(p) ? join(homedir(), p.slice(1)) : isAbsolute(p) ? p : resolve(p)));

// The Pitwall data folder: $PITWALL_DATA, else the same default the panel server uses.
export const dataDir = () => slash(process.env.PITWALL_DATA || join(homedir(), ".claude", "control-panel"));

export const DEFAULTS = {
  accounts: [{ key: "main", label: "Main account", configDir: "~/.claude" }],
  models: ["haiku", "sonnet", "opus"],
  // First choice per kind and size. "*" is the fallback for a size (or kind) that is not listed.
  first: {
    review: { words: "sonnet", light: "sonnet", screens: "opus", critical: "opus", "*": "opus" },
    build: { words: "sonnet", light: "sonnet", screens: "opus", critical: "opus", "*": "opus" },
    fix: { words: "sonnet", light: "sonnet", screens: "opus", critical: "opus", "*": "opus" },
    merge: { "*": "sonnet" },
    "*": { "*": "sonnet" },
  },
  ceiling: "opus", // never pick a model above this, whatever the table says
  floor: "sonnet", // rung 3 never steps down below this
  noStepDown: ["critical"], // sizes that keep their model or wait (rung 3 is skipped)
  caps: { fiveHour: 90, week: 95, byModel: { sonnet: { fiveHour: 94, week: 97 }, haiku: { fiveHour: 97, week: 99 } } }, // "full" for new jobs at these percentages; a cheaper model may fill an account further
  reserve: { account: "", fiveHour: 60, week: 60 }, // account kept for your own sessions: used only while under these
  staleMinutes: 70, // a reading older than this is ignored
  waitIfResetWithinMinutes: 15,
  draftTool: { enabled: false, name: "", kinds: ["review"] }, // deprecated; no executable means no runnable provider
  otherBuilder: OTHER_DEFAULTS, // local config only; the panel cannot set executable configuration
  // Pacing (core/pace.mjs): end each week near `target`% at its reset, slow when spending too fast, spend more when behind.
  pace: { enabled: true, target: 98, fastAt: 125, behindBy: 5, liftModel: true },
};

const isObj = (x) => x != null && typeof x === "object" && !Array.isArray(x);
const merge = (a, b) => {
  if (!isObj(b)) return b ?? a;
  const o = { ...a };
  for (const k of Object.keys(b)) if (k !== "_comment") o[k] = isObj(a?.[k]) && isObj(b[k]) ? merge(a[k], b[k]) : b[k];
  return o;
};

// File: explicit path, else $PITWALL_ROUTE_CONFIG, else core/route.config.json. A missing file gives the defaults.
export function loadRouteConfig(file) {
  const f = file || process.env.PITWALL_ROUTE_CONFIG || join(CORE_DIR, "route.config.json");
  let raw = {};
  try { raw = JSON.parse(readFileSync(f, "utf8")); }
  catch (e) {
    if (e.code !== "ENOENT" || file || process.env.PITWALL_ROUTE_CONFIG) throw new Error("Cannot read the selected provider configuration");
  }
  const c = merge(DEFAULTS, raw);
  if (!Array.isArray(raw.accounts) || !raw.accounts.length) c.accounts = DEFAULTS.accounts;
  c.accounts = c.accounts.filter((a) => a && a.key).map((a) => ({ key: String(a.key), label: a.label || String(a.key), configDir: expand(a.configDir || "~/.claude"), tokenEnv: a.tokenEnv || "" }));
  if (Array.isArray(c.providers)) c.providers = c.providers.map((p) => ({ ...p,
    ...(p.kind === 'claude' ? { configDir: expand(p.configDir || '~/.claude') } : {}),
    ...(p.reviewMcpConfig ? { reviewMcpConfig: expand(isAbsolute(p.reviewMcpConfig) || /^~/.test(p.reviewMcpConfig) ? p.reviewMcpConfig : resolve(dirname(f), p.reviewMcpConfig)) } : {}),
    ...(p.meter?.kind === 'file' ? { meter: { ...p.meter, path: expand(isAbsolute(p.meter.path) || /^~/.test(p.meter.path) ? p.meter.path : resolve(dirname(f), p.meter.path)) } } : {}) }));
  delete c.autoDir;
  managed(c, f, raw);
  c.roles = { ...c.roles, ...readRoleSettings(c) };
  try { const o = JSON.parse(readFileSync(join(dataDir(), "route-caps.json"), "utf8")); for (const k of ["fiveHour", "week"]) if (Number.isFinite(o?.[k]) && o[k] >= 1 && o[k] <= 100) c.caps = { ...c.caps, [k]: o[k] }; } catch {}
  return c;
}

export const ownClaudeDir = (dir) => (dir && slash(expand(dir)).replace(/\/+$/, "") !== slash(join(homedir(), ".claude")) ? dir : undefined);
