// One shared GitHub-limit pause for the builder and the reviewer. When GitHub says a rate limit is used up,
// both stop calling GitHub until the reset time, log it once, and the panel shows one card, instead of a
// "check failed" line every tick. Asking GitHub for the reset time (gh api rate_limit) costs no limit.
// Standalone: imports nothing from the rest of Hever except the data folder.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { dataDir } from "./config.mjs";

export const limitFile = () => join(dataDir(), "gh-limit.json");
// GitHub's search limit (gh pr list --author/--search uses it) shows no bucket at 0: wait this long, then try once.
export const HIDDEN_WAIT_MS = 15 * 60_000;

export const isLimitError = (e) => /rate limit|secondary rate|abuse detection/i.test(`${e?.message ?? e} ${e?.stderr ?? ""}`);

export function readLimit(file = limitFile()) { try { return JSON.parse(readFileSync(file, "utf8")); } catch { return null; } }

// The pause in force now, or null.
export function activeLimit(file = limitFile(), nowMs = Date.now()) { const s = readLimit(file); return s && !s.cleared && Date.parse(s.until) > nowMs ? s : null; }

// Which bucket is empty and when it refills, from `gh api rate_limit` resources. No empty bucket: the hidden search limit.
export function pickReset(resources, nowMs = Date.now()) {
  let reset = 0, bucket = "search (hidden limit)";
  for (const [k, v] of Object.entries(resources ?? {})) if (v?.remaining === 0 && v.reset * 1000 > reset) { reset = v.reset * 1000; bucket = k; }
  return { bucket, until: new Date(reset ? reset + 30_000 : nowMs + HIDDEN_WAIT_MS).toISOString() };
}

// Record a limit error, for `who` ("builder" or "reviewer").
export function noteLimit(e, who, file = limitFile(), resources = null) {
  if (!resources) try { resources = JSON.parse(execFileSync("gh", ["api", "rate_limit"], { encoding: "utf8", timeout: 30_000, windowsHide: true })).resources; } catch {}
  const prev = readLimit(file);
  const lines = String(e?.message ?? e).split("\n");
  const s = { ...pickReset(resources), since: prev && !prev.cleared ? prev.since : new Date().toISOString(), who, error: (lines.find((l) => /rate limit/i.test(l)) ?? lines[0]).slice(0, 200) };
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(s, null, 2));
  return s;
}

// A GitHub call worked again: end the pause. Returns the old pause if there was one, so the caller logs it once.
export function clearLimit(file = limitFile()) {
  const s = readLimit(file);
  if (!s || s.cleared) return null;
  writeFileSync(file, JSON.stringify({ ...s, cleared: new Date().toISOString() }, null, 2));
  return s;
}

export const hhmm = (iso) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });

// The panel card, or null.
export function limitCard(file = limitFile()) {
  const s = activeLimit(file);
  return s && { severity: "low", owner: "auto", text: `GitHub's ${s.bucket} limit is used up, so GitHub checks pause until ${hhmm(s.until)}.`, status: `Paused since ${hhmm(s.since)}. Running jobs carry on; checks start again on their own.`, since: s.since };
}
