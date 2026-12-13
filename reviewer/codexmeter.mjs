// How much of the Codex week is used, read from Codex's own saved sessions (no call, no tokens).
// Codex writes the plan's rate limits into each session file under $CODEX_HOME/sessions (default ~/.codex/sessions).
// The newest "rate_limits" line has a weekly window: used_percent and resets_at (seconds since the epoch).
import { existsSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { tailText } from "../builder/common.mjs";

const findKey = (v, key) => {
  if (!v || typeof v !== "object") return null;
  if (key in v) return v[key];
  for (const x of Object.values(v)) { const hit = findKey(x, key); if (hit) return hit; }
  return null;
};

// Text of a session file (or its tail) in, { weekUsedPct, resetsAt } or null out. A week that already reset counts as 0.
export function parseCodexWeek(text, nowMs = Date.now()) {
  const lines = String(text).split("\n").filter((l) => l.includes('"rate_limits"'));
  for (let i = lines.length - 1; i >= 0; i--) {
    let rl; try { rl = findKey(JSON.parse(lines[i]), "rate_limits"); } catch { continue; }
    const week = [rl?.primary, rl?.secondary].find((w) => w && w.window_minutes === 10080);
    if (!week || typeof week.used_percent !== "number") continue;
    const resetsAt = week.resets_at ? week.resets_at * 1000 : null;
    return { weekUsedPct: resetsAt && resetsAt <= nowMs ? 0 : week.used_percent, resetsAt };
  }
  return null;
}

export function parseCodexCredits(text) {
  const lines = String(text).split("\n").filter((l) => l.includes('"rate_limits"'));
  for (let i = lines.length - 1; i >= 0; i--) {
    let rl; try { rl = findKey(JSON.parse(lines[i]), "rate_limits"); } catch { continue; }
    if (!rl || typeof rl !== "object") continue;
    const c = rl.credits && typeof rl.credits === "object" ? rl.credits : {};
    const n = Number(c.balance);
    return { hasCredits: typeof c.has_credits === "boolean" ? c.has_credits : null, unlimited: c.unlimited === true, balance: c.balance != null && Number.isFinite(n) ? n : null, blocked: typeof rl.rate_limit_reached_type === "string" ? rl.rate_limit_reached_type : null, plan: typeof rl.plan_type === "string" ? rl.plan_type : null };
  }
  return null;
}

// The newest few session files, newest first.
function recentSessions(root, max = 6) {
  const out = [];
  const walk = (dir, depth) => {
    let names; try { names = readdirSync(dir); } catch { return; }
    for (const n of names.sort().reverse()) {
      const p = join(dir, n);
      if (depth < 3) { if (out.length < max) walk(p, depth + 1); } else if (n.endsWith(".jsonl")) out.push({ p, t: statSync(p).mtimeMs });
    }
  };
  walk(root, 0);
  return out.sort((a, b) => b.t - a.t).slice(0, max).map((x) => x.p);
}

// null when Codex was never used here or the files cannot be read: the caller then treats the week as unknown.
export function readCodexWeek({ codexHome = process.env.CODEX_HOME || join(homedir(), ".codex"), nowMs = Date.now() } = {}) {
  const root = join(codexHome, "sessions");
  if (!existsSync(root)) return null;
  for (const f of recentSessions(root)) {
    const r = parseCodexWeek(tailText(f, 400_000), nowMs);
    if (r) return r;
  }
  return null;
}


export function readCodexCredits({ codexHome = process.env.CODEX_HOME || join(homedir(), ".codex") } = {}) {
  const root = join(codexHome, "sessions");
  if (!existsSync(root)) return null;
  for (const f of recentSessions(root)) {
    const r = parseCodexCredits(tailText(f, 400_000));
    if (r) return r;
  }
  return null;
}

if (/codexmeter\.mjs$/.test(process.argv[1] ?? "")) console.log(JSON.stringify(readCodexWeek()));
