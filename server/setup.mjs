// First-run setup for the starter builder: check the tools, save builder.config.json, run a dry tick, then turn
// the builder on (a 5-minute schedule plus "brain" in config.json). The server calls this only for requests from
// 127.0.0.1, never over the phone door. Every command runs with an argument array; no shell string is ever built
// from what the page sends, and every value is checked first.
import { execFile, spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, normalize, resolve } from "node:path";
import { homedir } from "node:os";

const readJson = (f, d) => { try { return JSON.parse(readFileSync(f, "utf8")); } catch { return d; } };
const mtime = (f) => { try { return statSync(f).mtimeMs; } catch { return 0; } };
const WIN = process.platform === "win32", MAC = process.platform === "darwin";
const MODELS = ["sonnet", "opus", "haiku"];
export const RE = {
  repo: /^[A-Za-z0-9][\w.-]{0,38}\/[\w.-]{1,100}$/,
  login: /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/,
  label: /^[^\x00-\x1f\x7f"]{0,50}$/,
  prefix: /^[\w./-]{1,40}$/,
};
// Folders: absolute, no "..", none of the characters cmd.exe treats specially (a .cmd shim may see them).
const badPathChars = /[&|<>^%"!*?\x00-\x1f]/;
function folderOk(p) {
  if (typeof p !== "string" || !p.trim() || p.length > 260) return "Type a folder.";
  const t = p.trim().replace(/^~(?=$|[\\/])/, homedir());
  if (!isAbsolute(t)) return "Use a full path, like " + (WIN ? "C:\\work\\my-repo-builder" : "/home/you/work/my-repo-builder") + ".";
  if (t.split(/[\\/]/).includes("..")) return "The path may not contain \"..\".";
  if (badPathChars.test(t)) return "The path has a character that is not allowed here (& | < > ^ % \" ! * ?).";
  return null;
}
const cleanFolder = (p) => normalize(String(p).trim().replace(/^~(?=$|[\\/])/, homedir()));

export function makeSetup({ DATA, CODE, readConfig, onBrain, sys = {} }) {
  const PLATFORM = sys.platform ?? process.platform, WIN = PLATFORM === "win32", MAC = PLATFORM === "darwin";
  const HOME = sys.home ?? homedir();
  const ROOT = resolve(CODE, "..");
  const TICK = join(ROOT, "builder", "tick.mjs"), BRAINJS = join(ROOT, "builder", "brain.mjs"), BOTHJS = join(ROOT, "brains", "both.mjs");
  const BCFG = join(DATA, "builder.config.json"), SAVED = join(DATA, "setup.json"), OUT = join(DATA, "builder-tick.out");
  const TASK = /^[\w .()-]{1,60}$/.test(process.env.PITWALL_TASK_NAME ?? "") ? process.env.PITWALL_TASK_NAME : "Pitwall builder";
  const CRON_MARK = `# pitwall-builder ${DATA}`;
  const node = process.execPath;
  const brainCmd = () => [node, BRAINJS, "--config", BCFG];

  // ---- running a tool ---------------------------------------------------------------------------------------------
  function run(cmd, args, { timeout = 30_000, input = null, cwd } = {}) {
    if (sys.run) return Promise.resolve(sys.run(cmd, args, { timeout, input, cwd }));
    return new Promise((res) => {
      let c;
      try {
        c = execFile(cmd, args, { encoding: "utf8", timeout, windowsHide: true, maxBuffer: 16 << 20, cwd, env: { ...process.env, GH_PROMPT_DISABLED: "1", NO_COLOR: "1" } }, (err, out, errOut) =>
          res({ ok: !err, missing: err?.code === "ENOENT", timedOut: !!err?.killed, out: String(out ?? ""), err: String(errOut ?? "") || (err && !errOut ? String(err.message) : "") }));
      } catch (e) { return res({ ok: false, missing: false, out: "", err: String(e.message) }); }
      if (input != null) c.stdin.end(input);
    });
  }
  // On Windows a tool can be an .exe or an npm .cmd shim; execFile cannot start a .cmd without a shell, so a shim
  // goes through cmd.exe with arguments that were all checked against the patterns above.
  const where = new Map();
  async function resolveTool(name) {
    if (!WIN) return name;
    if (where.has(name)) return where.get(name);
    const r = await run("where", [name], { timeout: 10_000 });
    const hits = r.ok ? r.out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean) : [];
    const pick = hits.find((h) => /\.exe$/i.test(h)) ?? hits.find((h) => /\.(cmd|bat)$/i.test(h)) ?? null;
    where.set(name, pick);
    return pick;
  }
  async function tool(name, args, opts) {
    const p = await resolveTool(name);
    if (WIN && !p) return { ok: false, missing: true, out: "", err: `${name} was not found` };
    if (WIN && /\.(cmd|bat)$/i.test(p)) {
      if (args.some((a) => badPathChars.test(a))) return { ok: false, out: "", err: "argument refused" };
      return run(process.env.ComSpec || "cmd.exe", ["/d", "/c", p, ...args], opts);
    }
    return run(p, args, opts);
  }

  // ---- step 1: tools ----------------------------------------------------------------------------------------------
  const INSTALL = {
    gh: WIN ? "winget install --id GitHub.cli" : MAC ? "brew install gh" : "See https://github.com/cli/cli#installation",
    git: WIN ? "winget install --id Git.Git" : MAC ? "xcode-select --install" : "sudo apt install git",
    claude: "npm install -g @anthropic-ai/claude-code",
    node: WIN ? "winget install OpenJS.NodeJS.LTS" : MAC ? "brew install node" : "See https://nodejs.org",
  };
  let toolsCache = { at: 0, v: null };
  async function tools(force) {
    if (!force && toolsCache.v && Date.now() - toolsCache.at < 60_000) return toolsCache.v;
    if (force) where.clear();
    const [major, minor] = process.versions.node.split(".").map(Number);
    const nodeOk = major > 20 || (major === 20 && minor >= 11); // 20.11 or newer
    const [git, ghV, claudeV] = await Promise.all([tool("git", ["--version"]), tool("gh", ["--version"]), tool("claude", ["--version"])]);
    const [ghAuth, ghUser, claudeAuth] = await Promise.all([
      ghV.ok ? tool("gh", ["auth", "status"]) : null,
      ghV.ok ? tool("gh", ["api", "user", "--jq", ".login"]) : null,
      claudeV.ok ? tool("claude", ["auth", "status"]) : null,
    ]);
    const login = ghUser?.ok ? ghUser.out.trim() : "";
    let claudeIn = null; try { claudeIn = JSON.parse(claudeAuth?.out ?? "").loggedIn === true; } catch {}
    const apiKey = !!process.env.ANTHROPIC_API_KEY;
    const first = (s) => String(s ?? "").split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? "";
    const list = [
      { key: "node", label: "Node.js 20.11 or newer", state: nodeOk ? "ok" : "need", detail: `Node ${process.versions.node}`, fix: nodeOk ? null : INSTALL.node },
      { key: "git", label: "Git", state: git.ok ? "ok" : "need", detail: git.ok ? first(git.out) : "not installed", fix: git.ok ? null : INSTALL.git },
      { key: "gh", label: "GitHub CLI (gh)", state: ghV.ok ? "ok" : "need", detail: ghV.ok ? first(ghV.out) : "not installed", fix: ghV.ok ? null : INSTALL.gh },
      { key: "ghAuth", label: "Signed in to GitHub", state: !ghV.ok ? "wait" : ghAuth?.ok && login ? "ok" : "need",
        detail: !ghV.ok ? "install gh first" : login ? `signed in as ${login}` : "not signed in", fix: ghV.ok && !(ghAuth?.ok && login) ? "gh auth login" : null },
      { key: "claude", label: "Claude Code (claude)", state: claudeV.ok ? "ok" : "need", detail: claudeV.ok ? first(claudeV.out) : "not installed", fix: claudeV.ok ? null : INSTALL.claude },
      // claude auth status reads only the default account; an API key or another sign-in can still work, so this is a warning.
      { key: "claudeAuth", label: "Signed in to Claude", state: !claudeV.ok ? "wait" : claudeIn || apiKey ? "ok" : "warn",
        detail: !claudeV.ok ? "install claude first" : claudeIn ? "signed in" : apiKey ? "uses ANTHROPIC_API_KEY" : "could not confirm a sign-in",
        fix: claudeV.ok && !(claudeIn || apiKey) ? "claude" : null, fixNote: "then type /login and follow the steps" },
    ];
    const v = { list, login, ok: list.every((t) => t.state === "ok" || t.state === "warn") };
    toolsCache = { at: Date.now(), v };
    return v;
  }

  // ---- step 2: the project ----------------------------------------------------------------------------------------
  function project(login) {
    const c = readJson(BCFG, null);
    const values = { repo: c?.repo ?? "", assignee: c?.assignee || login || "", label: c?.label ?? "pitwall", trustedAuthors: (c?.trustedAuthors ?? []).join(", "), checkout: c?.checkout ?? "", model: c?.model ?? "sonnet", branchPrefix: c?.branchPrefix ?? "feat/issue-" };
    const problems = [];
    if (c) {
      if (!RE.repo.test(values.repo)) problems.push("The repository is missing.");
      if (!RE.login.test(values.assignee)) problems.push("The GitHub login is missing.");
      if (!values.checkout || !existsSync(join(values.checkout, ".git"))) problems.push("The checkout folder is not a git clone any more.");
    }
    return { saved: !!c, values, problems, state: c && !problems.length ? "ok" : "need", file: BCFG,
      suggest: join(homedir(), "pitwall-work") };
  }
  function checkForm(b) {
    const errors = {};
    const repo = String(b.repo ?? "").trim().replace(/^https?:\/\/github\.com\//i, "").replace(/\.git$/, "").replace(/\/$/, "");
    const assignee = String(b.assignee ?? "").trim().replace(/^@/, "");
    const label = String(b.label ?? "").trim(), model = String(b.model ?? "sonnet"), branchPrefix = String(b.branchPrefix ?? "feat/issue-").trim();
    if (!RE.repo.test(repo)) errors.repo = "Write it as owner/name, for example octocat/hello-world.";
    if (!RE.login.test(assignee)) errors.assignee = "A GitHub login: letters, digits and dashes.";
    if (!RE.label.test(label)) errors.label = "At most 50 characters, no quotes.";
    if (!MODELS.includes(model)) errors.model = "Pick one of the listed models.";
    if (!RE.prefix.test(branchPrefix)) errors.branchPrefix = "Letters, digits and - _ . / only.";
    const trustedAuthors = [...new Set(String(b.trustedAuthors ?? "").split(/[\s,]+/).map((x) => x.trim().replace(/^@/, "")).filter(Boolean))];
    if (trustedAuthors.length > 50 || trustedAuthors.some((x) => !RE.login.test(x))) errors.trustedAuthors = "GitHub logins separated by commas, for example alice, bob.";
    const fe = folderOk(b.checkout);
    if (fe) errors.checkout = fe;
    return { errors, v: { repo, assignee, label, model, branchPrefix, trustedAuthors, checkout: fe ? "" : cleanFolder(b.checkout) } };
  }
  async function save(b) {
    const { errors, v } = checkForm(b);
    if (!errors.checkout) {
      if (resolve(v.checkout) === ROOT || resolve(v.checkout).startsWith(ROOT + (WIN ? "\\" : "/"))) errors.checkout = "Pick a folder outside Pitwall itself.";
      else if (!existsSync(v.checkout)) errors.checkout = "This folder does not exist yet. Press \"Clone it for me\" to make it.";
      else if (!existsSync(join(v.checkout, ".git"))) errors.checkout = "This folder is not a git clone. Pick a clone of the repository, or an empty new folder to clone into.";
    }
    if (!errors.repo) {
      const r = await tool("gh", ["repo", "view", v.repo, "--json", "nameWithOwner,viewerPermission"]);
      let j = null; try { j = JSON.parse(r.out); } catch {}
      if (!j) errors.repo = r.missing ? "Install gh first (step 1)." : "GitHub does not show this repository to you. Check the name and that you are signed in to the right account.";
      else if (!["ADMIN", "MAINTAIN", "WRITE"].includes(j.viewerPermission)) errors.repo = `You can only read ${j.nameWithOwner}. The builder needs write access to open pull requests.`;
      else v.repo = j.nameWithOwner;
    }
    if (!errors.checkout && !errors.repo) {
      const r = await tool("git", ["-C", v.checkout, "remote", "get-url", "origin"], { timeout: 10_000 });
      const url = r.out.trim().toLowerCase().replace(/\.git$/, "");
      if (r.ok && !url.endsWith("/" + v.repo.toLowerCase()) && !url.endsWith(":" + v.repo.toLowerCase())) errors.checkout = `This folder is a clone of ${r.out.trim()}, not ${v.repo}.`;
    }
    if (Object.keys(errors).length) return { ok: false, errors, output: "Not saved. Fix the marked fields." };
    const old = readJson(BCFG, {});
    const next = { ...old, ...v, dataDir: old.dataDir || join(DATA, "builder") };
    mkdirSync(DATA, { recursive: true });
    writeFileSync(BCFG, JSON.stringify(next, null, 2) + "\n");
    return { ok: true, output: `Saved to ${BCFG}.` };
  }
  async function clone(b) {
    const { errors, v } = checkForm({ ...b, model: "sonnet", branchPrefix: "x", trustedAuthors: "" });
    if (errors.repo || errors.checkout) return { ok: false, errors: { repo: errors.repo, checkout: errors.checkout }, output: "Not cloned. Fix the marked fields." };
    if (existsSync(v.checkout)) return { ok: false, errors: { checkout: existsSync(join(v.checkout, ".git")) ? "This folder is already a clone. Press Save instead." : "This folder already exists. Pick a new folder name to clone into." }, output: "Not cloned." };
    if (resolve(v.checkout).startsWith(ROOT)) return { ok: false, errors: { checkout: "Pick a folder outside Pitwall itself." }, output: "Not cloned." };
    mkdirSync(dirname(v.checkout), { recursive: true });
    const r = await tool("gh", ["repo", "clone", v.repo, v.checkout], { timeout: 15 * 60_000 });
    if (!r.ok) return { ok: false, errors: { checkout: (r.err || r.out).split(/\r?\n/).filter(Boolean).slice(-2).join(" ").slice(0, 300) || "The clone failed." }, output: "The clone failed." };
    return { ok: true, output: `Cloned ${v.repo} into ${v.checkout}. Now press Save.` };
  }

  // ---- step 3: dry run --------------------------------------------------------------------------------------------
  async function dry() {
    if (project("").state !== "ok") return { ok: false, output: "Save the project first (step 2)." };
    const r = await run(node, [TICK, "--dry", "--config", BCFG], { timeout: 4 * 60_000, cwd: ROOT });
    const text = (r.out + "\n" + r.err).trim();
    let parsed = null;
    const at = r.out.indexOf("\n{"), start = r.out.startsWith("{") ? 0 : at >= 0 ? at + 1 : -1;
    if (start >= 0) { try { parsed = JSON.parse(r.out.slice(start)); } catch {} }
    const result = { at: new Date().toISOString(), configAt: mtime(BCFG), ok: !!parsed && r.ok, wouldStart: parsed?.wouldStart ?? null,
      report: (parsed?.report ?? []).slice(0, 60), lines: (parsed ? r.out.slice(0, start) + "\n" + r.err : text).split(/\r?\n/).filter((l) => l.trim()).slice(-40).map((l) => l.slice(0, 400)),
      why: parsed ? null : r.timedOut ? "The dry run took more than 4 minutes and was stopped." : "The dry run did not finish. Its output is below." };
    writeFileSync(SAVED, JSON.stringify({ ...readJson(SAVED, {}), dry: result }, null, 2));
    return { ok: result.ok, output: result.ok ? "Dry run finished." : result.why, dry: result };
  }

  // ---- step 4: schedule and brain ---------------------------------------------------------------------------------
  const launcher = join(DATA, WIN ? "run-builder.cmd" : "run-builder.sh");
  const cronLine = () => `*/5 * * * * "${node}" "${TICK}" --config "${BCFG}" >> "${OUT}" 2>&1 ${CRON_MARK}`;
  const samePath = (a, b) => {
    if (typeof a !== "string" || !a) return false;
    const n = (p) => { const r = resolve(p); return WIN ? r.toLowerCase() : r; };
    return n(a) === n(b);
  };
  const flagIs = (a, name, want) => a.some((x, i) => (x === name && samePath(a[i + 1], want)) || (x.startsWith(name + "=") && samePath(x.slice(name.length + 1), want)));
  const isBoth = (x) => samePath(x, BOTHJS) || /(^|[\\/])brains[\\/]both\.mjs$/i.test(x);
  function brainKind() {
    const b = readConfig().brain;
    if (!Array.isArray(b) || !b.length) return null;
    const a = b.map(String);
    if (a.some(isBoth)) return flagIs(a, "--builder-config", BCFG) ? "both" : "bothOther";
    if (a.some((x) => samePath(x, BRAINJS)) && a.some((x) => samePath(x, BCFG))) return "builder";
    return null;
  }
  const brainOn = () => ["builder", "both"].includes(brainKind());
  const runsTick = (a) => a.some((x) => samePath(x, TICK)) && a.some((x, i) => x === "--config" && samePath(a[i + 1], BCFG));
  const LABEL = /^[A-Za-z0-9][\w.-]{0,199}$/;
  const shq = (p) => (/^[\w@%+=:,./-]+$/.test(p) ? p : `'${p.replace(/'/g, "'\\''")}'`);
  async function launchdAgent() {
    if (!MAC) return null;
    const uid = sys.uid ?? process.getuid?.();
    if (!Number.isInteger(uid) || uid < 0) return null;
    const dir = join(HOME, "Library", "LaunchAgents");
    let files = [], stopped = null;
    try { files = readdirSync(dir).filter((f) => /\.plist$/i.test(f)).sort(); } catch { return null; }
    for (const f of files.slice(0, 500)) {
      const file = join(dir, f);
      let raw = "";
      try { if (statSync(file).size > 1_000_000) continue; raw = readFileSync(file, "latin1"); } catch { continue; }
      if (!raw.includes("tick.mjs")) continue;
      const pa = await run("plutil", ["-extract", "ProgramArguments", "json", "-o", "-", file], { timeout: 10_000 });
      let a = null; try { a = JSON.parse(pa.out); } catch {}
      if (!pa.ok || !Array.isArray(a) || !runsTick(a.map(String))) continue;
      const lb = await run("plutil", ["-extract", "Label", "raw", "-o", "-", file], { timeout: 10_000 });
      const label = lb.ok ? lb.out.trim() : "";
      if (!LABEL.test(label)) continue;
      const pr = await run("launchctl", ["print", `gui/${uid}/${label}`], { timeout: 10_000 });
      if (pr.ok) return { label, plist: file, uid, loaded: true };
      stopped ??= { label, plist: file, uid, loaded: false };
    }
    return stopped;
  }
  async function schedule() {
    if (WIN) {
      const r = await run("schtasks", ["/Query", "/TN", TASK, "/FO", "CSV", "/NH"], { timeout: 15_000 });
      const cols = r.ok ? (r.out.trim().split(/\r?\n/)[0].match(/"([^"]*)"/g) ?? []).map((x) => x.slice(1, -1)) : [];
      return { kind: "schtasks", name: TASK, exists: r.ok, status: cols[2] ?? null, next: cols[1] ?? null };
    }
    const r = await run("crontab", ["-l"], { timeout: 10_000 });
    const cron = r.ok && r.out.includes(CRON_MARK);
    const agent = await launchdAgent();
    if (agent) return { kind: "launchd", label: agent.label, plist: agent.plist, loaded: agent.loaded, exists: agent.loaded, cron, line: cronLine(),
      stop: agent.loaded ? `launchctl bootout gui/${agent.uid}/${agent.label}` : null, start: agent.loaded ? null : `launchctl bootstrap gui/${agent.uid} ${shq(agent.plist)}` };
    return { kind: "cron", exists: cron, cron, line: cronLine() };
  }
  function writeBrain(on) {
    const f = join(DATA, "config.json"), c = readJson(f, {});
    if (on) c.brain = brainCmd(); else delete c.brain;
    mkdirSync(DATA, { recursive: true });
    writeFileSync(f, JSON.stringify(c, null, 2) + "\n");
    onBrain(on ? c.brain : null);
  }
  async function removeCron() {
    const cur = await run("crontab", ["-l"], { timeout: 10_000 });
    if (!cur.ok || !cur.out.includes(CRON_MARK)) return { ok: true, removed: false };
    const r = await run("crontab", ["-"], { timeout: 10_000, input: cur.out.split("\n").filter((l) => l && !l.includes(CRON_MARK)).join("\n") + "\n" });
    return { ok: r.ok, removed: r.ok, err: (r.err || r.out).trim().slice(0, 300) };
  }
  async function enable() {
    if (project("").state !== "ok") return { ok: false, output: "Save the project first (step 2)." };
    const d = readJson(SAVED, {}).dry;
    if (!d?.ok) return { ok: false, output: "Run the dry run first (step 3) so you know what it will pick up." };
    const kind = brainKind();
    if (kind === "bothOther") return { ok: false, output: `config.json runs brains/both.mjs with another builder config, so Pitwall leaves it as it is and changes nothing. To use this setup, give that brain "--builder-config" "${BCFG}".` };
    const s = await schedule();
    if (s.kind === "launchd" && !s.loaded) return { ok: false, output: `The launchd agent ${s.label} runs this builder but is not loaded now, so Pitwall adds no cron line beside it and changes nothing. To start it, run: ${s.start}. Or delete ${s.plist}, and Pitwall adds its own cron line, which runs without your keychain.` };
    mkdirSync(DATA, { recursive: true });
    if (s.kind !== "launchd") {
      if (WIN) {
        writeFileSync(launcher, `@echo off\r\n"${node}" "${TICK}" --config "${BCFG}" >> "${OUT}" 2>&1\r\n`);
        const r = await run("schtasks", ["/Create", "/TN", TASK, "/SC", "MINUTE", "/MO", "5", "/TR", `conhost.exe --headless "${launcher}"`, "/F"], { timeout: 20_000 });
        if (!r.ok) return { ok: false, output: "Windows did not create the task: " + (r.err || r.out).trim().slice(0, 300) };
      } else {
        const cur = await run("crontab", ["-l"], { timeout: 10_000 });
        const keep = (cur.ok ? cur.out : "").split("\n").filter((l) => l && !l.includes(CRON_MARK));
        const r = await run("crontab", ["-"], { timeout: 10_000, input: [...keep, cronLine()].join("\n") + "\n" });
        if (!r.ok) return { ok: false, output: "Could not add the cron line: " + (r.err || r.out).trim().slice(0, 300) + ". Add this line yourself with crontab -e: " + cronLine() };
      }
    }
    if (kind !== "both") writeBrain(true);
    if (s.kind === "launchd") return { ok: true, output: `The builder is on. The launchd agent ${s.label} runs it every 5 minutes, so Pitwall added no schedule of its own.${kind === "both" ? " config.json keeps its combined brain (brains/both.mjs)." : ""}` };
    try { (sys.spawn ?? spawn)(node, [TICK, "--config", BCFG], { cwd: ROOT, detached: true, stdio: "ignore", windowsHide: true })?.unref?.(); } catch {}
    return { ok: true, output: `The builder is on. It checks GitHub every 5 minutes.${kind === "both" ? " config.json keeps its combined brain (brains/both.mjs)." : ""}` };
  }
  async function disable() {
    const s = await schedule();
    let removed = false;
    if (WIN) {
      if (s.exists) { const r = await run("schtasks", ["/Delete", "/TN", TASK, "/F"], { timeout: 20_000 }); if (!r.ok) return { ok: false, output: "Windows did not remove the task: " + (r.err || r.out).trim().slice(0, 300) }; removed = true; }
    } else {
      const r = await removeCron();
      if (!r.ok) return { ok: false, output: "Could not remove the cron line: " + (r.err || "crontab failed") };
      removed = r.removed;
    }
    if (s.kind === "launchd") return { ok: true, output: `${removed ? "Removed Pitwall's own cron line. " : "Pitwall has no schedule of its own here. "}${s.loaded ? `The builder still runs every 5 minutes from the launchd agent ${s.label}, which Pitwall did not make and leaves alone. To stop it, run: ${s.stop}` : `The launchd agent ${s.label} is not loaded now, and Pitwall leaves it as it is.`}` };
    const kind = brainKind();
    if (kind === "builder") writeBrain(false);
    if (kind === "both" || kind === "bothOther") return { ok: true, output: "The builder is off: no schedule. config.json keeps its combined brain (brains/both.mjs), because it also runs the reviewer. Your settings are kept." };
    return { ok: true, output: kind === "builder" ? "The builder is off: no schedule, and the panel shows Setup again. Your settings are kept." : "The builder is off: no schedule. Your settings are kept." };
  }

  async function status(force = false) {
    const t = await tools(force);
    const p = project(t.login);
    const d = readJson(SAVED, {}).dry ?? null;
    const dryState = !d ? "need" : d.configAt !== mtime(BCFG) ? "old" : d.ok ? "ok" : "fail";
    const s = await schedule(), kind = brainKind(), on = ["builder", "both"].includes(kind);
    return { tools: t, project: p, dry: d && { ...d, state: dryState }, schedule: s, brain: kind, brainOn: on, on: on && s.exists,
      platform: PLATFORM, data: DATA, models: MODELS };
  }

  let busy = null;
  async function handle(step, body) {
    const steps = { check: () => status(true), save: () => save(body), clone: () => clone(body), dry, enable, disable };
    if (!steps[step]) return { code: 400, body: { ok: false, output: "unknown setup step" } };
    if (busy) return { code: 409, body: { ok: false, output: `Still busy with "${busy}". Wait for it to finish.` } };
    busy = step;
    try {
      const r = await steps[step]();
      return { code: 200, body: step === "check" ? { ok: true, status: r } : { ...r, status: await status(false) } };
    } finally { busy = null; }
  }
  return { status, handle, brainOn };
}
