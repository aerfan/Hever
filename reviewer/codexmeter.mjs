// How much of the Codex week is used, read from Codex's own saved sessions (no call, no tokens).
// Codex writes the plan's rate limits into each session file under $CODEX_HOME/sessions (default ~/.codex/sessions).
// The newest "rate_limits" line has a weekly window: used_percent and resets_at (seconds since the epoch).
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { AFTER_RESET_MS } from "../core/auto.mjs";
import { tailText } from "../core/util.mjs";

const findKey = (v, key) => {
  if (!v || typeof v !== "object") return null;
  if (key in v) return v[key];
  for (const x of Object.values(v)) { const hit = findKey(x, key); if (hit) return hit; }
  return null;
};

const graceOf = (w) => (w.used_percent >= 100 ? AFTER_RESET_MS : 0);

// Text of a session file (or its tail) in, { weekUsedPct, resetsAt } or null out. A week that already reset counts as 0.
export function parseCodexWeek(text, nowMs = Date.now()) {
  const lines = String(text).split("\n").filter((l) => l.includes('"rate_limits"'));
  for (let i = lines.length - 1; i >= 0; i--) {
    let rl; try { rl = findKey(JSON.parse(lines[i]), "rate_limits"); } catch { continue; }
    const week = [rl?.primary, rl?.secondary].find((w) => w && w.window_minutes === 10080);
    if (!week || typeof week.used_percent !== "number") continue;
    const resetsAt = week.resets_at ? week.resets_at * 1000 : null;
    return { weekUsedPct: resetsAt && resetsAt + graceOf(week) <= nowMs ? 0 : week.used_percent, resetsAt };
  }
  return null;
}

export function parseCodexStatus(text, nowMs = Date.now()) {
  const lines = String(text).split("\n").filter((l) => l.includes('"rate_limits"'));
  for (let i = lines.length - 1; i >= 0; i--) {
    let row, rl; try { row = JSON.parse(lines[i]); rl = findKey(row, "rate_limits"); } catch { continue; }
    if (!rl || typeof rl !== "object") continue;
    const win = (m) => [rl.primary, rl.secondary].find((w) => w && w.window_minutes === m && typeof w.used_percent === "number");
    const part = (w) => { if (!w) return { used: null, resets: null }; const resets = w.resets_at ? w.resets_at * 1000 : null; return { used: resets && resets + graceOf(w) <= nowMs ? 0 : w.used_percent / 100, resets }; };
    const five = part(win(300)), week = part(win(10080));
    const c = rl.credits && typeof rl.credits === "object" ? rl.credits : {};
    const n = Number(c.balance), type = typeof rl.rate_limit_reached_type === "string" ? rl.rate_limit_reached_type : null;
    const top = Math.max(...[win(300), win(10080)].map((w) => w?.used_percent ?? -1));
    const ends = [win(300), win(10080)].filter((w) => w?.resets_at && (w.used_percent >= 100 || w.used_percent === top)).map((w) => w.resets_at * 1000 + AFTER_RESET_MS);
    const over = type && !/credits/.test(type) && ends.length > 0 && Math.max(...ends) <= nowMs;
    return { at: typeof row.timestamp === "string" ? row.timestamp : null, five: five.used, fiveResets: five.resets, week: week.used, weekResets: week.resets, plan: typeof rl.plan_type === "string" ? rl.plan_type : null, blocked: over ? null : type, credits: { hasCredits: typeof c.has_credits === "boolean" ? c.has_credits : null, unlimited: c.unlimited === true, balance: c.balance != null && Number.isFinite(n) ? n : null } };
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


export function readCodexStatus({ codexHome = process.env.CODEX_HOME || join(homedir(), ".codex"), nowMs = Date.now() } = {}) {
  const root = join(codexHome, "sessions");
  if (!existsSync(root)) return null;
  for (const f of recentSessions(root)) {
    const r = parseCodexStatus(tailText(f, 400_000), nowMs);
    if (r) return { ...r, at: r.at ?? new Date(statSync(f).mtimeMs).toISOString() };
  }
  return null;
}

export function probeCodex({ command = "codex", model, timeoutMs = 120_000 } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "pitwall-codex-"));
  try {
    const args = ["exec", ...(model ? ["-m", model] : []), "-c", "model_reasoning_effort=low", "-s", "read-only", "-C", dir, "--skip-git-repo-check", "Reply with OK"];
    const r = spawnSync(command, args, { encoding: "utf8", timeout: timeoutMs, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    return { ok: r.status === 0, why: r.error ? r.error.message : r.status === 0 ? "" : String(r.stderr || r.stdout || "").trim().split(/\r?\n/).slice(-1)[0] };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

if (/codexmeter\.mjs$/.test(process.argv[1] ?? "")) console.log(JSON.stringify(readCodexWeek()));
