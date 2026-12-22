import { spawnSync } from "node:child_process";

const SHA = /^[0-9a-f]{40}$/;
const run = (dir, args, ok = [0]) => {
  const r = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8", maxBuffer: 512 * 1024 * 1024, timeout: 60_000, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  if (r.error || !ok.includes(r.status)) throw new Error(`git ${args[0]} failed: ${String(r.error?.message ?? r.stderr).trim().split("\n")[0]}`);
  return r.stdout;
};

export function ownDiff({ dir, since, head, base = "refs/hever/base" }) {
  if (!dir || !SHA.test(String(since)) || !SHA.test(String(head))) return null;
  try {
    const shared = run(dir, ["merge-base", head, base]).trim();
    const from = run(dir, ["merge-tree", "--write-tree", "--no-messages", "-X", "theirs", since, shared], [0, 1]).split("\n")[0].trim();
    if (!SHA.test(from)) return null;
    const names = (a) => new Set(run(dir, ["diff", "--name-only", "-z", "--no-renames", a, head]).split("\0").filter(Boolean));
    const own = names(from), leftOut = [...names(since)].filter((f) => !own.has(f)).length;
    const merged = shared !== run(dir, ["merge-base", since, base]).trim();
    const diff = run(dir, ["-c", "core.quotePath=false", "diff", "--no-color", "--no-ext-diff", "--no-textconv", "--src-prefix=a/", "--dst-prefix=b/", from, head]);
    return { diff, merged, leftOut };
  } catch { return null; }
}
