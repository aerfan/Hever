import test from "node:test";
import assert from "node:assert/strict";
import { observeBase } from "./base-health.mjs";

const old = { part: "base", n: 3, sig: "failed build-backend" };
const other = { part: "reviews", n: 2, sig: "check failed" };
const missing = "failed to connect to the docker API at npipe:////./pipe/dockerDesktopLinuxEngine: The system cannot find the file specified";
const failed = { status: "failing", state: "on", line: "base: failed 1x (FAILED build-backend); next try 00:56:12 BD" };

test("engine recovered, base is still waiting on its scheduled retry, not ready", () => {
  const x = observeBase({ base: failed, docker: "up", failureLog: missing, repeats: [old, other] });
  assert.equal(x.status, "recovering");
  assert.equal(x.notice.owner, "auto");
  assert.equal(x.notice.retry, "00:56:12 BD");
  assert.deepEqual(x.activeRepeats, [other]);
});

test("down engine already has its own card", () => {
  const x = observeBase({ base: failed, docker: "DOWN", failureLog: missing, repeats: [old, other] });
  assert.equal(x.notice, null);
  assert.deepEqual(x.activeRepeats, [other]);
});

test("a real build error still needs a person; log path alone is not evidence", () => {
  for (const failureLog of ["test exited 1", "", "created dockerDesktopLinuxEngine"]) {
    const x = observeBase({ base: failed, docker: "up", failureLog, repeats: [old] });
    assert.equal(x.status, "failing");
    assert.equal(x.notice.owner, "you");
    assert.equal(x.notice.times, 3);
    assert.deepEqual(x.activeRepeats, []);
  }
});

test("an old socket failure cannot explain a failure in another step", () => {
  const x = observeBase({ base: { ...failed, line: "base: failed (FAILED migrate)" }, docker: "up", failureLog: missing, repeats: [old] });
  assert.equal(x.notice.owner, "you");
});

test("paused base does not imply that retry will run; ready and building do not resurface old failures", () => {
  const x = observeBase({ base: { ...failed, state: "paused" }, docker: "up", failureLog: missing, repeats: [old] });
  assert.equal(x.notice.owner, "you");
  assert.equal(x.notice.retry, null);
  for (const status of ["ready", "building"]) {
    const y = observeBase({ base: { status }, docker: "up", repeats: [old, other] });
    assert.equal(y.status, status);
    assert.equal(y.notice, null);
    assert.deepEqual(y.activeRepeats, [other]);
  }
});
