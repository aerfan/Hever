// Triage: which lane a PR goes in, from its file list and size. Pure: no GitHub, no files, no model.
//
//   critical  touches a risky path, or is big. Gets the strongest model and the Codex second look.
//   screens   touches UI files. Gets the strong model, because it has to judge what a person sees.
//   words     only docs and text. Gets the cheap model.
//   light     everything else that is small. Gets the cheap model.
//
// A "huge" PR (over hugeLines changed lines) is not read in full: only its riskiest files are reviewed.

const esc = (c) => c.replace(/[.+^${}()|[\]\\]/g, "\\$&");

// Glob to RegExp. "**/" is any number of folders (including none), "**" is anything, "*" stays inside one folder, "?" is one character.
export function globToRegExp(glob) {
  let out = "";
  const g = String(glob);
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === "*") {
      if (g[i + 1] === "*") {
        if (g[i + 2] === "/") { out += "(?:.*/)?"; i += 2; } else { out += ".*"; i += 1; }
      } else out += "[^/]*";
    } else if (c === "?") out += "[^/]";
    else out += esc(c);
  }
  return new RegExp(`^${out}$`);
}

export const matcher = (globs) => {
  const res = (globs ?? []).map(globToRegExp);
  return (path) => res.some((r) => r.test(String(path).split("\\").join("/")));
};

const lines = (f) => (f.additions ?? 0) + (f.deletions ?? 0);

// files: [{ path, additions, deletions }]. t: the triage settings. opts.lines replaces the counted size (a re-review counts only the new change).
export function triage(files, t, opts = {}) {
  const ignored = matcher(t.ignorePaths), isCritical = matcher(t.criticalPaths), isScreen = matcher(t.screensPaths), isWords = matcher(t.wordsPaths);
  const counted = files.filter((f) => !ignored(f.path));
  const total = opts.lines ?? counted.reduce((n, f) => n + lines(f), 0);
  const reasons = [];
  let lane;
  const crit = counted.find((f) => isCritical(f.path));
  const isRiskyDoc = matcher(t.riskyDocsOn === false ? [] : t.riskyDocs), isDesign = matcher(t.designPaths);
  const round = (opts.changed ?? counted).filter((f) => !ignored(f.path));
  const doc = round.find((f) => isRiskyDoc(f.path)), design = round.find((f) => isDesign(f.path));
  if (crit) { lane = "critical"; reasons.push(`touches ${crit.path}`); }
  else if (total >= t.criticalMinLines) { lane = "critical"; reasons.push(`${total} changed lines, over ${t.criticalMinLines}`); }
  else if (counted.some((f) => isScreen(f.path))) { lane = "screens"; reasons.push("changes UI files"); }
  else if (counted.every((f) => isWords(f.path))) { lane = "words"; reasons.push(counted.length ? "only docs and text" : "nothing but ignored files"); }
  else { lane = "light"; reasons.push(`${total} changed lines, no risky or UI files`); }
  let base = null;
  if (lane !== "critical" && (doc || (design && lane !== "screens"))) {
    base = { lane, reasons: [...reasons] };
    lane = doc ? "critical" : "screens";
    reasons.splice(0, reasons.length, doc ? `risky document: ${doc.path}` : `design file: ${design.path}`);
  }
  const huge = total >= t.hugeLines;
  if (huge) reasons.push(`huge (${total} lines): only the riskiest files are reviewed`);
  return { lane, lines: total, huge, riskyFiles: huge ? riskyFiles(counted, t) : null, reasons, ...(base ? { base } : {}) };
}

// The files a huge PR is reviewed on: risky paths first, then UI files, then the biggest changes, up to t.hugeFiles.
export function riskyFiles(files, t) {
  const isCritical = matcher([...(t.criticalPaths ?? []), ...(t.riskyDocsOn === false ? [] : t.riskyDocs ?? [])]), isScreen = matcher([...(t.screensPaths ?? []), ...(t.designPaths ?? [])]), isWords = matcher(t.wordsPaths);
  const rank = (f) => (isCritical(f.path) ? 0 : isScreen(f.path) ? 1 : isWords(f.path) ? 3 : 2);
  return [...files].sort((a, b) => rank(a) - rank(b) || lines(b) - lines(a) || a.path.localeCompare(b.path)).slice(0, t.hugeFiles).map((f) => f.path);
}

// Keeps only the given files from a unified diff ("diff --git a/x b/x" sections).
export function filterDiff(diff, keep) {
  const set = new Set(keep);
  const parts = String(diff).split(/^(?=diff --git )/m);
  return parts.filter((p) => { const m = /^diff --git a\/(.+?) b\/(.+)$/m.exec(p); return m ? set.has(m[2]) || set.has(m[1]) : false; }).join("");
}

// Changed-line counts per file from a unified diff, for a re-review that only has the new diff.
export function filesFromDiff(diff) {
  const out = [];
  for (const p of String(diff).split(/^(?=diff --git )/m)) {
    const m = /^diff --git a\/(.+?) b\/(.+)$/m.exec(p);
    if (!m) continue;
    let additions = 0, deletions = 0;
    for (const l of p.split("\n")) { if (l.startsWith("+") && !l.startsWith("+++")) additions++; else if (l.startsWith("-") && !l.startsWith("---")) deletions++; }
    out.push({ path: m[2], additions, deletions });
  }
  return out;
}
