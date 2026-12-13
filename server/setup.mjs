import {validRepo,projects,change} from "./projects.mjs";
// First-run setup for the starter builder: check the tools, save builder.config.json, run a dry tick, then turn
// the builder on (a 5-minute schedule plus "brain" in config.json). The server calls this only for requests from
// 127.0.0.1, never over the phone door. Every command runs with an argument array; no shell string is ever built
// from what the page sends, and every value is checked first.
import { createHash } from "node:crypto";
import { providersFor } from "../core/providers.mjs";
import { loadRouteConfig } from "../core/config.mjs";
import { execFile, spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, normalize, resolve } from "node:path";
import { homedir } from "node:os";

const readJson = (f, d) => { try { return JSON.parse(readFileSync(f, "utf8")); } catch { return d; } };
const mtime = (f) => { try { return statSync(f).mtimeMs; } catch { return 0; } };
const WIN = process.platform === "win32", MAC = process.platform === "darwin";
const MODELS = ["auto", "sonnet", "opus", "haiku"];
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
  const managed = join(DATA, "setup-providers.json");
  const configured = process.env.PITWALL_ROUTE_CONFIG ? resolve(process.env.PITWALL_ROUTE_CONFIG) : join(ROOT, "core", "route.config.json");
  const monitor = join(ROOT, "examples", "minimal-brain.mjs");
  const digest = () => {
    const hash = createHash("sha256");
    const b = readJson(BCFG, {});
    for (const path of [BCFG, b.setupRoute, join(DATA, "route-settings.json"), join(b.dataDir || DATA, "settings.json")]) {
      if (path) hash.update(path).update(existsSync(path) ? readFileSync(path) : "missing");
    }
    return hash.digest("hex");
  };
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
      if (input != null) {
        // A rejected schedule can close its pipe before the input finishes.
        c.stdin.once("error", err => res({ ok: false, out: "", err: err.message }));
        c.stdin.end(input);
      }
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
  async function codexCommand() {
    const bin = await resolveTool("codex");
    if (!bin) return null;
    if (!/\.(cmd|bat)$/i.test(bin)) return [bin];
    const js = join(dirname(bin), "node_modules", "@openai", "codex", "bin", "codex.js");
    return existsSync(js) ? [node, js] : null;
  }
  async function tools(force) {
    if (!force && toolsCache.v && Date.now() - toolsCache.at < 60_000) return toolsCache.v;
    if (force) where.clear();
    const [major, minor] = process.versions.node.split(".").map(Number);
    const nodeOk = major > 20 || (major === 20 && minor >= 11); // 20.11 or newer
    const [git, ghV, claudeV, codexV] = await Promise.all([tool("git", ["--version"]), tool("gh", ["--version"]), tool("claude", ["--version"]), tool("codex", ["--version"])]);
    const [ghAuth, ghUser, claudeAuth, codexAuth] = await Promise.all([
      ghV.ok ? tool("gh", ["auth", "status"]) : null,
      ghV.ok ? tool("gh", ["api", "user", "--jq", ".login"]) : null,
      claudeV.ok ? tool("claude", ["auth", "status"]) : null,
      codexV.ok ? tool("codex", ["login", "status"]) : null,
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
    ];
    const detected = [];
    const claude = claudeV.ok && (claudeIn || apiKey);
    if (claude) detected.push("claude");
    const codex = codexAuth?.ok && !!(await codexCommand());
    if (codex) detected.push("codex");
    let catalog = [];
    if (existsSync(configured)) {
      try {
        JSON.parse(readFileSync(configured, "utf8"));
        catalog = providersFor(loadRouteConfig(configured)).map(p => p.id);
      } catch { /* display an invalid local catalog without substituting another account */ }
    }
    const active = existsSync(configured) ? catalog : detected;
    list.push({key:"providers", label:"Coding agents", state:active.length ? "ok" : "warn",
      detail: existsSync(configured) ? catalog.length ? "Configured locally: " + catalog.join(", ") : "Check your local route configuration"
        : detected.length ? "Signed in: " + detected.join(", ") : "Monitor only until you sign in to a supported agent"});
    if (codexV.ok && !codex) list.push({key:"codex",label:"Codex",state:"warn",detail:codexAuth?.ok ? "Native executable or supported npm install required" : "Sign in with codex login"});
    if (claudeV.ok && !claude) list.push({key:"claude",label:"Claude Code",state:"warn",detail:"Sign-in not confirmed. Run claude auth login."});
    const v = { list, login, detected, catalog, ok: list.every((t) => t.state === "ok" || t.state === "warn") };
    toolsCache = { at: Date.now(), v };
    return v;
  }

  // ---- step 2: the project ----------------------------------------------------------------------------------------
  function project(login) {
    const c = readJson(BCFG, null);
    const values = { repo: c?.repo ?? "", assignee: c?.assignee || login || "", label: c?.label ?? "pitwall", trustedAuthors: (c?.trustedAuthors ?? []).join(", "), checkout: c?.checkout ?? "", model: !c || c.router ? "auto" : c.model ?? "sonnet", branchPrefix: c?.branchPrefix ?? "feat/issue-" };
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
    const label = String(b.label ?? "").trim(), model = String(b.model ?? "auto"), branchPrefix = String(b.branchPrefix ?? "feat/issue-").trim();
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
      const push = await tool("git", ["-C",v.checkout,"remote","get-url","--push","--all","origin"], {timeout:10000});
      const origins = [url,push.out.trim().toLowerCase().replace(/\.git$/, "")];
      if (!r.ok || !push.ok || !origins.every(remote => ["https://github.com/","git@github.com:","ssh://git@github.com/"].some(prefix => remote === prefix + v.repo.toLowerCase()))) errors.checkout = `Could not verify origin for ${v.repo}.`;
    }
    if (Object.keys(errors).length) return { ok: false, errors, output: "Not saved. Fix the marked fields." };
    if(projects(DATA).some(p=>p.repo.toLowerCase()===v.repo.toLowerCase()))return {ok:false,output:"Remove this additional repository before making it primary."};
    const old = readJson(BCFG, {});
    if (old.router && !old.setupRoute && !existsSync(configured)) return {ok:false, output:"Restore the existing local router configuration before changing this project."};
    const t = await tools(true);
    if (!t.ok) return {ok:false, output:"Check Git, GitHub and Node first."};
    const scheduleState = await schedule();
    if (scheduleState.exists || scheduleState.unknown) return {ok:false,output:"Verify that the system scheduler is available and turn off any existing schedule first."};
    const auto = v.model === "auto";
    let setupRoute;
    if (auto && (existsSync(configured) || process.env.PITWALL_ROUTE_CONFIG)) {
      if (!t.catalog.length) return {ok:false,output:"Fix the configured provider catalog first."};
      setupRoute = configured;
    } else if (auto) {
      if (!t.detected.length) return {ok:false,output:"Sign in to Claude Code or Codex, or use Monitor only."};
      setupRoute = managed;
      const providers = [];
      if (t.detected.includes("codex")) providers.push({id:"codex",kind:"cli",label:"Codex",meter:"unknown",
        command:[...await codexCommand(),"exec","--sandbox","workspace-write","--add-dir","{runDir}","-"],
        models:[{id:"default",tier:4}],tools:[]});
      if (t.detected.includes("claude")) providers.push({id:"claude",label:"Claude Code",kind:"claude",meter:"unknown",
        models:[{id:"sonnet",tier:3},{id:"opus",tier:4}],tools:[]});
      providersFor({providers});
      mkdirSync(DATA,{recursive:true});
      const options = readJson(managed, {})?.guidance === false ? {guidance:false} : {};
      writeFileSync(managed, JSON.stringify({providers,...options},null,2)+"\n");
    } else if (!t.detected.includes("claude")) return {ok:false,output:"Sign in to Claude Code or select Auto."};
    const next = { ...old, ...v, router:auto, setupRoute, model:auto ? "sonnet" : v.model, dataDir: old.dataDir || join(DATA, "builder") };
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
    const revision = digest();
    const r = await run(node, [TICK, "--dry", "--config", BCFG], { timeout: 4 * 60_000, cwd: ROOT });
    const text = (r.out + "\n" + r.err).trim();
    let parsed = null;
    const at = r.out.indexOf("\n{"), start = r.out.startsWith("{") ? 0 : at >= 0 ? at + 1 : -1;
    if (start >= 0) { try { parsed = JSON.parse(r.out.slice(start)); } catch {} }
    const result = { at: new Date().toISOString(), configAt: mtime(BCFG), revision, ok: !!parsed && r.ok && revision === digest(),
      route: parsed?.route ? {hold:!!parsed.route.hold, why:parsed.route.why, provider:parsed.route.provider, model:parsed.route.model} : null, wouldStart: parsed?.wouldStart ?? null,
      report: (parsed?.report ?? []).slice(0, 60), lines: (parsed ? r.out.slice(0, start) + "\n" + r.err : text).split(/\r?\n/).filter((l) => l.trim()).slice(-40).map((l) => l.slice(0, 400)),
      why: parsed ? revision !== digest() ? "Configuration changed. Preview again." : null : r.timedOut ? "The dry run took more than 4 minutes and was stopped." : "The dry run did not finish. Its output is below." };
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
  const ours = line => line.trimEnd().endsWith(CRON_MARK);
  async function readCron() {
    const r = await run("crontab", ["-l"], { timeout: 10_000 });
    if (r.ok) return r.out;
    if (!r.out && /^(?:crontab: )?no crontab for [^\n]+$/i.test(r.err.trim())) return "";
    return null;
  }
  async function schedule() {
    if (WIN) {
      const r = await run("schtasks", ["/Query", "/TN", TASK, "/FO", "CSV", "/NH"], { timeout: 15_000 });
      const cols = r.ok ? (r.out.trim().split(/\r?\n/)[0].match(/"([^"]*)"/g) ?? []).map((x) => x.slice(1, -1)) : [];
      return { kind: "schtasks", name: TASK, exists: r.ok, unknown: !r.ok && !/cannot find the file|does not exist/i.test(r.err), status: cols[2] ?? null, next: cols[1] ?? null };
    }
    const cur = await readCron();
    const cron = cur?.split("\n").some(ours) ?? false;
    const agent = await launchdAgent();
    if (agent) return { kind: "launchd", label: agent.label, plist: agent.plist, loaded: agent.loaded, exists: agent.loaded, unknown: false, cron, line: cronLine(),
      stop: agent.loaded ? `launchctl bootout gui/${agent.uid}/${agent.label}` : null, start: agent.loaded ? null : `launchctl bootstrap gui/${agent.uid} ${shq(agent.plist)}` };
    return { kind: "cron", unknown: cur === null, exists: cron, cron, line: cronLine() };
  }
  function writeBrain(on) {
    const f = join(DATA, "config.json"), c = readJson(f, {});
    if (on) c.brain = brainCmd(); else delete c.brain;
    mkdirSync(DATA, { recursive: true });
    writeFileSync(f, JSON.stringify(c, null, 2) + "\n");
    onBrain(on ? c.brain : null);
  }
  function watching() {
    const cmd = readConfig().brain;
    return Array.isArray(cmd) && cmd[1] === monitor && cmd.length === 4;
  }
  function unwatch() {
    if (!watching()) return {ok:false,output:"No starter monitor is running."};
    writeBrain(false);
    return {ok:true,output:"Monitoring stopped."};
  }
  async function watch(b) {
    const repo = String(b.repo ?? "").trim();
    if (!RE.repo.test(repo)) return {ok:false,output:"Enter owner/name first."};
    const existing = await schedule();
    if (readConfig().brain || existing.exists) return {ok:false,output:"A controller or schedule already exists. Turn it off before changing modes."};
    const r = await tool("gh", ["repo","view",repo,"--json","nameWithOwner"]);
    if (!r.ok) return {ok:false,output:"GitHub could not verify repository access."};
    const cmd = [node,monitor,repo,join(DATA,"watch-"+encodeURIComponent(repo)+".json")];
    mkdirSync(DATA,{recursive:true});
    writeFileSync(join(DATA,"config.json"),JSON.stringify({...readConfig(),brain:cmd},null,2)+"\n");
    onBrain(cmd);
    return {ok:true,output:"Monitoring "+repo+". No agent or GitHub writes."};
  }
  async function enable() {
    if (project("").state !== "ok") return { ok: false, output: "Save the project first (step 2)." };
    const existing = await schedule();
    if ((existing.exists && existing.kind !== "launchd") || existing.unknown)
      return {ok:false,output:"Could not confirm a free schedule. Check the system scheduler before enabling."};
    const d = readJson(SAVED, {}).dry;
    const current = readJson(BCFG,{});
    const t = await tools(true);
    if (!t.ok || (current.setupRoute === managed && !readJson(managed,{}).providers?.every(p=>t.detected.includes(p.id))) ||
        (!current.router && !t.detected.includes("claude")))
      return {ok:false, output:"Sign-in or tool availability changed. Check the tools and save again."};
    if (!d?.ok || d.revision !== digest() || d.configAt !== mtime(BCFG)) return { ok: false, output: "Run the dry run first (step 3) so you know what it will pick up." };
    const kind = brainKind();
    if (kind === "bothOther") return { ok: false, output: `config.json runs brains/both.mjs with another builder config, so Pitwall leaves it as it is and changes nothing. To use this setup, give that brain "--builder-config" "${BCFG}".` };
    if (existing.kind === "launchd" && !existing.loaded) return { ok: false, output: `The launchd agent ${existing.label} runs this builder but is not loaded now, so Pitwall adds no cron line beside it and changes nothing. To start it, run: ${existing.start}. Or delete ${existing.plist}, and Pitwall adds its own cron line, which runs without your keychain.` };
    mkdirSync(DATA, { recursive: true });
    if (existing.kind !== "launchd") {
      if (WIN) {
        // conhost --headless keeps a console window from flashing up every 5 minutes.
        writeFileSync(launcher, `@echo off\r\n"${node}" "${TICK}" --config "${BCFG}" >> "${OUT}" 2>&1\r\n`);
        const r = await run("schtasks", ["/Create", "/TN", TASK, "/SC", "MINUTE", "/MO", "5", "/TR", `conhost.exe --headless "${launcher}"`, "/F"], { timeout: 20_000 });
        if (!r.ok) return { ok: false, output: "Windows did not create the task: " + (r.err || r.out).trim().slice(0, 300) };
      } else {
        const cur = await readCron();
        if (cur === null) return {ok:false,output:"Cannot read crontab. No schedule changes made."};
        const keep = cur.split("\n").filter(l => !ours(l));
        const r = await run("crontab", ["-"], { timeout: 10_000, input: [...keep, cronLine()].join("\n") + "\n" });
        if (!r.ok) return { ok: false, output: "Could not add the cron line: " + (r.err || r.out).trim().slice(0, 300) + ". Add this line yourself with crontab -e: " + cronLine() };
      }
    }
    if (!(await schedule()).exists) return { ok: false, output: "Could not confirm the schedule. Check the system scheduler." };
    if (kind !== "both") writeBrain(true);
    if (existing.kind === "launchd") return { ok: true, output: `The builder is on. The launchd agent ${existing.label} runs it every 5 minutes, so Pitwall added no schedule of its own.${kind === "both" ? " config.json keeps its combined brain (brains/both.mjs)." : ""}` };
    try { (sys.spawn ?? spawn)(node, [TICK, "--config", BCFG], { cwd: ROOT, detached: true, stdio: "ignore", windowsHide: true })?.unref?.(); } catch {}
    return { ok: true, output: `The builder is on. It checks GitHub every 5 minutes.${kind === "both" ? " config.json keeps its combined brain (brains/both.mjs)." : ""}` };
  }
  async function disable() {
    const s = await schedule();
    let removed = false;
    if (WIN) {
      if (s.exists) { const r = await run("schtasks", ["/Delete", "/TN", TASK, "/F"], { timeout: 20_000 }); if (!r.ok) return { ok: false, output: "Windows did not remove the task: " + (r.err || r.out).trim().slice(0, 300) }; removed = true; }
    } else {
      const cur = await readCron();
      if (cur === null) return { ok: false, output: "Cannot read crontab. No schedule changes made." };
      if (cur.split("\n").some(ours)) {
        const r = await run("crontab", ["-"], { timeout: 10_000, input: cur.split("\n").filter((l) => !ours(l)).join("\n") });
        if (!r.ok) return { ok: false, output: "Could not remove the schedule. Check crontab." };
        removed = true;
      }
    }
    if (s.kind === "launchd") return { ok: true, output: `${removed ? "Removed Pitwall's own cron line. " : "Pitwall has no schedule of its own here. "}${s.loaded ? `The builder still runs every 5 minutes from the launchd agent ${s.label}, which Pitwall did not make and leaves alone. To stop it, run: ${s.stop}` : `The launchd agent ${s.label} is not loaded now, and Pitwall leaves it as it is.`}` };
    const after = await schedule();
    if (after.unknown || after.exists) return { ok: false, output: "Could not confirm removal. The schedule may still run." };
    const kind = brainKind();
    if (kind === "builder") writeBrain(false);
    if (kind === "both" || kind === "bothOther") return { ok: true, output: "The builder is off: no schedule. config.json keeps its combined brain (brains/both.mjs), because it also runs the reviewer. Your settings are kept." };
    return { ok: true, output: kind === "builder" ? "The builder is off: no schedule, and the panel shows Setup again. Your settings are kept." : "The builder is off: no schedule. Your settings are kept." };
  }

  async function status(force = false) {
    const t = await tools(force);
    const p = project(t.login);
    const d = readJson(SAVED, {}).dry ?? null;
    const dryState = !d ? "need" : d.revision !== digest() || d.configAt !== mtime(BCFG) ? "old" : d.ok ? "ok" : "fail";
    const s = await schedule(), kind = brainKind(), on = ["builder", "both"].includes(kind);
    return { buildTargets: readConfig().projectBuildTargets ?? {}, managedPrimary: !!readConfig().primaryRepo, projects: projects(DATA), primary: readConfig().primaryRepo || p.values.repo, adapter: readConfig().projectDrafts === true, tools: t, watching: watching(), project: p, dry: d && { ...d, state: dryState }, schedule: s, brain: kind, brainOn: on, on: on && s.exists,
      platform: PLATFORM, data: DATA, models: MODELS };
  }

  let busy = null;
  async function handle(step, body) {
    async function projectAction(action){
      try{
        let repo=String(body.repo??"").trim();
        if(!validRepo(repo))throw Error("Enter a GitHub repository as owner/name.");
        const cfg=readConfig(),primary=cfg.primaryRepo||readJson(BCFG,{}).repo;
        if(action==="add"){
          const result=await tool("gh",["repo","view",repo,"--json","nameWithOwner"]);
          if(!result.ok)throw Error("Could not verify repository access.");
          const verified=JSON.parse(result.out).nameWithOwner;
          if(verified?.toLowerCase()!==repo.toLowerCase())throw Error("Use the exact current repository name.");
          repo=verified;
        }
        mkdirSync(DATA,{recursive:true});
        change(DATA,repo,action,primary,cfg.projectDrafts===true,cfg.projectBuildTargets??{});
        return {ok:true,output:"Repository list updated."};
      }catch(e){return {ok:false,output:e.message}}
    }
    const steps = { buildProject:()=>projectAction("build"),addProject:()=>projectAction("add"),removeProject:()=>projectAction("remove"),monitorProject:()=>projectAction("monitor"),draftProject:()=>projectAction("draft"),unwatch, watch: () => watch(body), check: () => status(true), save: () => save(body), clone: () => clone(body), dry, enable, disable };
    if (!Object.hasOwn(steps,step)) return { code: 400, body: { ok: false, output: "unknown setup step" } };
    if(readConfig().primaryRepo&&["enable","disable","watch","unwatch","save","clone","dry"].includes(step))return {code:409,body:{ok:false,output:"Primary repository managed by the existing controller."}};
    if (busy) return { code: 409, body: { ok: false, output: `Still busy with "${busy}". Wait for it to finish.` } };
    busy = step;
    try {
      const r = await steps[step]();
      return { code: 200, body: step === "check" ? { ok: true, status: r } : { ...r, status: await status(false) } };
    } finally { busy = null; }
  }
  return { status, handle, brainOn };
}
