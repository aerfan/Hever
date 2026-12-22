import { execFileSync } from "node:child_process";

const git = (dir, args) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024, timeout: 15_000, stdio: ["ignore", "pipe", "ignore"] });
export const versionOf = (text) => {
  const lines = String(text ?? "").slice(0, 20_000).split("\n");
  const i = lines.findIndex((l) => /^\*\*Version:\*\*\s*\d+(?:\.\d+)+/.test(l));
  return i < 0 ? null : { version: /\d+(?:\.\d+)+/.exec(lines[i])[0], line: i + 1 };
};

export function versionClashes({ dir, number, head, open, base = "refs/hever/base", run = git, maxMs = 20_000 }) {
  const end = Date.now() + maxMs;
  const changed = (ref) => { try { return run(dir, ["diff", "--name-only", `${base}...${ref}`, "--", "*.md"]).split("\n").filter(Boolean); } catch { return []; } };
  const read = (ref, file) => { try { return versionOf(run(dir, ["show", `${ref}:${file}`])); } catch { return null; } };
  const mine = new Map();
  for (const file of changed(head)) {
    const now = read(head, file);
    if (now && now.version !== read(base, file)?.version) mine.set(file, now);
  }
  const out = [];
  if (!mine.size) return out;
  for (const n of [...new Set(open)].filter((x) => x < number).sort((a, b) => a - b)) {
    if (Date.now() > end) break;
    const ref = `refs/hever/pr/${n}`;
    for (const file of changed(ref)) {
      const m = mine.get(file);
      if (m && !out.some((x) => x.file === file) && read(ref, file)?.version === m.version) out.push({ file, line: m.line, version: m.version, pr: n });
    }
  }
  return out;
}

export function clashTask(clashes) {
  if (!clashes.length) return null;
  const short = (f) => f.split("/").pop().replace(/^implementation-|-(?:module|crosscutting)\.md$|\.md$/g, ""), prs = [...new Set(clashes.map((c) => c.pr))];
  const many = clashes.length > 1, list = clashes.slice(0, 6).map((c) => `${short(c.file)} ${c.version}`).join(", ") + (clashes.length > 6 ? ` and ${clashes.length - 6} more` : "");
  return {
    kind: "S", num: 0, head: clashes.map((c) => `${c.file}:${c.line}`).join(", "),
    lines: [
      `Problem: PR ${prs.map((n) => `#${n}`).join(" and ")} already ${prs.length > 1 ? "take" : "takes"} the same version number${many ? "s" : ""}: ${list}. If both merge, one number names two different versions.`,
      `Do: move ${many ? "each file" : "the file"} to the next free version, in its Version line, its version notes and INDEX.md. If this PR merges first, the older PR moves instead.`,
      `Why: ${clashes.slice(0, 6).map((c) => `${c.file} reads ${c.version} in #${c.pr} too`).join("; ")}.`,
      "Done when: no open PR shares a version number with this one.",
    ],
  };
}
