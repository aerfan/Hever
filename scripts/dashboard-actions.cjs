// Run with Playwright and Chromium installed: node scripts/dashboard-actions.cjs
// No live server. All network requests terminate in this harness.
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { chromium } = require(process.env.PITWALL_PLAYWRIGHT || "playwright");

async function check(browser, width) {
  const demo = await import("../server/demo.mjs");
  const state = { ...demo.state(), ui: demo.UI, demo: true, stale: false };
  const page = await browser.newPage({ viewport: { width, height: 900 }, serviceWorkers: "block" });
  page.setDefaultTimeout(4000);
  const errors = [], posts = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.addInitScript(() => { window.EventSource = class {}; });
  let reply = () => ({ json: { ok: true } });
  await page.route("**/*", async route => {
    const req = route.request(), path = new URL(req.url()).pathname;
    if (req.method() === "POST") {
      const data = req.postDataJSON();
      posts.push(data);
      return route.fulfill(await reply(data));
    }
    if (path === "/") return route.fulfill({ contentType: "text/html", body: readFileSync("server/index.html") });
    if (path === "/api/state") return route.fulfill({ json: state });
    return route.fulfill({ status: 404 });
  });
  await page.goto("http://127.0.0.1:47810/#reviews");
  await page.waitForFunction(() => !!S);
  const dialog = page.locator("#cfm");
  const choose = async yes => {
    await dialog.waitFor();
    assert.equal(await page.evaluate(() => document.activeElement.id), "cfmNo");
    await page.click(yes ? "#cfmYes" : "#cfmNo");
    await dialog.waitFor({ state: "hidden" });
    await page.waitForFunction(() => !confirming);
  };
  // Use real document handlers for controls conditional on platform or controller.
  const dispatch = (key, value) => page.evaluate(([key, value]) => {
    const b = document.createElement("button");
    b.dataset[key] = value;
    document.body.append(b); b.click(); b.remove();
  }, [key, value]);
  const idle = () => page.waitForFunction(() => !sending.size && !issueRequests.size && !suBusy && !closingIssues && !confirming);
  const review = page.locator("#revPr");
  await review.fill("0");
  await page.click('[data-act="review"]');
  assert.equal(posts.length, 0);
  await review.fill("123");
  reply = () => ({ status: 403, json: { error: "Not allowed" } });
  await page.click('[data-act="review"]');
  await idle();
  assert.equal(await review.inputValue(), "123");
  assert.match(await page.innerText("#toast"), /Not allowed/);
  let release;
  reply = () => new Promise(resolve => { release = () => resolve({ json: { ok: true } }); });
  const request = page.waitForRequest(r => r.method() === "POST");
  await page.evaluate(() => {
    const b = document.querySelector('[data-act="review"]');
    b.click(); b.click(); document.getElementById("revPr").value = "456";
  });
  await request;
  await page.waitForFunction(() => sending.size === 1);
  release(); await idle();
  assert.equal(posts.length, 2);
  assert.equal(await review.inputValue(), "456");
  reply = () => ({ json: { ok: true } });
  await page.click('[data-act="review"]'); await idle();
  assert.equal(await review.inputValue(), "");
  assert.deepEqual(posts.at(-1), { verb: "review", args: ["456"] });

  const waiting = state.watcher.prs.find(p => p.status === "waiting").n;
  const stop = "review-stop:" + waiting;
  await dispatch("do", stop);
  await page.evaluate(n => { S.watcher.prs.find(p => p.n === n).status = "active"; }, waiting);
  await choose(true); await idle();
  assert.equal(posts.length, 3);
  assert.match(await page.innerText("#toast"), /review changed/);
  for (const action of [stop, "restart:now", "proc-stop:4321", "stop:builder", "stop:all"]) {
    const count = posts.length;
    await dispatch("do", action); await choose(false);
    await dispatch("do", action); await page.keyboard.press("Escape"); await idle();
    assert.equal(posts.length, count);
    await dispatch("do", action); await choose(true); await idle();
    const [verb, arg] = action.split(":");
    assert.deepEqual(posts.slice(count), [{ verb, args: [arg] }]);
  }
  for (const step of ["enable", "disable", "clone"]) {
    const count = posts.length;
    await dispatch("su", step); await choose(false); assert.equal(posts.length, count);
    reply = () => ({ status: 500, json: { ok: true } });
    await dispatch("su", step); await choose(true); await idle();
    assert.deepEqual(posts.slice(count), [{ step }]);
    assert.equal(await page.evaluate(() => suMsg.ok), false);
  }
  await page.evaluate(() => {
    S.builderDetail.skipped = [21,22,23].map(issue => ({ issue, title: "Example", group: "close", actions: ["close"] }));
  });
  const count = posts.length;
  await dispatch("sk", "closeall");
  await page.fill("#cfmBody", "  ");
  await page.click("#cfmYes");
  assert.equal(await page.innerText("#cfmErr"), "Write a short comment first.");
  assert.equal(posts.length, count);
  await page.fill("#cfmBody", "Done");
  reply = data => ({ json: { ok: data.args[0] !== "22", output: "Refused" } });
  await page.click("#cfmYes"); await idle();
  assert.deepEqual(posts.slice(count), ["21", "22"].map(id => ({ verb: "close", args: [id, "Done"] })));
  assert.match(await page.innerText("#toast"), /Closed 1 of 3.*Refused/);
  await page.evaluate(() => {
    S.issueSync = { items: [{ repo: "docs", issue: 24, comment: "Ready" }] };
  });
  await dispatch("sync", "apply:docs:24");
  await page.evaluate(() => { S.issueSync.items[0].comment = "Changed"; });
  await choose(true); await idle();
  assert.equal(posts.length, count + 2);
  await page.evaluate(() => { offline = true; });
  await dispatch("do", stop);
  assert.equal(await dialog.isVisible(), false);
  assert.equal(posts.length, count + 2);
  const cases = await page.evaluate(() => {
    offline = false; lastOk = Date.now();
    S.reviewCatalog = { rows: [] };
    const pr = {repo:"demo/docs", n:7, head:"a".repeat(40), target:"demo/docs#7", status:"active", why:"Reviewing"};
    const progress = {elapsedSec:120, typicalMin:8, samples:10, quietSec:12, lastStep:"Tests <private>"};
    const row = progress => reviewRow({...pr,progress});
    const scoped = reviewRow({...pr,author:"test-user",progress:{...progress,logFile:"run-now-docs-7.log"}});
    if (!scoped.includes("by test-user") || !scoped.includes('data-log="review:run-now-docs-7.log"')) throw Error("Missing review author or exact log");
    if (!row(progress).includes("data-review-activity=")) throw Error("Missing review activity");
    const box = document.createElement("div");
    put(box, row(progress));
    box.querySelector("details").open = true;
    put(box, row({...progress, elapsedSec:190}));
    if (!box.querySelector("details").open) throw Error("Lost expanded details");
    put(box, reviewRow({...pr,target:"new-commit",progress}));
    if (box.querySelector("details").open) throw Error("Expanded the wrong review");
    const active = row(progress), unknown = row({elapsedSec:10}), quiet = row({...progress,quietSec:315,elapsedSec:610});
    offline = true;
    const stale = row(progress);
    offline = false;
    const item = {...pr,priority:10,progress,title:"Example"};
    S.watcher.prs = [item];
    S.upNext = {review:[item]};
    reviews({});
    if (!document.querySelector("#revRunning .reviewTiming") || document.querySelector("#revUp .reviewTiming, #revList .reviewTiming")) throw Error("Running review duplicated or missing");
    S.extra.builds = [4,6,10,12,18].map(minutes => ({minutes,outcome:"pr",kind:"build"}));
    const build = jobMeter({kind:"build",elapsed:7});
    const steps = row({...progress,completed:7,total:10});
    const late = jobMeter({kind:"build",elapsed:15});
    return {active,unknown,quiet,build,steps,late,offline:stale,queued:reviewRow({...pr,status:"waiting",progress})};
  });
  assert.match(cases.active,/Running for 2 min · About 6 min left/);
  assert.match(cases.active,/Tests &lt;private&gt;/);
  assert.match(cases.active,/median of 10/);
  assert.match(cases.active,/25% of usual time/);
  assert.match(cases.steps,/70% of steps done/);
  assert.match(cases.steps,/aria-valuenow="70"/);
  assert.match(cases.build,/70% of usual time/);
  assert.match(cases.late,/150% of usual time/);
  assert.doesNotMatch(cases.late,/steps done/);
  assert.doesNotMatch(cases.unknown + cases.quiet + cases.offline + cases.queued,/workMeter/);
  assert.match(cases.unknown,/No estimate yet/);
  assert.match(cases.quiet,/Taking longer than usual/);
  assert.doesNotMatch(cases.quiet + cases.offline + cases.queued,/role="progressbar"/);
  assert.match(cases.offline,/Updates paused/);
  assert.deepEqual(errors, []);
  await page.close();
  console.log("Dashboard action checks passed at", width);
}

(async () => {
  const browser = await chromium.launch();
  try { for (const width of [390, 1440]) await check(browser, width); }
  finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
