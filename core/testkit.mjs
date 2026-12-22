// Helpers for the selftests: a temp folder, and a fake `gh` (core/fakegh.cjs) that records its calls. Used by tests only.
import { chmodSync, copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
export const tempDir = (name) => mkdtempSync(join(tmpdir(), `${name}-`));
export const rmDir = (d) => rmSync(d, { recursive: true, force: true });

// A folder holding a "gh" (a copy of node that loads fakegh.cjs). env() gives the environment that makes a child
// process find it first; setReply() says what it answers; calls() lists what it was asked.
export function fakeGh(root) {
  const bin = join(root, "bin");
  spawnSync(process.execPath, ["-e", `require("fs").mkdirSync(${JSON.stringify(bin)},{recursive:true})`]);
  if (process.platform === "win32") copyFileSync(process.execPath, join(bin, "gh.exe"));
  else { writeFileSync(join(bin, "gh"), `#!/bin/sh\nFAKE_GH_RUN=1 exec ${JSON.stringify(process.execPath)} ${JSON.stringify(join(HERE, "fakegh.cjs"))} "$@"\n`); chmodSync(join(bin, "gh"), 0o755); }
  const specFile = join(root, "fakegh.json"), callsFile = join(root, "gh-calls.txt");
  writeFileSync(callsFile, "");
  const setReply = (spec) => writeFileSync(specFile, JSON.stringify({ calls: callsFile, ...spec, reply: { "api user": "hever-selftest", ...spec.reply } }));
  setReply({});
  return {
    setReply,
    calls: () => readFileSync(callsFile, "utf8").split(/\r?\n/).filter(Boolean),
    clearCalls: () => writeFileSync(callsFile, ""),
    env: (extra = {}) => ({ ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}`, NODE_OPTIONS: `--require=${join(HERE, "fakegh.cjs")}`, FAKE_GH: specFile, ...extra }),
  };
}

// Runs a script with node and returns { code, out, err }.
export function run(script, args, env, timeout = 60_000) {
  const r = spawnSync(process.execPath, [script, ...args], { encoding: "utf8", env, timeout, windowsHide: true });
  return { code: r.status, out: r.stdout ?? "", err: r.stderr ?? "" };
}
export { existsSync };
