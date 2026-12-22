import { lstatSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";

const DAY_MS = 86_400_000, SMALL = 20_000;

function bigFiles(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const f = join(dir, e.name);
    if (e.isDirectory()) bigFiles(f, out);
    else if (e.isFile() && /\.(log|patch)$/.test(e.name)) out.push(f);
  }
  return out;
}

export function packFile(file) {
  const data = readFileSync(file), s = statSync(file), tmp = `${file}.gz.tmp`;
  writeFileSync(tmp, gzipSync(data));
  if (!gunzipSync(readFileSync(tmp)).equals(data)) { rmSync(tmp, { force: true }); throw new Error("the packed copy does not match"); }
  utimesSync(tmp, s.atime, s.mtime);
  renameSync(tmp, `${file}.gz`);
  rmSync(file);
  return s.size - lstatSync(`${file}.gz`).size;
}

export function packOld({ runsDir, days, keep = [], nowMs = Date.now(), maxFiles = 400 }) {
  const skip = new Set(keep.filter(Boolean).map((d) => resolve(d))), out = { files: 0, freed: 0, failed: 0, more: false };
  let dirs = [];
  try { dirs = readdirSync(runsDir, { withFileTypes: true }).filter((e) => e.isDirectory()); } catch { return out; }
  for (const e of dirs) {
    const dir = join(runsDir, e.name);
    if (skip.has(resolve(dir))) continue;
    let files = [];
    try { files = bigFiles(dir); } catch { continue; }
    for (const f of files) {
      if (out.files >= maxFiles) { out.more = true; return out; }
      try {
        const s = statSync(f);
        if (s.size < SMALL || nowMs - s.mtimeMs < days * DAY_MS) continue;
        out.freed += packFile(f); out.files++;
      } catch { out.failed++; }
    }
  }
  return out;
}
