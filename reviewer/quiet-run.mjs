import { spawn } from "node:child_process";

const [cmd, ...args] = process.argv.slice(2);
if (!cmd) { console.error("usage: quiet-run.mjs <command> [args...]"); process.exit(2); }
const child = spawn(cmd, args, { stdio: ["inherit", "inherit", "inherit"] });
const beat = setInterval(() => process.stderr.write(JSON.stringify({ type: "heartbeat", at: new Date().toISOString() }) + "\n"), 60_000);
for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(sig, () => { child.kill(sig); });
child.on("error", (e) => { clearInterval(beat); console.error(String(e.message)); process.exit(127); });
child.on("close", (code, signal) => { clearInterval(beat); process.exit(code ?? (signal ? 1 : 0)); });
