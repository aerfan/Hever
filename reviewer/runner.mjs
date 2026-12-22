// node runner.mjs <run folder>
// Started detached by tick.mjs. Reads <run folder>/job.json and runs, at the same time when job.together is on, else in order:
//   1. the selected local provider's review, log in run.log
//   2. optionally one `codex exec` second look (read-only sandbox), answer in codex.md, log in codex.log
// Each step has a hard time limit and is killed after `silenceMinutes` without any output. A heartbeat file is
// written every 20 seconds. At the end it writes done.json; the next tick reads it.
import { recordRun } from "../core/efficiency.mjs";
import { guidance } from '../core/guidance.mjs';
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { delimiter, dirname, extname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { killCommandTree } from "../core/util.mjs";
import { loadRouteConfig, ownClaudeDir } from "../core/config.mjs";
import { providerInvocation, providersFor } from "../core/providers.mjs";
import { parseRun, readsIn, REREAD } from "./plan.mjs";
import { requirementFor } from "../core/peer-route.mjs";

const runDir = process.argv[2];
const job = JSON.parse(readFileSync(join(runDir, "job.json"), "utf8"));
const stage = { stage: "first", firstAt: new Date().toISOString() };
const beat = () => { try { writeFileSync(join(runDir, "heartbeat.json"), JSON.stringify({ pid: process.pid, at: new Date().toISOString(), ...stage })); } catch {} };
const enter = (o) => { Object.assign(stage, o); beat(); };
beat();
const hb = setInterval(beat, 20_000);
const note = (file, o) => { try { appendFileSync(file, `\n${JSON.stringify(o)}\n`); } catch {} };

// Windows: find the real file behind "claude" (an .exe or an npm .cmd shim) so no shell sees unquoted arguments.
function findOnWindows(cmd) {
  const exts = ["", ...(process.env.PATHEXT || ".EXE;.CMD;.BAT").split(";").filter(Boolean)];
  const dirs = /[\/\\]/.test(cmd) || isAbsolute(cmd) ? [""] : (process.env.PATH || "").split(delimiter).filter(Boolean);
  for (const ext of [...(extname(cmd) ? [""] : []), ".exe", ...exts])
    for (const d of dirs) { const f = join(d, cmd + ext); try { if (statSync(f).isFile()) return f; } catch {} }
  return null;
}
const quote = (a) => (/^[\w@+=:,./\\-]+$/.test(a) ? a : `"${String(a).replace(/"/g, '""')}"`);
function launch(command, args, opts, cli = false) {
  if (cli && /\.(cmd|bat)$/i.test(command)) throw new Error("provider batch shims require a shell; configure node and the CLI script or a native executable");
  if (process.platform !== "win32") return spawn(command, args, opts); // same process group as the runner, so one group kill from the tick reaches it
  const file = findOnWindows(command);
  if (cli) {
    if (/\.(cmd|bat)$/i.test(file ?? "")) throw new Error("provider batch shims require a shell; configure node and the CLI script or a native executable");
    return spawn(file ?? command, args, opts);
  }
  if (!file || /\.(exe|com)$/i.test(file)) return spawn(file ?? command, args, opts);
  return spawn(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", `"${[file, ...args].map(quote).join(" ")}"`], { ...opts, windowsVerbatimArguments: true });
}

// One step: stdin text in, output appended to logFile. Resolves { code, reason } where reason is ok, timeout, silence or error.
let secondStop = null, secondCancelled = false;
function step({ name, command, args, stdin, logFile, minutes, silenceMinutes, cli = false, env = process.env, onOutput, side = false }) {
  return new Promise((resolve) => {
    if (side && secondCancelled) return resolve({ code: null, reason: "stopped" });
    let reason = null, child, last = Date.now();
    try { child = launch(command, args, { cwd: job.cwd, windowsHide: true, env, shell: false }, cli); }
    catch (e) { note(logFile, { type: "runner_error", step: name, message: String(e.message) }); return resolve({ code: 127, reason: "error" }); }
    const stop = (why) => { if (reason) return; reason = why; note(logFile, { type: "runner_kill", step: name, reason: why }); if (child.pid) killCommandTree(child.pid); };
    if (side) secondStop = () => stop("stopped");
    const limit = setTimeout(() => stop("timeout"), minutes * 60_000);
    const watch = setInterval(() => { if (Date.now() - last > silenceMinutes * 60_000) stop("silence"); }, 30_000);
    const out = (d) => { last = Date.now(); try { appendFileSync(logFile, d); } catch {} };
    child.stdout?.on("data", (d) => { out(d); onOutput?.(d); }); child.stderr?.on("data", out);
    child.stdin?.on("error", () => {});
    child.on("error", (e) => { note(logFile, { type: "runner_error", step: name, message: String(e.message) }); stop("error"); });
    child.on("close", (code) => { clearTimeout(limit); clearInterval(watch); resolve({ code, reason: reason ?? (code === 0 ? "ok" : "error") }); });
    try { child.stdin?.end(stdin); } catch {}
  });
}

const result = { startedAt: new Date().toISOString() };
const cli = job.builder === "cli", logFile = join(runDir, "run.log");
async function primaryReview() {
  try {
    if (job.builder && !["claude", "cli"].includes(job.builder)) throw new Error("unknown provider execution kind");
    const config = job.provider || cli ? loadRouteConfig() : null;
    const provider = config ? providersFor(config).find((p) => p.id === job.provider) : null;
    const route = { ...job, kind: "review" };
    const model = provider?.models.find((m) => m.id === job.model);
    if (config && (!provider || provider.kind !== (cli ? "cli" : "claude") || !model || (model.kinds && !model.kinds.includes("review")) || (model.sizes && !model.sizes.includes(job.size)))) throw new Error("the selected provider or model changed since routing; route the review again");
    const needs = config && (config.providers || config.requirements || job.needs?.length) ? requirementFor(route, config).needs : [];
    const missing = needs.filter((tool) => !provider.tools.includes(tool));
    if (missing.length) throw new Error(`the selected provider no longer has required tools: ${missing.join(", ")}; route the review again`);
    if (!cli && needs.some((tool) => !["read", "edit", "shell"].includes(tool)) && !provider?.reviewAllowedTools?.length) throw new Error("the selected Claude provider needs local reviewAllowedTools for the required review capabilities");
    const promptFile = join(runDir, "prompt.md");
    let prompt = readFileSync(promptFile, "utf8");
    if (job.advisor && !job.codex) {
      try { prompt += await guidance(config, job.provider, job.advisor, readFileSync(join(runDir, "input", "diff.patch"), "utf8"), runDir); } catch {}
    }
    if (cli) {
      const invocation = providerInvocation(config, route, { promptFile, runDir, cwd: job.cwd });
      let output = "";
      const primary = await step({ name: job.provider, command: invocation.file, args: fastArgs(job.provider, invocation.args), stdin: invocation.stdin ? prompt : undefined, logFile, minutes: job.minutes ?? invocation.timeoutMs / 60_000, silenceMinutes: job.silenceMinutes, cli: true, onOutput: (d) => { output = (output + d.toString()).slice(-400_000); } });
      let answer = "";
      if (primary.reason === "ok") {
        try { const file = join(runDir, "primary.md"); if (statSync(file).size <= 400_000) answer = readFileSync(file, "utf8").trim(); } catch {}
        const parsed = parseRun(output);
        answer ||= parsed.result || (/^\s*VERDICT:/i.test(output) ? output.trim() : "");
        if (parsed.error || !answer) primary.reason = "error";
        if (primary.reason === "ok" && readsIn(output) === 0) { primary.reason = "error"; note(logFile, { type: "runner_note", step: job.provider, reason: "the review read no file, so it is not posted" }); }
      }
      note(logFile, { type: "result", is_error: primary.reason !== "ok" || !answer, result: answer });
      return primary;
    }
    const env = { ...process.env };
    if (ownClaudeDir(provider?.configDir)) env.CLAUDE_CONFIG_DIR = provider.configDir;
    if (provider?.tokenEnv && process.env[provider.tokenEnv]) env.CLAUDE_CODE_OAUTH_TOKEN = process.env[provider.tokenEnv];
    const reviewTools = config?.providers ? provider.reviewAllowedTools ?? [] : [];
    const mcpArgs = config?.providers && provider.reviewMcpConfig ? ["--strict-mcp-config", "--mcp-config", provider.reviewMcpConfig] : reviewTools.length ? [] : ["--strict-mcp-config"];
    return await step({
      name: "claude", command: job.claudeCommand, logFile, minutes: job.minutes, silenceMinutes: job.silenceMinutes, env,
      stdin: prompt,
      args: ["-p", "--model", job.model, ...(/^(low|medium|high|xhigh|max)$/.test(job.effort ?? "") ? ["--effort", job.effort] : []), "--output-format", "stream-json", "--verbose", "--settings", join(runDir, "settings.json"),
        ...mcpArgs, "--no-session-persistence", ...(job.addDir ? ["--add-dir", job.addDir] : []), ...(job.codeDir ? ["--add-dir", job.codeDir] : []), "--tools", ["Read", "Grep", "Glob", ...reviewTools.filter((t) => /^[A-Z][A-Za-z]+$/.test(t))].join(","), "--allowedTools", ["Read", "Grep", "Glob", ...reviewTools].join(",")],
    });
  } catch (e) {
    note(logFile, { type: "runner_error", step: job.provider || "primary", message: String(e.message) });
    return { code: 127, reason: "error" };
  }
}
const fastArgs = (provider, args) => (job.codexFast && provider === "codex" && args[0] === "exec" ? ["exec", "-c", 'service_tier="fast"', ...args.slice(1)] : args);
const together = Boolean(job.together) && !job.secondOnly && Boolean(job.codex || job.second || job.backups?.length);
async function firstLook() {
const primary = job.secondOnly ? { code: 0, reason: "ok" } : await primaryReview();
if (!job.secondOnly) recordRun({repo:job.repo,kind:"review",model:job.model,logFile,ok:primary.code===0,assisted:!!job.assisted});
result.primary = primary;
enter({ firstEnd: new Date().toISOString(), firstOk: primary.reason === "ok", ...(primary.reason === "ok" && (job.codex || job.second) ? { stage: "second", ...(together ? {} : { secondAt: new Date().toISOString() }) } : { stage: "done" }) });
if (!cli) result.claude = primary;
if (together && primary.reason !== "ok") { secondCancelled = true; secondStop?.(); }
return primary;
}
async function codexLook() {
  const c = job.codex;
  const args = ["exec", ...(c.model ? ["-m", c.model] : []), ...(c.effort ? ["-c", `model_reasoning_effort=${c.effort}`] : []), "-s", "read-only", "-C", job.cwd, "--skip-git-repo-check", "-o", join(runDir, "codex.md"), "-"];
  result.codex = await step({ name: "codex", command: c.command, args: fastArgs("codex", args), logFile: join(runDir, "codex.log"), minutes: c.minutes, silenceMinutes: job.silenceMinutes, side: true, stdin: readFileSync(join(runDir, "codex-prompt.md"), "utf8") });
  recordRun({ repo: job.repo, kind: "review", model: c.model || "codex", logFile: join(runDir, "codex.log"), ok: result.codex.code === 0, assisted: false });
}
async function secondLook(s, secondLog) {
  const dir = join(runDir, "second"), config = loadRouteConfig();
  const size = () => { try { return statSync(secondLog).size; } catch { return 0; } };
  const attempt = async (promptFile) => {
    if (s.provider === "claude") {
      let output = "";
      const from = size();
      const run = await step({ name: "claude", side: true, command: job.claudeCommand, logFile: secondLog, minutes: s.minutes ?? job.minutes, silenceMinutes: job.silenceMinutes, stdin: readFileSync(promptFile, "utf8"), onOutput: (d) => { output = (output + d.toString()).slice(-400_000); },
        args: ["-p", "--model", s.model, ...(/^(low|medium|high|xhigh|max)$/.test(s.effort ?? "") ? ["--effort", s.effort] : []), "--output-format", "stream-json", "--verbose", "--settings", join(runDir, "settings.json"), "--strict-mcp-config", "--no-session-persistence", ...(job.addDir ? ["--add-dir", job.addDir] : []), "--tools", "Read,Grep,Glob", "--allowedTools", "Read,Grep,Glob"] });
      let answer = "", reads = null;
      if (run.reason === "ok") {
        const parsed = parseRun(output);
        answer = (parsed.result || "").trim();
        if (parsed.error || !answer) run.reason = "error";
        try { reads = readsIn(readFileSync(secondLog).subarray(from).toString("utf8")); } catch {}
      }
      return { run, answer, reads };
    }
    const invocation = providerInvocation(config, { kind: "review", size: s.size, provider: s.provider, account: s.provider, model: s.model, builder: "cli" }, { promptFile, runDir: dir, cwd: job.cwd });
    let output = "";
    const from = size();
    const run = await step({ name: s.provider, side: true, command: invocation.file, args: fastArgs(s.provider, invocation.args), stdin: invocation.stdin ? readFileSync(promptFile, "utf8") : undefined, logFile: secondLog, minutes: s.minutes ?? invocation.timeoutMs / 60_000, silenceMinutes: job.silenceMinutes, cli: true, onOutput: (d) => { output = (output + d.toString()).slice(-400_000); } });
    let answer = "", reads = null;
    if (run.reason === "ok") {
      try { const f = join(dir, "primary.md"); if (statSync(f).size <= 400_000) answer = readFileSync(f, "utf8").trim(); } catch {}
      answer ||= parseRun(output).result || output.trim();
      if (!answer) run.reason = "error";
      try { reads = readsIn(readFileSync(secondLog).subarray(from).toString("utf8")); } catch {}
    }
    return { run, answer, reads };
  };
  const promptFile = s.noShell && existsSync(join(dir, "prompt-noshell.md")) ? join(dir, "prompt-noshell.md") : s.code && existsSync(join(dir, "prompt-code.md")) ? join(dir, "prompt-code.md") : join(dir, "prompt.md");
  rmSync(join(dir, "primary.md"), { force: true });
  let got = await attempt(promptFile);
  if (got.run.reason === "ok" && got.reads === 0) {
    note(secondLog, { type: "runner_retry", step: "second", reason: "answered without reading any file" });
    const again = join(dir, s.noShell ? "prompt-noshell-reread.md" : "prompt-reread.md");
    writeFileSync(again, readFileSync(promptFile, "utf8") + REREAD);
    rmSync(join(dir, "primary.md"), { force: true });
    enter({ retry: 1 });
    got = await attempt(again);
    if (got.run.reason === "ok" && got.reads === 0) { got.run.reason = "unread"; note(secondLog, { type: "runner_note", step: "second", reason: "answered twice without reading any file" }); }
  }
  recordRun({ repo: job.repo, kind: "review", model: s.model, logFile: secondLog, ok: got.run.reason === "ok", assisted: false });
  return got;
}
const looks = [...(job.second && !job.codex ? [job.second] : []), ...(job.backups ?? [])];
async function otherLooks() {
  const tried = [];
  for (const [i, s] of looks.entries()) {
    const secondLog = join(runDir, i ? `second-${i + 1}.log` : "second.log");
    if (secondCancelled) break;
    if (i || job.codex) { enter({ secondProvider: s.provider, secondModel: s.model, secondName: s.name ?? s.provider, retry: 0, secondAt: new Date().toISOString(), secondLog: secondLog.split(/[\\/]/).pop() }); note(join(runDir, "second.log"), { type: "runner_note", step: "second", reason: `trying ${s.name ?? s.provider} for the second look` }); }
    let got;
    try { got = await secondLook(s, secondLog); }
    catch (e) { note(secondLog, { type: "runner_error", step: "second", message: String(e.message) }); got = { run: { code: 127, reason: "error" } }; }
    tried.push({ provider: s.provider, name: s.name ?? s.provider, model: s.model ?? null, reason: got.run.reason });
    result.second = { ...got.run, provider: s.provider, name: s.name ?? s.provider, model: s.model, log: secondLog.split(/[\\/]/).pop(), tried };
    if (got.run.reason === "ok") { writeFileSync(join(runDir, "second.md"), got.answer); break; }
  }
}
async function lookTwo() {
  if (job.codex) await codexLook();
  if (looks.length && result.codex?.reason !== "ok" && !secondCancelled) await otherLooks();
  if (together && !secondCancelled) enter({ secondEnd: new Date().toISOString(), secondReason: (result.second ?? result.codex)?.reason ?? null });
}
let primary;
if (together) {
  enter({ together: true, secondAt: new Date().toISOString() });
  [primary] = await Promise.all([firstLook(), lookTwo().catch((e) => note(join(runDir, "second.log"), { type: "runner_error", step: "second", message: String(e.message) }))]);
  if (primary.reason !== "ok") { delete result.codex; delete result.second; }
} else {
  primary = await firstLook();
  if (primary.reason === "ok") await lookTwo();
}
clearInterval(hb);
if (stage.secondAt) enter({ stage: "done", secondEnd: stage.secondEnd ?? new Date().toISOString() });
Object.assign(result, { firstEnd: stage.firstEnd, secondAt: stage.secondAt, secondEnd: stage.secondEnd });
result.endedAt = new Date().toISOString();
note(join(runDir, "run.log"), { type: "runner_exit", code: primary.code });
writeFileSync(join(runDir, "done.json"), JSON.stringify(result));
if (job.configFile && !process.env.PITWALL_NO_WAKE) { try { spawn(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), "tick.mjs"), "--config", job.configFile], { detached: true, stdio: "ignore", env: process.env, windowsHide: true }).unref(); } catch {} }
setTimeout(() => process.exit(0), 300);
