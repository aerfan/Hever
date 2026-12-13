// node runner.mjs <prompt file> <log file> <model> <checkout dir> [claude|cli] [kind] [size] [provider] [nopush]
// Started detached by tick.mjs. Streams one local tool's output, writes a heartbeat every 20 seconds,
// and appends the shared runner_exit line when it ends. Then it asks for a new tick.
import { recordRun } from "../core/efficiency.mjs";
import { guidance } from '../core/guidance.mjs';
import { spawn } from "node:child_process";
import { appendFileSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { delimiter, dirname, extname, isAbsolute, join } from "node:path";
import { HERE, killCommandTree, loadConfig } from "./common.mjs";
import { noPushEnv } from "./jobkit.mjs";
import { loadRouteConfig, ownClaudeDir } from "../core/config.mjs";
import { providerInvocation, providersFor } from "../core/providers.mjs";
import { requirementFor } from "../core/peer-route.mjs";

const [promptFile, logFile, model, cwd, requestedBuilder = "claude", kind, size, providerId, pushMode, repo, assistance] = process.argv.slice(2);
const builder = requestedBuilder === "other" ? "cli" : requestedBuilder;
const provider = providerId || (requestedBuilder === "other" ? model : "");
const c = loadConfig();
const args = ["-p", ...(model ? ["--model", model] : []), "--output-format", "stream-json", "--verbose", "--allowedTools", c.allowedTools.join(","), ...c.claudeArgs.map(String)];
const logLine = (o) => { try { appendFileSync(logFile, `\n${JSON.stringify(o)}\n`); } catch {} };
const beat = () => { try { writeFileSync(join(dirname(logFile), "heartbeat.json"), JSON.stringify({ pid: process.pid, at: new Date().toISOString() })); } catch {} };
beat();
const timer = setInterval(beat, 20_000);

// Windows: find the real file behind "claude" (claude.exe, or an npm .cmd shim) so no shell sees unquoted arguments.
function findOnWindows(cmd) {
  const exts = ["", ...(process.env.PATHEXT || ".EXE;.CMD;.BAT").split(";").filter(Boolean)];
  const hasExt = !!extname(cmd);
  const dirs = /[\/]/.test(cmd) || isAbsolute(cmd) ? [""] : (process.env.PATH || "").split(delimiter).filter(Boolean);
  // .exe wins over a shim in the same folder
  for (const ext of [...(hasExt ? [""] : []), ".exe", ...exts])
    for (const d of dirs) { const f = join(d, cmd + ext); try { if (statSync(f).isFile()) return f; } catch {} }
  return null;
}
const quote = (a) => (/^[\w@+=:,./\-]+$/.test(a) ? a : `"${String(a).replace(/"/g, '""')}"`);
function launch() {
  if (!["claude", "cli"].includes(builder)) throw new Error("unknown provider execution kind");
  const opts = { cwd: cwd || process.cwd(), windowsHide: true, env: { ...process.env }, shell: false };
  // checkedBy: only the job's own process refuses pushes; this runner's env (and the tick it starts next) stays clean.
  if (pushMode === "nopush") Object.assign(opts.env, noPushEnv(opts.env));
  const config = provider || builder === "cli" ? loadRouteConfig() : null;
  const selected = config ? providersFor(config).find((p) => p.id === provider) : null;
  const selectedModel = selected?.models.find((m) => m.id === model);
  // A check job (checkedBy) runs on a model configured for building work.
  const kindOK = (m) => !m.kinds || m.kinds.includes(kind) || (kind === "check" && m.kinds.some((k) => ["build", "fix", "finish"].includes(k)));
  if (config && (!selected || selected.kind !== builder || !selectedModel || !kindOK(selectedModel) || (selectedModel.sizes && !selectedModel.sizes.includes(size)))) throw new Error("the selected provider or model changed since routing; route the job again");
  if (config && (config.providers || config.requirements)) {
    const missing = requirementFor({ kind, size }, config).needs.filter((tool) => !selected.tools.includes(tool));
    if (missing.length) throw new Error(`the selected provider no longer has required tools: ${missing.join(", ")}; route the job again`);
  }
  if (builder === "cli") {
    const invocation = providerInvocation(config, { provider, model, builder, kind, size }, { promptFile, runDir: dirname(logFile), cwd: opts.cwd });
    const file = process.platform === "win32" ? findOnWindows(invocation.file) ?? invocation.file : invocation.file;
    if (/\.(cmd|bat)$/i.test(file)) throw new Error("provider batch shims require a shell; configure node and the CLI's script or a native executable");
    return { child: spawn(file, invocation.args, opts), stdin: invocation.stdin, timeoutMs: Math.min(invocation.timeoutMs, (c.caps.jobMinutes[kind] ?? 60) * 60_000) };
  }
  if (ownClaudeDir(selected?.configDir)) opts.env.CLAUDE_CONFIG_DIR = selected.configDir;
  if (selected?.tokenEnv && process.env[selected.tokenEnv]) opts.env.CLAUDE_CODE_OAUTH_TOKEN = process.env[selected.tokenEnv];
  if (process.platform !== "win32") return { child: spawn(c.claudeCommand, args, opts), stdin: true };
  const file = findOnWindows(c.claudeCommand);
  if (!file || /\.(exe|com)$/i.test(file)) return { child: spawn(file ?? c.claudeCommand, args, opts), stdin: true };
  // .cmd or .bat shim: it needs cmd.exe, with every argument quoted by us.
  return { child: spawn(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", `"${[file, ...args].map(quote).join(" ")}"`], { ...opts, windowsVerbatimArguments: true }), stdin: true };
}

let finished = false, commandTimer;
function finish(code) {
  if (finished) return;
  finished = true;
  clearInterval(timer);
  clearTimeout(commandTimer);
  // The parser recognizes a terminal turn even when this tool doesn't emit Claude stream-json.
  // result.json remains authoritative; a clean exit with no file counts as a final failed turn.
  if (builder === "cli") logLine({ type: "result", is_error: code !== 0 });
  logLine({ type: "runner_exit", code });
  recordRun({repo,kind,model,logFile,ok:code===0,assisted:assistance==="assisted"});
  // A new tick right away instead of waiting for the scheduler (tick.mjs has its own lock, so a double start just exits).
  try { spawn(process.execPath, [join(HERE, "tick.mjs")], { detached: true, stdio: "ignore", windowsHide: true, env: process.env }).unref(); } catch {}
  setTimeout(() => process.exit(0), 500);
}

// claude needs pipes (it can exit at once when its stdout is a plain file on Windows), so this parent holds them.
let suggestions = "";
if (provider) try {
  const request = JSON.parse(readFileSync(join(dirname(logFile), "advice-request.json"), "utf8"));
  suggestions = await guidance(loadRouteConfig(), provider, request.advisor, request.context, dirname(logFile));
} catch {}
let launched;
try { launched = launch(); } catch (e) { logLine({ type: "runner_error", message: String(e.message) }); finish(127); }
if (launched) {
  const { child } = launched;
  if (launched.timeoutMs) commandTimer = setTimeout(() => { killCommandTree(child.pid); finish("timeout"); }, launched.timeoutMs);
  child.on("error", (e) => { logLine({ type: "runner_error", message: String(e.message) }); finish(127); });
  child.stdout?.on("data", (d) => appendFileSync(logFile, d));
  child.stderr?.on("data", (d) => appendFileSync(logFile, d));
  // If a tool exits before it reads the prompt, EPIPE must not crash this runner.
  child.stdin?.on("error", (e) => logLine({ type: "runner_error", message: `stdin: ${e.message}` }));
  try { child.stdin?.end(launched.stdin ? readFileSync(promptFile, "utf8") + suggestions : undefined); } catch (e) { logLine({ type: "runner_error", message: `prompt: ${e.message}` }); }
  child.on("close", (code) => finish(code));
}
