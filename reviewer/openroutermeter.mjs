import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const FREE_REQUESTS_PER_DAY = 50;

const num = (s) => {
  const m = /^([\d.]+)\s*([km]?)$/i.exec(String(s).trim());
  if (!m) return 0;
  return Number(m[1]) * (m[2].toLowerCase() === "m" ? 1e6 : m[2].toLowerCase() === "k" ? 1e3 : 1);
};

export function parseOpencodeStats(text) {
  let requests = 0, tokens = 0, seen = false;
  for (const line of String(text).split("\n")) {
    const m = /^(openrouter\/\S+)\s+(\S+)\s+(\d+)\s+\$/.exec(line.trim());
    if (!m) continue;
    seen = true;
    tokens += num(m[2]);
    requests += Number(m[3]);
  }
  return { requests, tokens: Math.round(tokens), seen };
}

export const nextUtcMidnight = (nowMs) => { const d = new Date(nowMs); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1); };

export function logFile(dataDir) {
  return join(dataDir || join(homedir(), ".claude", "control-panel"), "meters", "openrouter-requests.jsonl");
}

export function noteRequests({ file, steps, model, limited = null, nowMs = Date.now() }) {
  try { mkdirSync(dirname(file), { recursive: true }); appendFileSync(file, JSON.stringify({ at: new Date(nowMs).toISOString(), steps, model, ...(limited ? { limited } : {}) }) + "\n"); } catch {}
}

export function readLog(file, nowMs = Date.now()) {
  const since = nextUtcMidnight(nowMs) - 864e5;
  let requests = 0, limitedUntil = null;
  let text = "";
  try { text = readFileSync(file, "utf8"); } catch {}
  for (const line of text.split("\n")) {
    let r; try { r = JSON.parse(line); } catch { continue; }
    if (Date.parse(r.at) < since) continue;
    requests += Number(r.steps) || 0;
    if (r.limited && Number(r.limited) > nowMs) limitedUntil = Math.max(limitedUntil ?? 0, Number(r.limited));
  }
  return { requests, limitedUntil };
}

export function readOpenRouterStatus({ command = "opencode", dataDir, timeoutMs = 30_000, nowMs = Date.now() } = {}) {
  const auth = spawnSync(command, ["auth", "list"], { encoding: "utf8", timeout: timeoutMs, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  if (auth.status !== 0) return null;
  const connected = /openrouter.*stored/i.test(auth.stdout);
  const { requests, limitedUntil } = readLog(logFile(dataDir), nowMs);
  const limit = FREE_REQUESTS_PER_DAY, used = limitedUntil ? limit : Math.min(limit, requests);
  return {
    at: new Date(nowMs).toISOString(), free: true, connected,
    requestsToday: requests, requestLimit: limit,
    day: used / limit, dayResets: nextUtcMidnight(nowMs),
    blocked: !connected ? "not_signed_in" : limitedUntil || requests >= limit ? "free_daily_requests_used" : null,
  };
}

export function readOpenRouterCached({ command = "opencode", dataDir, file, maxAgeMs = 5 * 60_000, force = false, nowMs = Date.now() } = {}) {
  let old = null;
  try { old = JSON.parse(readFileSync(file, "utf8")); } catch {}
  if (!force && old && nowMs - Date.parse(old.at) < maxAgeMs) return old;
  const fresh = readOpenRouterStatus({ command, dataDir, nowMs });
  if (fresh) { try { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, JSON.stringify(fresh)); } catch {} }
  return fresh ?? old;
}
