import { existsSync } from "node:fs";
import { join } from "node:path";

export const CODE_FETCH_MS = 10 * 60_000;
export const CODE_WARN_MS = 3600_000;
export const codeBranchOk = (b) => typeof b === "string" && /^\w[\w./-]{0,199}$/.test(b) && !b.includes("..");
const oneLine = (s) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
const iso = (t) => new Date(t).toISOString();

export function codeCopy({ code, state, run, now = Date.now(), log = () => {}, plan = false }) {
  if (!code?.enabled) return null;
  const s = (state.code ??= {});
  const path = code.path, branch = code.branch;
  if (!path || !codeBranchOk(branch) || !existsSync(join(path, ".git"))) {
    if (!(now - Date.parse(s.warnedAt ?? 0) < CODE_WARN_MS)) {
      s.warnedAt = iso(now);
      log(codeBranchOk(branch) ? `code check: ${path || "no folder set"} is not a git copy of the code; reviews run without the code check` : `code check: ${oneLine(branch)} is not a branch name; reviews run without the code check`);
    }
    return null;
  }
  if (!plan && !(now - Date.parse(s.fetchedAt ?? 0) < CODE_FETCH_MS)) {
    s.fetchedAt = iso(now);
    try {
      run(["-C", path, "fetch", "--quiet", "--depth", "1", "origin", branch]);
      run(["-C", path, "checkout", "--quiet", "--force", "--detach", "FETCH_HEAD"]);
      s.ok = true;
    } catch (e) {
      s.ok = false;
      log(`code check: could not update ${path} from origin ${branch}: ${oneLine(e.message)}; reviews run without the code check until the next try`);
    }
  }
  if (s.ok === false) return null;
  let sha = "";
  try { sha = String(run(["-C", path, "rev-parse", "--short", "HEAD"]) ?? "").trim(); } catch {}
  if (!/^[0-9a-f]{4,40}$/.test(sha)) return null;
  s.sha = sha;
  return { path, branch, sha };
}

export function readsCode(provider) {
  if (!provider || provider.kind === "claude") return true;
  if (provider.kind !== "cli" || provider.legworkOnly) return false;
  const cmd = provider.command ?? [];
  const exe = cmd.find((a) => !/(^|[\\/])(node|quiet-run\.mjs|opencode-run\.mjs)(\.exe)?$/.test(a)) ?? "";
  if (String(exe).split(/[\\/]/).pop().replace(/\.exe$/, "") !== "codex" || !cmd.includes("exec")) return false;
  const s = cmd.findIndex((a) => a === "-s" || a === "--sandbox");
  return (s >= 0 && cmd[s + 1] === "read-only") || cmd.includes("--sandbox=read-only");
}

export function codePlan({ code, route = null, providers = [], second = null, backups = [], noShell = [], secondOnly = false }) {
  const rule = code ? CODE_RULE(code) : "";
  const can = (id) => Boolean(rule) && !noShell.includes(id) && readsCode(providers.find((x) => x.id === id) ?? { kind: "cli" });
  const claude = (route?.builder ?? "claude") === "claude";
  const primary = Boolean(rule) && !secondOnly && (claude || can(route?.provider));
  return { rule, primary, claudeDir: primary && claude ? code.path : "", second: second ? can(second) : false, backups: backups.map(can) };
}

export const CODE_RULE = ({ path, branch, sha }) => [
  `Application code: ${path}, branch ${branch} at ${sha}. It is a read-only copy of the code these files describe. Never change, create or delete anything in it.`,
  "Do your own full review of the diff first and write down your own findings before you open that folder.",
  "Then look up only the names the diff mentions (routes, tables, columns, fields, events, settings, error codes, job names) in that folder with your search tool (grep or ripgrep). Do not read beyond what you need, and do not quote long code.",
  "Put any mismatch under a last heading, **Code differs**, as information: the doc file and line, and the code file and line. The docs lead and the code follows, so a mismatch never goes under Fix before merge and never changes the verdict. This heading is allowed even where only two headings are asked for.",
  "If a name is not in the code, say so plainly: it may simply not be built yet. If nothing differs, leave the heading out.",
].join("\n");
