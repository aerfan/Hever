// Test double for the `gh` command, used only by the selftests (see core/testkit.mjs). The selftests copy the node
// binary to a folder as "gh" and start it with NODE_OPTIONS=--require=<this file>, so a program that runs `gh ...`
// reaches this code instead of GitHub. It only acts when the running binary is called gh, so it never touches a real run.
// Behaviour comes from FAKE_GH (a JSON file path): { "calls": "<log file>", "limit": ["pr view"], "reply": { "<args prefix>": <json> } }.
// A call whose args start with a "limit" entry fails the way GitHub does when a rate limit is used up.
const path = require("node:path");
const fs = require("node:fs");
const viaScript = process.env.FAKE_GH_RUN === "1" && path.resolve(process.argv[1] ?? "") === __filename;
if (viaScript || /^gh(\.exe)?$/i.test(path.basename(process.execPath))) {
  const args = viaScript ? process.argv.slice(2) : [path.basename(process.argv[1]), ...process.argv.slice(2)];
  const spec = JSON.parse(fs.readFileSync(process.env.FAKE_GH, "utf8"));
  const line = args.join(" ");
  fs.appendFileSync(spec.calls, line + "\n");
  const starts = (p) => line.startsWith(p);
  if ((spec.limit ?? []).some(starts) && !starts("api rate_limit")) { process.stderr.write("GraphQL: API rate limit already exceeded for user ID 1.\n"); process.exit(1); }
  const key = Object.keys(spec.reply ?? {}).find(starts);
  if (key === undefined) { process.stderr.write(`fake gh: no reply for: ${line.slice(0, 200)}\n`); process.exit(1); }
  const r = spec.reply[key];
  process.stdout.write(typeof r === "string" ? r : JSON.stringify(r));
  process.exit(0);
}
