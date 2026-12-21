import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { keepAwake } from "./awake.mjs";

const SELF = fileURLToPath(import.meta.url);
const DAY_MS = 864e5;
const FETCH_MS = 30 * 60_000;
const ENV = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
const oneLine = (s) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };
const readStatus = (file) => { try { return JSON.parse(readFileSync(file, "utf8")); } catch { return null; } };

export function hasCommit(dir, sha) {
  if (!/^[0-9a-f]{40}$/.test(String(sha))) return false;
  return spawnSync("git", ["-C", dir, "cat-file", "-e", `${sha}^{commit}`], { timeout: 20_000, stdio: "ignore", windowsHide: true }).status === 0;
}

export function dropPartials(dir, nowMs = Date.now()) {
  let n = 0;
  try {
    const common = String(execFileSync("git", ["-C", dir, "rev-parse", "--git-common-dir"], { encoding: "utf8", timeout: 20_000, windowsHide: true })).trim();
    const packs = join(resolve(dir, common), "objects", "pack");
    for (const f of readdirSync(packs)) {
      if (!/^tmp_(pack|idx|rev)_\w+$/.test(f)) continue;
      const p = join(packs, f);
      if (nowMs - statSync(p).mtimeMs > DAY_MS) { rmSync(p, { force: true }); n++; }
    }
  } catch {}
  return n;
}

export function fetching(statusFile, nowMs = Date.now()) {
  const s = readStatus(statusFile);
  return Boolean(s?.pid && !s.endedAt && nowMs - s.at < 2 * 3600_000 && alive(s.pid));
}

export function waitText(statusFile, number, nowMs = Date.now()) {
  const s = readStatus(statusFile);
  if (fetching(statusFile, nowMs)) {
    const min = Math.floor((nowMs - s.at) / 60_000);
    return s.now === number ? `Downloading its files from GitHub${min ? ` (${min} min so far)` : ""}` : "Waits for its files to download from GitHub";
  }
  return s?.failed?.includes(number) ? "Its files did not download (the GitHub connection dropped); trying again" : "Downloading its files from GitHub";
}

export function startFetch({ dir, numbers, statusFile, configFile = "", awake = false }) {
  if (!numbers.length || fetching(statusFile)) return null;
  const child = spawn(process.execPath, [SELF, "run", dir, numbers.join(","), statusFile, configFile], { detached: true, stdio: "ignore", env: ENV, windowsHide: true });
  child.on("error", () => {});
  writeFileSync(statusFile, JSON.stringify({ pid: child.pid, at: Date.now(), now: numbers[0], failed: [] }));
  child.unref();
  keepAwake({ on: awake, pid: child.pid });
  return child.pid;
}

export function fetchRef(dir, ref, tries = 3) {
  let error = "";
  for (let i = 0; i < tries; i++) {
    const r = spawnSync("git", ["-C", dir, "-c", "http.lowSpeedLimit=1000", "-c", "http.lowSpeedTime=60", "fetch", "--quiet", "--no-tags", "origin", ref], { timeout: FETCH_MS, encoding: "utf8", env: ENV, windowsHide: true });
    if (r.status === 0) return "";
    error = oneLine(r.stderr || r.error?.message || "git fetch failed");
  }
  return error || "git fetch failed";
}

function wake(configFile) {
  if (!configFile || process.env.PITWALL_NO_WAKE) return;
  try { spawn(process.execPath, [join(dirname(SELF), "tick.mjs"), "--config", configFile], { detached: true, stdio: "ignore", env: process.env, windowsHide: true }).unref(); } catch {}
}

export function runFetch({ dir, numbers, statusFile, configFile = "" }) {
  const status = { pid: process.pid, at: Date.now(), now: numbers[0], failed: [], error: "" };
  const put = () => writeFileSync(statusFile, JSON.stringify(status));
  put();
  dropPartials(dir);
  status.error = fetchRef(dir, "+HEAD:refs/hever/base");
  for (const n of numbers) {
    status.now = n;
    put();
    const error = fetchRef(dir, `+refs/pull/${n}/head:refs/hever/pr/${n}`);
    if (error) { status.failed.push(n); status.error = error; }
    else wake(configFile);
  }
  status.now = null;
  status.endedAt = Date.now();
  put();
  return status;
}

if (process.argv[2] === "run" && /prfetch\.mjs$/.test(process.argv[1] ?? "")) {
  const [dir, list, statusFile, configFile] = process.argv.slice(3);
  const numbers = list.split(",").map(Number).filter((n) => Number.isInteger(n) && n > 0);
  if (existsSync(dir) && numbers.length) {
    const s = runFetch({ dir, numbers, statusFile, configFile });
    if (s.failed.length < numbers.length) wake(configFile);
  }
}
