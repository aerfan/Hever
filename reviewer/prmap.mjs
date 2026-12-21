import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const mapPrompt = (diff, cut) => [
  "You are given a code change as a diff. Write a short map of it for a reviewer who will read it next. Use only what the diff shows.",
  "Markdown, at most 40 lines: 1) What it changes, 2 to 4 plain sentences. 2) Files, one line each: what changed, in under 15 words. 3) Read first: up to 5 files or functions where the main logic is, and why. 4) Touches: routes, database changes, settings, UI.",
  "If something is unclear, write 'unclear'. Do not give a verdict and do not list bugs.",
  cut ? "The diff was cut: say which files you could not see." : "",
  "```diff", diff, "```",
].filter(Boolean).join("\n\n");

async function workOpencode([diffFile, outFile, model, command, maxChars]) {
  const raw = readFileSync(diffFile, "utf8"), max = Number(maxChars) || 60000;
  const promptFile = join(process.cwd(), "map-prompt.md");
  writeFileSync(promptFile, mapPrompt(raw.slice(0, max), raw.length > max));
  const wrapper = join(dirname(fileURLToPath(import.meta.url)), "opencode-run.mjs");
  const r = spawnSync(process.execPath, [wrapper, command, "run", "--agent", "plan", "--archived", "-m", model, "-f", promptFile, "Write the map that the attached file asks for. Answer with the map only."], { encoding: "utf8", timeout: 300_000, maxBuffer: 4_000_000, windowsHide: true });
  const text = String(r.stdout ?? "").trim();
  if (text.length > 40) { writeFileSync(`${outFile}.tmp`, `<!-- PR map by a cheap model: orientation only, check everything -->\n${text}\n`); renameSync(`${outFile}.tmp`, outFile); }
  else throw new Error(`no map came back${r.error ? `: ${r.error.message}` : ""}`);
}

export const viaCodex = (model) => /^gpt-/i.test(String(model ?? ""));

async function workCodex([diffFile, outFile, model, command, maxChars, fast]) {
  const raw = readFileSync(diffFile, "utf8"), max = Number(maxChars) || 60000;
  const answer = join(process.cwd(), "map-answer.md");
  const args = ["exec", ...(fast === "1" ? ["-c", 'service_tier="fast"'] : []), "-m", model, "-c", "model_reasoning_effort=low", "-s", "read-only", "-C", process.cwd(), "--skip-git-repo-check", "-o", answer, "-"];
  const r = spawnSync(command, args, { input: mapPrompt(raw.slice(0, max), raw.length > max) + "\n\nAnswer with the map only. Do not run commands.", encoding: "utf8", timeout: 300_000, maxBuffer: 4_000_000, windowsHide: true });
  let text = "";
  try { text = readFileSync(answer, "utf8").trim(); } catch {}
  if (text.length > 40) { writeFileSync(`${outFile}.tmp`, `<!-- PR map by ${model}: orientation only, check everything -->\n${text}\n`); renameSync(`${outFile}.tmp`, outFile); }
  else throw new Error(`no map came back${r.error ? `: ${r.error.message}` : ""}`);
}

export function startMap({ runDir, inputDir, diffFile, prmap }) {
  const work = join(runDir, "map-work");
  mkdirSync(work, { recursive: true });
  const env = { PATH: process.env.PATH ?? "" };
  for (const k of ["HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME", "XDG_STATE_HOME", "SystemRoot"]) if (process.env[k]) env[k] = process.env[k];
  const codex = viaCodex(prmap.model);
  const args = codex ? ["run-codex", diffFile, join(inputDir, "map.md"), prmap.model, prmap.codexCommand || "codex", String(prmap.maxDiffChars), prmap.fast ? "1" : "0"] : ["run-opencode", diffFile, join(inputDir, "map.md"), prmap.model, prmap.command || "opencode", String(prmap.maxDiffChars)];
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), ...args], { cwd: work, env, detached: true, stdio: "ignore", windowsHide: true });
  child.unref();
  return child.pid;
}

if (["run-opencode", "run-codex"].includes(process.argv[2]) && /prmap\.mjs$/.test(process.argv[1] ?? "")) {
  try { await (process.argv[2] === "run-codex" ? workCodex : workOpencode)(process.argv.slice(3)); } catch (e) { try { writeFileSync(join(dirname(process.argv[4]), "map-failed.txt"), String(e?.message ?? e).slice(0, 300)); } catch {} }
  process.exit(0);
}
