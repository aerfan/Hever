import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export function parseAgyUsage(text, nowMs = Date.now()) {
  let d; try { d = JSON.parse(text); } catch { return null; }
  const groups = d?.command?.data?.groups;
  if (!Array.isArray(groups) || !groups.length) return null;
  const buckets = groups.flatMap((g) => (Array.isArray(g.buckets) ? g.buckets : []));
  const part = (w) => {
    const b = buckets.filter((x) => x.window === w && typeof x.remaining_fraction === "number").sort((a, b) => a.remaining_fraction - b.remaining_fraction)[0];
    if (!b) return { used: null, resets: null };
    const resets = Date.parse(b.reset_time) || null;
    return { used: resets && resets <= nowMs ? 0 : Math.min(1, Math.max(0, 1 - b.remaining_fraction)), resets };
  };
  const five = part("5h"), week = part("weekly");
  if (five.used == null && week.used == null) return null;
  if (five.used == null) five.used = 0;
  return { at: new Date(nowMs).toISOString(), five: five.used, fiveResets: five.resets, week: week.used, weekResets: week.resets, blocked: null };
}

export function readAgyStatus({ command = "agy", timeoutMs = 60_000, nowMs = Date.now() } = {}) {
  const r = spawnSync(command, ["usage", "--json"], { encoding: "utf8", timeout: timeoutMs, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  return r.status === 0 ? parseAgyUsage(r.stdout, nowMs) : null;
}

export function readAgyCached({ command = "agy", file, maxAgeMs = 10 * 60_000, force = false, nowMs = Date.now() } = {}) {
  let old = null;
  try { old = JSON.parse(readFileSync(file, "utf8")); } catch {}
  if (!force && old && nowMs - Date.parse(old.at) < maxAgeMs) return old;
  const fresh = readAgyStatus({ command, nowMs });
  if (fresh) { try { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, JSON.stringify(fresh)); } catch {} }
  return fresh ?? old;
}
