import { closeSync, openSync, readFileSync, readSync, renameSync, statSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { isLimitError } from "./ghlimit.mjs";

export const readJson = (p, d) => { try { return JSON.parse(readFileSync(p, "utf8")); } catch { return d; } };
export const slash = (p) => String(p).split(String.fromCharCode(92)).join("/");

export function writeJsonAtomic(p, v) { writeFileSync(p + ".tmp", JSON.stringify(v, null, 2)); renameSync(p + ".tmp", p); }

export function gh(args) {
  for (let i = 0; ; i++) {
    try { return execFileSync("gh", args, { encoding: "utf8", maxBuffer: 64 << 20, timeout: 90_000, windowsHide: true }); }
    catch (e) { if (i >= 1 || args.includes("event=COMMENT") || isLimitError(e)) throw e; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 3_000); }
  }
}
export const ghJson = (args) => JSON.parse(gh(args));

export function tailText(file, maxBytes = 65_536) {
  let fd;
  try {
    fd = openSync(file, "r");
    const size = statSync(file).size, len = Math.min(size, maxBytes);
    const buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, size - len);
    const text = buf.toString("utf8");
    if (size <= maxBytes) return text;
    const nl = text.indexOf("\n");
    return nl >= 0 ? text.slice(nl + 1) : text;
  } catch { return ""; } finally { if (fd !== undefined) try { closeSync(fd); } catch {} }
}

export const pidUp = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
export function killTree(pid) {
  try {
    if (process.platform === "win32") execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    else { try { process.kill(-pid, "SIGKILL"); } catch { process.kill(pid, "SIGKILL"); } }
  } catch {}
}

export function killCommandTree(pid) {
  if (!pid) return;
  if (process.platform === "win32") return killTree(pid);
  try {
    const rows = execFileSync("ps", ["-eo", "pid=,ppid="], { encoding: "utf8", timeout: 5000 }).trim().split(/\n/).map((s) => s.trim().split(/\s+/).map(Number));
    const descendants = (parent, seen = new Set()) => {
      if (seen.has(parent)) return [];
      seen.add(parent);
      return rows.filter(([, p]) => p === parent).flatMap(([child]) => [...descendants(child, seen), child]);
    };
    for (const child of descendants(pid)) try { process.kill(child, "SIGKILL"); } catch {}
  } catch {}
  try { process.kill(pid, "SIGKILL"); } catch {}
}
