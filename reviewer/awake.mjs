import { spawn } from "node:child_process";

export function keepAwake({ on = true, pid = null, seconds = 0, platform = process.platform, run = spawn } = {}) {
  if (!on || platform !== "darwin") return false;
  const args = Number.isInteger(pid) && pid > 0 ? ["-i", "-w", String(pid)] : seconds > 0 ? ["-i", "-t", String(Math.ceil(seconds))] : null;
  if (!args) return false;
  try {
    const child = run("/usr/bin/caffeinate", args, { detached: true, stdio: "ignore" });
    child.on("error", () => {});
    child.unref();
    return true;
  } catch { return false; }
}
