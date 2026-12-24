import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { tailText } from "../core/util.mjs";

export function isReviewRun(name, n) {
  if (!/^\d{1,6}$/.test(String(n))) return false;
  return new RegExp(`^[\\w.-]+-${n}-[0-9a-f]{7}(?:-\\d{1,4})?$`).test(String(name));
}

export function newestReviewRun(runs, n) {
  const mine = runs.filter((r) => isReviewRun(r.name, n) && Number.isFinite(r.t));
  if (!mine.length) return null;
  return mine.reduce((a, b) => (b.t > a.t || (b.t === a.t && b.name > a.name) ? b : a)).name;
}

export function reviewLog(runsDir, n) {
  let names = [];
  try { names = readdirSync(runsDir, { withFileTypes: true }).filter((d) => d.isDirectory() && isReviewRun(d.name, n)).map((d) => d.name); } catch {}
  const runs = [];
  for (const name of names) { try { const st = lstatSync(join(runsDir, name, "run.log")); if (st.isFile()) runs.push({ name, t: st.mtimeMs }); } catch {} }
  const name = newestReviewRun(runs, n);
  if (!name) return null;
  return { name: `${name}/run.log`, lines: tailText(join(runsDir, name, "run.log"), 3_000_000).split(/\r?\n/).filter(Boolean).slice(-400) };
}
