import { spawn } from "node:child_process";
import { logFile, noteRequests } from "./openroutermeter.mjs";

const [cmd, ...args] = process.argv.slice(2);
if (!cmd) { console.error("usage: opencode-run.mjs <opencode> run ..."); process.exit(2); }
const child = spawn(cmd, [...args, "--format", "json"], { stdio: ["ignore", "pipe", "pipe"] });
const beat = setInterval(() => process.stderr.write(JSON.stringify({ type: "heartbeat", at: new Date().toISOString() }) + "\n"), 60_000);
for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(sig, () => { child.kill(sig); });
const texts = [], errors = [];
let steps = 0, limited = null;
const use = { input: 0, cached: 0, output: 0, cost: 0, seen: false }, tools = [];
const mi = args.indexOf("-m"), model = mi >= 0 ? args[mi + 1] : "";
let buf = "";
const take = (line) => {
  if (!line.trim()) return;
  let o;
  try { o = JSON.parse(line); } catch { errors.push(line); return; }
  if (o.type === "text" && typeof o.part?.text === "string") texts.push({ msg: o.part.messageID, text: o.part.text });
  if (o.type === "step_start") steps++;
  if (o.type === "step_finish" && o.part?.tokens) { const t = o.part.tokens, n = (x) => (Number.isFinite(x) ? x : 0); use.seen = true; use.input += n(t.input) + n(t.cache?.read) + n(t.cache?.write); use.cached += n(t.cache?.read); use.output += n(t.output) + n(t.reasoning); use.cost += n(o.part.cost); }
  if (o.type === "tool_use" && ["completed", "error"].includes(o.part?.state?.status)) tools.push({ type: "tool.completed", name: String(o.part.tool ?? "tool").slice(0, 64), error: o.part.state.status === "error" });
  if (o.type === "error" || o.error || o.type === "provider.rate-limit") errors.push(JSON.stringify(o.error ?? o));
  if (o.type === "provider.rate-limit" || /free-models-per-day/.test(line)) { const r = /X-RateLimit-Reset\\?":\\?"?(\d{13})/.exec(line); limited = r ? Number(r[1]) : Date.now() + 3600_000; }
};
child.stdout.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { take(buf.slice(0, i)); buf = buf.slice(i + 1); } });
child.stderr.on("data", (d) => { process.stderr.write(d); if (/free-models-per-day/.test(String(d))) { const r = /X-RateLimit-Reset\\?":\\?"?(\d{13})/.exec(String(d)); limited = r ? Number(r[1]) : Date.now() + 3600_000; } });
child.on("close", (code) => {
  clearInterval(beat);
  take(buf);
  if (model.startsWith("openrouter/")) noteRequests({ file: logFile(process.env.PITWALL_DATA), steps: Math.max(steps, limited ? 0 : 1), model, limited });
  const last = texts.at(-1)?.msg, answer = texts.filter((t) => t.msg === last).map((t) => t.text).join("\n").trim();
  const verdict = texts.map((t) => t.text).reverse().find((t) => /^\s*VERDICT:/i.test(t));
  const out = /^\s*VERDICT:/i.test(answer) ? answer : verdict ?? answer;
  if (out) process.stdout.write(out.trim() + "\n");
  if (errors.length) process.stderr.write(errors.join("\n") + "\n");
  for (const t of tools) process.stderr.write(JSON.stringify(t) + "\n");
  if (use.seen) process.stderr.write(JSON.stringify({ type: "turn.completed", usage: { input_tokens: use.input, cached_input_tokens: use.cached, output_tokens: use.output }, total_cost_usd: use.cost }) + "\n");
  process.exit(out ? code ?? 0 : code || 1);
});
