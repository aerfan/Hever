import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { pidUp, readJson, writeJsonAtomic } from "./common.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REGULAR_MS = 5 * 60_000, SLACK_MS = 2000;

export function wakeAt(report, nowMs = Date.now(), withinMs = REGULAR_MS) {
  const times = (report ?? []).map((r) => Date.parse(r.coolingUntil)).filter((t) => Number.isFinite(t) && t - nowMs <= withinMs);
  return times.length ? Math.max(nowMs, Math.min(...times)) + SLACK_MS : null;
}

export function scheduleWake({ at, file, configFile, nowMs = Date.now(), run = spawn, up = pidUp }) {
  if (!at || !configFile) return false;
  const old = readJson(file, null);
  if (old?.pid && old.at > nowMs && old.at <= at && up(old.pid)) return false;
  try {
    const child = run(process.execPath, [join(HERE, "wake.mjs"), "--at", String(at), "--config", configFile], { detached: true, stdio: "ignore", windowsHide: true });
    child.on("error", () => {});
    child.unref();
    writeJsonAtomic(file, { pid: child.pid ?? null, at });
    return true;
  } catch { return false; }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const arg = (name) => process.argv[process.argv.indexOf(name) + 1];
  const at = Number(arg("--at")), configFile = arg("--config");
  setTimeout(() => {
    spawn(process.execPath, [join(HERE, "tick.mjs"), "--config", configFile], { detached: true, stdio: "ignore", windowsHide: true }).unref();
  }, Math.min(REGULAR_MS * 2, Math.max(0, at - Date.now())));
}
