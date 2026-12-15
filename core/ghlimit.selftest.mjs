// node core/ghlimit.selftest.mjs: checks of the GitHub-limit pause. Calls no GitHub. Exits 1 on any failure.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { activeLimit, clearLimit, HIDDEN_WAIT_MS, isLimitError, limitCard, noteLimit, pickReset } from "./ghlimit.mjs";

const checks = [];
const check = (name, ok, got) => checks.push({ name, ok: Boolean(ok), got });
const dir = mkdtempSync(join(tmpdir(), "ghlimit-"));
const f = join(dir, "gh-limit.json");
const now = Date.parse("2026-01-01T10:00:00Z");

check("1 a rate-limit error is seen, a timeout is not", isLimitError(new Error("GraphQL: API rate limit already exceeded for user ID 1.")) && isLimitError({ message: "x", stderr: "You have exceeded a secondary rate limit" }) && !isLimitError(new Error("ETIMEDOUT")));
const r = pickReset({ core: { remaining: 10, reset: 1 }, graphql: { remaining: 0, reset: now / 1000 + 600 } }, now);
check("2 an empty bucket waits for its reset plus 30 s", r.bucket === "graphql" && Date.parse(r.until) === now + 630_000, r);
const h = pickReset({ core: { remaining: 10, reset: 1 } }, now);
check("3 no empty bucket means the hidden search limit: wait 15 minutes", h.bucket.startsWith("search") && Date.parse(h.until) === now + HIDDEN_WAIT_MS, h);
const future = Date.now() / 1000 + 600;
const s = noteLimit(new Error("Command failed: gh pr list\nGraphQL: API rate limit already exceeded"), "reviewer", f, { graphql: { remaining: 0, reset: future } });
check("4 a noted limit is active and keeps the GitHub line", activeLimit(f) && s.error.startsWith("GraphQL") && s.who === "reviewer", s);
check("5 the card shows while paused", limitCard(f)?.text.includes("graphql"), limitCard(f));
const again = noteLimit(new Error("rate limit"), "reviewer", f, { graphql: { remaining: 0, reset: future } });
check("6 a second note keeps the first 'since'", again.since === s.since);
check("7 clear ends it once", clearLimit(f) && !activeLimit(f) && clearLimit(f) === null && limitCard(f) === null);
check("8 a pause past its time is not active", (noteLimit(new Error("rate limit"), "reviewer", f, { graphql: { remaining: 0, reset: 1 } }), !activeLimit(f)));
rmSync(dir, { recursive: true, force: true });

for (const c of checks) console.log(`${c.ok ? "ok  " : "FAIL"} ${c.name}${c.ok ? "" : ` got ${JSON.stringify(c.got)}`}`);
const bad = checks.filter((c) => !c.ok).length;
console.log(`${checks.length - bad}/${checks.length} passed`);
process.exit(bad ? 1 : 0);
