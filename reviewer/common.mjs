// Shared helpers for the starter reviewer: config, data folder, state, small gh and file helpers.
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { gh, ghJson, killTree, pidUp, readJson, slash, tailText, writeJsonAtomic } from "../core/util.mjs";
import { dataDir } from "../core/paths.mjs";

export { gh, ghJson, killTree, pidUp, readJson, slash, tailText, writeJsonAtomic };
export const HERE = dirname(fileURLToPath(import.meta.url));
export const now = () => new Date().toISOString();
const flag = (name) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : undefined; };
export const hasFlag = (name) => process.argv.includes(`--${name}`);

const home = (p, base) => {
  if (typeof p !== "string" || !p) return "";
  const s = slash(p);
  return slash(/^~(\/|$)/.test(s) ? join(homedir(), s.slice(1)) : isAbsolute(p) ? p : resolve(base, p));
};

export const DEFAULTS = {
  repos: [], // "owner/name" each
  trustedAuthors: [], // only PRs opened by these logins are reviewed. Empty means nothing is reviewed.
  skipLabels: ["no-review"],
  checkouts: {}, // { "owner/name": "~/path/to/a/throwaway/clone" }. Without one the reviewer sees only the diff.
  approve: false,
  approveOptional: true,
  testsOptional: true,
  requestChanges: false,
  requestChangesOn: "blockers",
  withdrawOnPush: true,
  manualOnly: false,
  ownPrs: false,
  keepAwake: true,
  together: true,
  clashes: true,
  logs: { packDays: 7 },
  post: false, // false = dry run: the review is written to a file in the run folder and nothing is posted
  maxParallel: 2,
  effort: "",
  efforts: {},
  dataDir: "",
  claudeCommand: "claude",
  router: false, // true: core/route.mjs picks the model and the account from the usage meter
  models: { words: "sonnet", light: "sonnet", screens: "opus", critical: "opus" }, // used when router is false
  triage: {
    wordsPaths: ["**/*.md", "**/*.txt", "**/*.rst", "docs/**", "LICENSE"],
    screensPaths: ["**/*.tsx", "**/*.jsx", "**/*.vue", "**/*.svelte", "**/*.css", "**/*.scss", "**/*.html", "**/*.svg"],
    criticalPaths: ["**/auth/**", "**/migrations/**", "**/payments/**", "**/billing/**", "**/security/**", ".github/workflows/**", "**/Dockerfile", "**/*.sql"],
    designPaths: ["**/*.pen"],
    riskyDocsOn: true,
    riskyDocs: [],
    ignorePaths: ["**/package-lock.json", "**/pnpm-lock.yaml", "**/yarn.lock", "**/*.min.js", "**/dist/**", "**/*.snap"],
    criticalMinLines: 800, // a PR this big is critical even without a risky path
    hugeLines: 2000, // a PR this big is reviewed on its riskiest files only
    hugeFiles: 15,
  },
  caps: { minutes: { words: 10, light: 20, screens: 30, critical: 45 }, silenceMinutes: 15, quietDeadMinutes: 10, startsPer24h: 40, weekPct: 100 },
  codex: { enabled: false, fast: false, fastUntil: "2026-12-31", command: "codex", model: "", effort: "high", models: {}, efforts: {}, weekCap: 60, lanes: ["light", "screens"], words: false, alwaysLanes: ["critical"], minutes: 20 },
  bothLooks: true,
  fallback: { enabled: false, provider: "codex", models: {}, weekCap: 90, fivePct: 95, claudeFivePct: 95, strongCritical: true, secondModels: {}, secondFirst: {}, strongBackup: "", approve: false, second: true, noShell: ["agy", "nvidia"] },
  cooldown: { enabled: true, minutes: 10 },
  others: { enabled: true },
  code: { enabled: false, path: "~/.hever/monorepo", branch: "development" },
  prmap: { enabled: false, via: "opencode", command: "opencode", model: "nvidia/nvidia/nemotron-3-ultra-550b-a55b", maxDiffChars: 60000 },
};

const isObj = (x) => x != null && typeof x === "object" && !Array.isArray(x);
const merge = (a, b) => {
  if (!isObj(b)) return b ?? a;
  const o = { ...a };
  for (const k of Object.keys(b)) if (k !== "_comment") o[k] = isObj(a?.[k]) && isObj(b[k]) ? merge(a[k], b[k]) : b[k];
  return o;
};

// Config file: --config <file>, else $REVIEWER_CONFIG, else reviewer.config.json in the data folder ($HEVER_DATA, else ~/.hever).
// Settings changed on the panel are saved in <dataDir>/settings.json and win over the file.
export function loadConfig(file) {
  const named = file || flag("config") || process.env.REVIEWER_CONFIG;
  if (named && !process.env.HEVER_DATA) process.env.HEVER_DATA = dirname(resolve(named));
  const f = resolve(named || join(dataDir(), "reviewer.config.json")), ownData = slash(join(dataDir(), "reviewer"));
  const base = merge(DEFAULTS, readJson(f, {}));
  const c = merge(base, readJson(join(home(base.dataDir, dirname(f)) || ownData, "settings.json"), {}));
  const dir = dirname(f);
  c.configFile = f;
  c.dataDir = home(c.dataDir, dir) || ownData;
  c.runsDir = `${c.dataDir}/runs`;
  c.checkouts = Object.fromEntries(Object.entries(c.checkouts ?? {}).map(([k, v]) => [k, home(v, dir)]));
  c.trustedAuthors = (Array.isArray(c.trustedAuthors) ? c.trustedAuthors : []).map((x) => String(x).trim().toLowerCase()).filter(Boolean);
  c.repos = (Array.isArray(c.repos) ? c.repos : []).map(String).filter((r) => /^[\w.-]+\/[\w.-]+$/.test(r) && r !== "your-org/your-repo");
  c.approve = c.approve === true;
  c.ownPrs = c.ownPrs === true;
  c.approveOptional = c.approveOptional !== false;
  c.testsOptional = c.testsOptional !== false;
  c.requestChanges = c.requestChanges === true;
  c.requestChangesOn = c.requestChangesOn === "concerns" ? "concerns" : "blockers";
  c.withdrawOnPush = c.withdrawOnPush !== false;
  c.manualOnly = c.manualOnly === true;
  c.codex = { ...c.codex, words: c.codex?.words === true };
  c.fallback = { ...c.fallback, enabled: c.fallback?.enabled === true, approve: c.fallback?.approve === true };
  c.code = { enabled: c.code?.enabled === true, path: home(base.code?.path, dir), branch: typeof base.code?.branch === "string" ? base.code.branch.trim() : "" };
  c.post = c.post === true; // anything but a real true keeps the dry run
  return c;
}

export const paths = (c) => ({ state: join(c.dataDir, "state.json"), log: join(c.dataDir, "reviewer.log"), control: join(c.dataDir, "control.json"), lock: join(c.dataDir, "tick.lock"), settings: join(c.dataDir, "settings.json") });

export function appendLog(c, line, dry = false) {
  if (dry) return console.log(`log: ${line}`);
  const p = paths(c).log;
  try {
    mkdirSync(c.dataDir, { recursive: true });
    if (existsSync(p) && statSync(p).size > 2_000_000) {
      try { unlinkSync(`${p}.3`); } catch {}
      for (const i of [2, 1]) try { renameSync(`${p}.${i}`, `${p}.${i + 1}`); } catch {}
      renameSync(p, `${p}.1`);
    }
    appendFileSync(p, `${now()} ${line}\n`);
  } catch {}
}

export const prKey = (repo, n) => `${repo}#${n}`;
export const runName = (repo, n, head) => `${repo.replace("/", "-")}-${n}-${String(head).slice(0, 7)}`;
export const readText = (p, d = "") => { try { return readFileSync(p, "utf8"); } catch { return d; } };
export const resetOf = (state, id, until) => { const r = state.limitResets?.[id]; return r && r.retryAt === until ? r.resetsAt : null; };
