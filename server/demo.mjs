// Demo mode: a made-up but realistic state for screenshots, videos and trying the panel without a brain.
// Everything here is fake (repo, people, numbers). Times are relative to when the server started, so the
// page always looks "live". Actions change only this in-memory state; nothing is written to disk.

import { syncInit, syncView, syncAct } from "./demo-sync.mjs";
import { ciRows } from "../core/citrigger.mjs";
import { decisionBrief, route, routingState } from "../core/route.mjs";
import { validateRoleSetting } from "../core/provider-settings.mjs";

export const UI = {
  title: "Pitwall",
  tzOffsetHours: 0, tzLabel: "UTC", tzName: "UTC",
  links: { pr: "https://github.com/octo-org/{repo}/pull/{n}", issue: "https://github.com/octo-org/{repo}/issues/{n}", defaultRepo: "storefront" },
  tokenHint: "claude setup-token   # sign in as {email}, then save the token for the {key} account",
};

const T0 = Date.now();
const MIN = 60_000, H = 60 * MIN, D = 24 * H;
const iso = (ms) => new Date(ms).toISOString();
const hhmm = (ms) => new Date(ms).toISOString().slice(11, 16);
// Small seeded random numbers, so the history is the same on every refresh.
let seed = 20261128;
const rnd = () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const pick = (a) => a[Math.floor(rnd() * a.length)];

const TITLES = [
  "Checkout: keep the cart when the session expires", "Orders table: add CSV export", "Search: debounce the filter box",
  "Fix the flaky payment webhook test", "Invoices: show the tax line per country", "Product page: lazy-load the gallery",
  "Auth: refresh tokens before they expire", "Dashboard: weekly revenue chart", "Emails: plain-text fallback for receipts",
  "Settings: let admins rename a store", "Images: serve AVIF where supported", "API: rate limit the public search route",
];
const ISSUES = { 409: "Orders table: add CSV export", 418: "Emails: plain-text fallback for receipts", 421: "Images: serve AVIF where supported", 433: "Search: debounce the filter box" };

// Next in line: the assigned issues the builder won't build now, already grouped by what you do (the brain's shape,
// docs/state-schema.md builderDetail.skipped). Made-up storefront issues covering every group and button.
const DOCS = "https://github.com/octo-org/specs/issues/", PRS = "https://github.com/octo-org/storefront/pull/";
const sk = (issue, title, group, line, reason, extra = {}) => ({ issue, title, reason, code: extra.code ?? null, group, who: extra.who ?? null, line, link: extra.link ?? null,
  actions: extra.actions ?? ["build", "tell", "close", "hide"], tell: extra.tell ?? null,
  closeText: { close: "Nothing is left to do here, so I'm closing this.", notcode: "No code change is left here, so I'm closing this." }[group] ?? "Closing this, it's no longer needed." });
const SKIPPED = [
  sk(377, "Checkout: remove the old coupon field", "close", "Already done on main; nothing left to build.", "skipped: Nothing left to build on 377: the old coupon field was removed in PR 1102 (merged 2 Dec) and no test or page still uses it.", { code: "skipped" }),
  sk(384, "Footer: update the copyright year", "close", "Another PR already changed it; nothing left.", "skipped: PR 1150 (merged) changed the footer year; the issue's one box is done.", { code: "skipped" }),
  sk(395, "Payments: refund webhook retries", "waiting", "Blocked: waits on Maya to answer Spec 88.", "labelled Blocked", { code: "blocked", who: "Maya", link: { label: "Spec 88", url: DOCS + 88 }, actions: ["close", "hide"] }),
  sk(398, "Accounts: delete-my-data button", "waiting", "Blocked: waits on Maya to answer Spec 91.", "labelled Blocked", { code: "blocked", who: "Maya", link: { label: "Spec 91", url: DOCS + 91 }, actions: ["close", "hide"] }),
  sk(402, "Invoices: show the tax line per country", "waiting", "Built as PR 1188; waits for review and merge.", "built as PR 1188", { code: "built", who: "PRs already open", link: { label: "PR 1188", url: PRS + 1188 }, actions: ["hide"] }),
  sk(407, "Shipping: label printer settings", "waiting", "Blocked, but the issue doesn't say on what. Open it to check.", "labelled Blocked", { code: "blocked", who: "Not named on the issue", actions: ["close", "hide"] }),
  sk(409, ISSUES[409], "call", "Failed a few times. Tell it what to change, or build again.", "failed 3 times; waits for an issue update", { code: "failed", tell: "Use the existing csv helper in lib/export, don't add a library." }),
  sk(412, "Search: synonyms for watch brands", "call", "Held for your okay. Okay it and the builder picks it up.", "labelled Needs review: waits for you to okay it (take the label off)", { code: "needsReview", actions: ["okay", "close", "hide"] }),
  sk(415, "Release: rotate the payment provider keys", "notcode", "Only a key change on prod is left; no code to write.", "skipped: Not code work: the code reads the new key already; only the key itself has to be set on production.", { code: "skipped" }),
  sk(419, "[BOT] Weekly dependency audit", "notcode", "A bot's daily report sent to every developer, not a task.", "a bot's report (platform, every developer assigned)", { code: "bot", actions: ["hide"] }),
  sk(366, "Tracking list: page audit", "hidden", "A tracking list, not one buildable change.", "on the skip list (skip.json)", { code: "skiplist", actions: ["unhide", "close"] }),
];

// ---- history: 30 days of reviews, builder jobs and activity rows ---------------------------------
const verdicts = [], builds = [], history = [];
for (let d = 29; d >= 0; d--) {
  const day = T0 - d * D, quiet = new Date(day).getUTCDay() % 6 === 0; // calmer weekends
  const nRev = quiet ? 1 + Math.floor(rnd() * 2) : 3 + Math.floor(rnd() * 5);
  for (let i = 0; i < nRev; i++) {
    const t = day - Math.floor(rnd() * 20 * H), n = 1100 + Math.floor(rnd() * 100), r = rnd();
    const event = r < 0.55 ? "APPROVE" : r < 0.85 ? "REQUEST_CHANGES" : "COMMENT";
    const repo = rnd() < 0.85 ? "storefront" : "docs";
    if (t > T0) continue;
    verdicts.push({ repo, n, event, t: iso(t) });
    history.push({ t: iso(t - 24 * MIN), src: "reviews", text: `PR ${n}: review started (${pick(["light", "standard", "critical"])} lane, ${pick(["opus", "sonnet"])})` });
    history.push({ t: iso(t), src: "reviews", text: `PR ${n}: posted ${event === "APPROVE" ? "an approval" : event === "REQUEST_CHANGES" ? "changes asked" : "a comment"}` });
  }
  const nJob = quiet ? Math.floor(rnd() * 2) : 1 + Math.floor(rnd() * 3);
  for (let i = 0; i < nJob; i++) {
    const t = day - Math.floor(rnd() * 20 * H), r = rnd(), target = 380 + Math.floor(rnd() * 50);
    if (t > T0) continue;
    const kind = r < 0.6 ? "build" : r < 0.85 ? "fix" : "merge";
    const failed = rnd() < 0.18, minutes = kind === "merge" ? 3 + Math.floor(rnd() * 5) : 18 + Math.floor(rnd() * 30);
    const tgt = kind === "build" ? target : 1100 + Math.floor(rnd() * 100);
    builds.push({ t: iso(t), kind, target: tgt, outcome: failed ? "failed" : kind === "build" ? "opened" : kind === "fix" ? "pushed" : "merged", note: failed ? pick(["tests failed twice", "the model gave up after 3 tries", "merge conflict with main"]) : kind === "build" ? `draft PR ${1100 + Math.floor(rnd() * 100)}` : "", minutes });
    history.push({ t: iso(t), src: "builder", text: `${kind} ${tgt} ended: ${failed ? "failed" : "ok"} after ${minutes} min` });
  }
  if (rnd() < 0.5) history.push({ t: iso(day - Math.floor(rnd() * 20 * H)), src: "autopilot", text: pick(["meter: read limits, primary week 41%, review week 28%", "base: refreshed in 3 min", "docker: engine answered again after a restart", "watcher: back-off retry worked on the second try"]) });
}
// A recent, visible stretch so "today" never looks empty.
history.push(
  { t: iso(T0 - 50 * MIN), src: "builder", text: "build 409 ended: failed after 2 min (third failure, waiting for you)" },
  { t: iso(T0 - 31 * MIN), src: "autopilot", text: "base: refresh failed (network), retrying with a clean copy" },
  { t: iso(T0 - 23 * MIN), src: "builder", text: "build 418 started on the primary account (opus)" },
  { t: iso(T0 - 14 * MIN), src: "reviews", text: "PR 1203: review started (standard lane, opus)" },
  { t: iso(T0 - 6 * MIN), src: "reviews", text: "PR 1207: review started (critical lane, fable)" },
);
// The same line every 10 minutes: the Activity page folds these into one row ("×11 · from time to time").
for (let k = 0; k < 11; k++) history.push({ t: iso(T0 - 80 * MIN - k * 10 * MIN), src: "autopilot", text: "blockers not read: Command failed: gh api graphql (network timeout)" });
history.push({ t: iso(T0 - 5 * H), src: "builder", text: "fix 1188 ended: timed out (PR 1188): ran past its time limit after 50 min" });
builds.push({ t: iso(T0 - 5 * H), kind: "fix", target: 1188, outcome: "timed", note: "(PR 1188): ran past its time limit", minutes: 50 });
for (const m of [170, 110, 50]) builds.push({ t: iso(T0 - m * MIN), kind: "build", target: 409, outcome: "failed", note: "the account's login has expired", minutes: 2 });
builds.push({ t: iso(T0 - 2 * H - 40 * MIN), kind: "merge", target: 1192, outcome: "merged", note: "", minutes: 4 });
verdicts.sort((a, b) => Date.parse(b.t) - Date.parse(a.t));
builds.sort((a, b) => Date.parse(b.t) - Date.parse(a.t));

// Usage readings every 30 min for 7 days: a saw-tooth that resets once a week.
const weekStart = T0 - 4.3 * D;
const usageHistory = [];
for (let t = T0 - 7 * D; t <= T0; t += 30 * MIN) {
  const into = (t - (t < weekStart ? weekStart - 7 * D : weekStart)) / (7 * D);
  usageHistory.push({ at: iso(t), primary: { week: Math.min(0.97, into * 0.95 + rnd() * 0.004), five: rnd() * 0.5 }, review: { week: Math.min(0.97, into * 0.62 + rnd() * 0.004), five: rnd() * 0.4 }, codex: Math.min(0.97, into * 0.5 + rnd() * 0.004), orLeft: 5 - into * 2.4 });
}

// ---- live state ----------------------------------------------------------------------------------
const W = { rules: { "builder.fixRounds24h": 5, "review.finishPopup": false, "builder.ciTrigger": "comment", "builder.ciCommand": "node C:/ci/start-ci.mjs {pr}" },
  providerRoles: {},
  control: { reviews: "on", builder: "on", base: "on", docker: "on" },
  settings: { "review.slots": 2, "review.model": "opus", "review.criticalModel": "fable", "builder.model": "opus", "builder.mergeModel": "sonnet" },
  prefs: { primary: { mode: "auto", weekCap: 100, fiveCap: 100 }, review: { mode: "auto", weekCap: 100, fiveCap: 100 }, codex: { weekCap: 60 } },
  openrouter: { on: "on", chores: "on", drafts: "on", weekCapUsd: 5, cheapModel: "auto", midModel: "auto" },
  reviews: [
    { n: 1203, repo: "storefront", title: "Checkout: keep the cart when the session expires", lane: "standard", start: T0 - 14 * MIN, step: "reading the changed files against the spec" },
    { n: 1207, repo: "storefront", title: "Auth: refresh tokens before they expire", lane: "critical", start: T0 - 6 * MIN, step: "second opinion from another model" },
  ],
  waiting: [{ n: 1211, repo: "docs", title: "Explain the new refund states" }, { n: 1215, repo: "storefront", title: "Cart: show saved-for-later items" }, { n: 1219, repo: "storefront", title: "Search: keep the filters in the address bar" }],
  reviewFirst: [1219, 1211],
  job: { kind: "build", target: 418, title: ISSUES[418], start: T0 - 23 * MIN, step: "running the unit tests it touched", runDir: "run-418" },
  queue: [433],
  skipped: SKIPPED.map((r) => ({ ...r })),
  sync: syncInit(),
  needs: [
    { key: "build-409", severity: "medium", owner: "you", text: "Issue 409 failed 3 builds and is waiting.", status: "The builder stopped retrying after 3 failures. Fix the cause (often an expired login), then build it again.", since: T0 - 50 * MIN,
      actions: [{ label: "Build again now", verb: "build", args: ["409"] }, { label: "Open issue", url: "https://github.com/octo-org/storefront/issues/409" }] },
    { key: "repeat-check", severity: "medium", owner: "you", text: "Repeating: reviews failed 4 times in 2 hours (check failed: GitHub request timed out).", status: "The same failure keeps coming back; retrying alone won't help.", since: T0 - 70 * MIN,
      handoffKey: "5e1f0c2a9b7d", actions: [{ label: "Show in Activity", go: "activity", filter: "reviews" }] }, // the Fix buttons are added when the state is sent
    { key: "base", severity: "high", owner: "auto", text: "The review base failed to refresh.", status: "Fixing itself: retrying with a clean copy (try 2 of 3). Reviews use the last good base meanwhile.", since: T0 - 31 * MIN,
      actions: [{ label: "Show log", log: "fix:base-refresh.log" }] },
    { key: "pr-1188", severity: "medium", owner: "waiting", text: "PR 1188 has waited 2 days for a teammate's review.", status: "Waiting on a reviewer. Nothing for the builder to do until then.", since: T0 - 2 * D - 3 * H,
      actions: [{ label: "Open PR", url: "https://github.com/octo-org/storefront/pull/1188" }] },
  ],
  usageAt: T0 - 12 * MIN,
  baseStatus: "building",
  mine: [], // the visitor's own clicks, shown under "Your actions"
};
// `--limits normal` (or PITWALL_DEMO_LIMITS=normal): the review account has room and every job runs on step 1.
// Default: the review account's 5 hours is nearly full, so some jobs move down the fallback steps.
const LIMITS_NORMAL = (process.argv.includes("--limits") && process.argv[process.argv.indexOf("--limits") + 1] === "normal") || process.env.PITWALL_DEMO_LIMITS === "normal";
const REVIEW_FIVE = LIMITS_NORMAL ? 0.44 : 0.97;
const ENDS = { primary: T0 + 2.7 * D, review: T0 + 2.7 * D, codex: T0 + 4.1 * D, five: T0 + 2.4 * H };

// Settings the demo brain offers (the real brain sends its own catalog). Each: group (the card it sits in), section
// (a small heading inside it), label, one line of help, a control, and for a switch what On and Off do. "advanced"
// folds a row under More settings; without it numbers fold and switches show.
const RULES = [
  ["builder.skipBlockedIssues", "Builder", "Picking issues", "Skip issues labelled Blocked", "Issues waiting on someone else are left alone.", "bool", true, { on: "Blocked issues wait until the label comes off.", off: "Blocked issues are built too, even if they wait on someone." }],
  ["builder.lightStopsBuilds", "Builder", "Picking issues", "Light mode stops new builds", "Save the account when it runs low.", "bool", true, { on: "When usage is high, only fixes and merges start.", off: "New issue builds start even when usage is high." }],
  ["builder.mergeReady", "Builder", "Merging", "Merge ready PRs at once", "An approved, green PR with no open thread is merged right away.", "bool", false, { on: "Approved and green means merged within 5 minutes.", off: "Approved PRs wait for you to merge them." }],
  ["builder.starts24h", "Builder", "Limits", "Job starts in 24 h", "Most jobs the builder may start in 24 hours.", "num", 0, { min: 0, max: 500, unit: "jobs", zeroMeans: "no limit" }],
  ["builder.fixRounds24h", "Builder", "Limits", "Fix rounds per PR in 24 h", "Fix rounds one PR may get in 24 hours before it waits for you.", "num", 3, { min: 0, max: 50, unit: "rounds", zeroMeans: "no limit" }],
  ["builder.waitForReviewsMin", "Builder", "Limits", "Wait for running reviews", "A build or fix waits this long for running reviews to finish.", "num", 45, { min: 0, max: 240, unit: "min", zeroMeans: "start at once" }],
  ["builder.idleDraftHours", "Builder", "Limits", "Finish untouched drafts after", "An untouched draft PR is finished and opened for review after this long.", "num", 2, { min: 0, max: 72, unit: "hours" }],
  ["builder.capMin.build", "Builder", "Time limits", "Time cap for a build", "A build job is stopped after this long.", "num", 100, { min: 5, max: 600, unit: "min" }],
  ["builder.capMin.fix", "Builder", "Time limits", "Time cap for a fix", "A fix job is stopped after this long.", "num", 50, { min: 5, max: 600, unit: "min" }],
  ["review.oneWhileBuilderBusy", "Reviews", "", "One review while the builder builds", "Keeps the PC and the account calm during a build.", "bool", true, { on: "Only one review runs while a build or fix runs.", off: "All review slots run, even during a build." }],
  ["review.finishPopup", "Reviews", "", "Pop-up when a review ends", "A small window with a sound when a review finishes.", "bool", true, { on: "You hear and see each finished review.", off: "Reviews finish quietly; check the Reviews page." }],
  ["review.checkEveryMin", "Reviews", "", "Look for new PRs every", "How often the reviewer checks GitHub while nothing is running.", "num", 5, { min: 1, max: 60, unit: "min" }],
  ["review.criticalMinLines", "Reviews", "", "Smallest change for a critical review", "Changes to money, login, migrations or infra get the long critical review from this many changed lines.", "num", 0, { min: 0, max: 5000, unit: "lines", zeroMeans: "any size" }],
  ["usage.lightAt", "Usage and accounts", "", "Usage that turns light mode on", "Account usage that turns light mode on (fewer jobs).", "num", 80, { min: 50, max: 100, unit: "%", advanced: false }],
  ["usage.pauseAt", "Usage and accounts", "", "Usage that pauses the part", "Account usage that pauses the builder or reviews.", "num", 95, { min: 50, max: 100, unit: "%", advanced: false }],
  ["usage.fallback", "Usage and accounts", "", "Step down when limits run low", "Before each job, check the 5-hour window and pick a cheaper step if needed.", "bool", true, { on: "Jobs keep going on a smaller model or fewer at once.", off: "Jobs wait until the account has room again." }],
  ["pc.guard", "PC and upkeep", "", "Watch for runaway programs", "Every 5 minutes, checks which programs keep the CPU busy.", "bool", true, { on: "A card tells you when a program hogs the CPU.", off: "Nothing watches the CPU." }],
  ["handoff.default", "Hand-offs", "", "Fix button uses", "Every Needs you card gets a Fix button for each agent the brain offers, plus Copy context. This one comes first and is the main button.", "choice", "claude", { choices: ["claude", "codex", "gemini"], choiceLabels: { claude: "Claude", codex: "Codex", gemini: "Gemini CLI" } }],
  ["pc.restartCard", "PC and upkeep", "", "Suggest a restart when needed", "Shows a card when Windows or Docker needs a restart.", "bool", true, { on: "You get a card with a Restart when idle button.", off: "No restart suggestions." }],
  ["pc.restartWaitMin", "PC and upkeep", "", "Most minutes to wait for running jobs", "After Restart when idle, running jobs may finish for this long.", "num", 30, { min: 5, max: 240, unit: "min" }],
].map(([key, group, section, label, help, type, dflt, o = {}]) => ({ id: key.replace(/./g, "-"), key, group, section: section || group, label, help, type, default: dflt, ...o }));
// When CI didn't run: the same rows a real brain sends (core/citrigger.mjs), after the Limits rows.
RULES.splice(RULES.findIndex((r) => r.key === "builder.capMin.build"), 0, ...ciRows({ group: "Builder", section: "CI that didn't run", setIn: "the builder's config.json, ciCommand",
  keys: { method: "builder.ciTrigger", comment: "builder.ciTriggerText", workflow: "builder.ciTriggerWorkflow", url: "builder.ciTriggerUrl", command: "builder.ciCommand", wait: "builder.ciTriggerWaitMin" } }));
const AUTHORS = { me: "you", pr: { 1203: "alice", 1207: "bob", 1211: "carol", 1188: "you", 1196: "you" }, issue: { 402: "dana", 409: "you", 411: "dana", 418: "you", 421: "erin", 433: "you" } };

export function state() {
  const now = Date.now(), last = usageHistory.at(-1);
  const prs = [
    ...W.reviews.map((r) => { const elapsed = Math.round((now - r.start) / MIN); return { kind: "review", n: r.n, repo: r.repo, title: r.title, status: "active", lane: r.lane, model: r.lane === "critical" ? W.settings["review.criticalModel"] : W.settings["review.model"], account: "review", elapsed, typical: r.lane === "critical" ? 35 : 25, by: hhmm(r.start + (r.lane === "critical" ? 35 : 25) * MIN), over: elapsed > 30, step: r.step }; }),
    ...W.waiting.map((r) => ({ kind: "review", n: r.n, repo: r.repo, title: r.title, status: "waiting", lane: "light" })),
  ];
  const job = W.job && W.control.builder !== "stopped" ? { ...W.job, elapsed: Math.round((now - W.job.start) / MIN), quietMin: 1, model: W.settings["builder.model"], account: "primary" } : null;
  const acc = (key, email, role, week, five, doing) => ({ key, dir: `~/.claude-${key}`, email, role, doingNow: doing, login: "ok", loginExpires: "2027-06-30", fiveHour: five, week, fiveResets: ENDS.five, weekResets: ENDS[key], readAt: iso(W.usageAt) });
  const st = (p) => ({ state: W.control[p], since: iso(T0 - 3 * H) });
  return {
    control: { reviews: st("reviews"), builder: st("builder"), base: st("base"), docker: st("docker"), buildFirst: W.queue, reviewFirst: W.reviewFirst },
    prs: [
      { n: 1188, title: "Invoices: show the tax line per country", url: "https://github.com/example/storefront/pull/1188", base: "development", draft: false, decision: "CHANGES_REQUESTED", ci: "green", changesBy: ["sam"] },
      { n: 1196, title: "Dashboard: weekly revenue chart", url: "https://github.com/example/storefront/pull/1196", base: "development", draft: false, decision: "APPROVED", ci: "waiting", changesBy: [] },
      { n: 1200, title: "Shipping: adjust the packing label", url: "https://github.com/example/storefront/pull/1200", base: "development", draft: false, decision: "APPROVED", ci: "green", changesBy: [] },
    ],
    issueSync: syncView(W.sync, hhmm),
    // Up next: what you put first, in your order, with what happens to each (the brain's upNext).
    upNext: {
      build: W.queue.map((n) => ({ n, title: ISSUES[n] ?? SKIPPED.find((r) => r.issue === n)?.title ?? "", why: W.job?.target === n ? "Running now." : W.job ? `Waits: the builder is building issue ${W.job.target} (one job at a time). Then: starts when the builder is free.` : W.reviews.length ? "Waits: a review is running; builds start after it." : "Starts next.", stuck: false })),
      // A PR from another repository carries its repo; a pick that cannot start as things are carries status "stuck".
      review: W.reviewFirst.map((n) => { const w = W.waiting.find((r) => r.n === n); return { n, repo: w?.repo, title: w?.title ?? "", why: W.reviews.some((r) => r.n === n) ? "Reviewing now." : w?.repo === "docs" ? "Won't start as things are: the docs repository has no review checkout set up." : "Waits for a free review slot; it goes first.", stuck: false, status: w?.repo === "docs" ? "stuck" : "queued" }; }),
    },
    // Build queue: Up next and Next in line as one list, in the order the builder takes the work (the brain's buildQueue).
    buildQueue: (() => {
      const t = (n) => ISSUES[n] ?? SKIPPED.find((r) => r.issue === n)?.title ?? "";
      const rows = [];
      if (job) rows.push({ n: +job.target, pr: null, title: job.title ?? t(+job.target), kind: "build", source: W.queue.includes(+job.target) ? "you" : "auto", status: "running", when: `Running now, ${job.elapsed} min in.`, what: `Builds issue ${job.target}.` });
      rows.push({ n: 411, pr: 1196, title: "Dashboard: weekly revenue chart", kind: "merge", source: "auto", status: "queued", what: "Merge PR 1196: approved and every check green." });
      rows.push({ n: 402, pr: 1188, title: "Invoices: show the tax line per country", kind: "fix", source: "auto", status: "queued", what: "A fix on PR 1188: Maya asked for changes." });
      for (const n of W.queue.filter((n) => +job?.target !== n)) rows.push({ n, pr: null, title: t(n), kind: "build", source: "you", status: "queued", what: `Builds issue ${n}.` });
      for (const n of [421, 433].filter((n) => !W.queue.includes(n))) rows.push({ n, pr: null, title: t(n), kind: "build", source: "auto", status: "queued", what: `Builds issue ${n}: assigned to you, no PR yet.` });
      let pos = 0, first = true;
      for (const r of rows) {
        r.pos = ++pos;
        if (r.status === "running") continue;
        if (r.kind === "merge") { r.when = "Starts next, next to the running job (merges are light)."; continue; }
        r.when = first ? (job ? `Starts after the build of issue ${job.target} finishes.` : W.reviews.length ? "Starts next, next to the running review." : "Starts next.") : "After the one above.";
        first = false;
      }
      return rows;
    })(),
    reviews: { state: W.control.reviews, headline: `Reviewing ${W.reviews.length} PRs side by side · ${W.waiting.length} waiting`, checkedMin: 1, held: 0 },
    watcher: { state: W.control.reviews, prs },
    builder: { state: W.control.builder, enabled: W.control.builder === "on", job, pausedUntil: null, eligible: 2 + W.queue.length, checkedMin: 2, buildFirst: W.queue },
    builderDetail: {
      job,
      openPrs: [
        { n: 1188, issue: 402, title: "Invoices: show the tax line per country", decision: "REVIEW_REQUIRED", wait: "a teammate's review" },
        { n: 1196, issue: 411, title: "Dashboard: weekly revenue chart", decision: "APPROVED", held: null, wait: "CI on the latest push" },
      ],
      queue: [
        { kind: "merge", target: "1196", title: "Dashboard: weekly revenue chart", why: "approved; merges once CI is green" },
        { kind: "fix", target: "1188", title: "Invoices: show the tax line per country", why: "a reviewer asked for changes" },
        ...W.queue.map((n) => ({ kind: "build", target: String(n), title: ISSUES[n] ?? SKIPPED.find((r) => r.issue === n)?.title ?? "", why: "assigned to you, no open PR" })),
        ...[421, 433].filter((n) => !W.queue.includes(n)).map((n) => ({ kind: "build", target: String(n), title: ISSUES[n] ?? "", why: "assigned to you, no open PR" })),
      ],
      skipped: W.skipped,
    },
    base: { status: W.baseStatus, at: hhmm(T0 - 31 * MIN) + " UTC" },
    docker: "up",
    stack: { missing: [], unhealthy: [] },
    watch: { alive: true, lastRunMin: 1 },
    ci: { label: "CI", color: "g", text: "main green", blocked: false },
    usage: { at: iso(W.usageAt), codex: { week: last.codex, weekResets: ENDS.codex }, openrouter: { remainingUsd: last.orLeft, limitUsd: 5, weekSpentUsd: 5 - last.orLeft, checkedAt: iso(W.usageAt) } },
    providerRouting: (() => {
      const usage = { at: iso(W.usageAt), providers: {
        primary: { week: last.primary.week, fiveHour: 0.31, weekResets: ENDS.primary, fiveResets: now + 2 * H },
        review: { week: last.review.week, fiveHour: REVIEW_FIVE, weekResets: ENDS.review, fiveResets: now + H },
        codex: { week: last.codex, weekResets: ENDS.codex },
      } };
      // Recent decisions: the same engine on a few past jobs (a real brain reads them from its decisions log).
      const recent = [[14, "418", "build", "light"], [52, "1203", "fix", "screens"], [118, "409", "fix", "critical"], [205, "1196", "finish", "light"]]
        .map(([min, target, kind, size]) => ({ at: iso(T0 - min * MIN), target, kind, lane: size, ...decisionBrief(routeConfig(), route({ kind, size }, { config: routeConfig(), usage, now, history: [] })) }));
      return routingState({ config: routeConfig(), now, history: [], usage, recent });
    })(),
    accounts: [
      acc("primary", "builder@example.com", "builder", last.primary.week, 0.31, job ? [`${job.kind} ${job.target}`] : []),
      acc("review", "reviews@example.com", "reviews", last.review.week, REVIEW_FIVE, W.reviews.map((r) => `review ${r.n}`)),
    ],
    routing: {
      prefs: { ...W.prefs, openrouter: W.openrouter }, defaults: { primary: { mode: "auto", weekCap: 100, fiveCap: 100 }, review: { mode: "auto", weekCap: 100, fiveCap: 100 }, codex: { weekCap: 60 } },
      picks: [
        { text: `build → primary account (primary week ${Math.round(last.primary.week * 100)}%, still under its cap)`, model: W.settings["builder.model"] },
        { text: "review → review account (reviews stay on the review account)", model: W.settings["review.model"] },
        { text: "merge → primary account (short job, cheapest model)", model: W.settings["builder.mergeModel"] },
      ],
      isDefault: JSON.stringify(W.prefs) === JSON.stringify({ primary: { mode: "auto", weekCap: 100, fiveCap: 100 }, review: { mode: "auto", weekCap: 100, fiveCap: 100 }, codex: { weekCap: 60 } }),
    },
    openrouter: {
      models: { cheap: ["fast-small", "tiny-chat"], mid: ["mid-coder", "mid-general"] },
      week: { runs: 14, usd: Math.round((5 - last.orLeft) * 100) / 100, chores: { runs: 11 }, drafts: { runs: 3 } },
      lastRun: { at: iso(now - 38 * MIN), model: W.openrouter.cheapModel === "auto" ? "fast-small" : W.openrouter.cheapModel, ok: true },
    },
    settings: W.settings,
    rules: { reset: true, catalog: RULES, values: W.rules },
    authors: AUTHORS,
    modelChoices: ["fable", "opus", "sonnet", "haiku"],
    phone: { state: "ok", url: "http://my-pc", port: 80 },
    places: [
      { group: "Dev mode", name: "Web app", port: 3000, what: "reloads on save", url: "http://localhost:3000", up: true, note: "branch feat/weekly-chart" },
      { group: "Dev mode", name: "API", port: 4000, what: "health check", url: "http://localhost:4000/health", up: true },
      { group: "Dev mode", name: "Admin", port: 3002, what: "admin portal", url: "http://localhost:3002", up: false },
      { group: "Production build of main", name: "Web app", port: 8000, what: "what users will get", url: "http://localhost:8000", up: true, note: "commit 4f2a9c1" },
      { group: "Production build of main", name: "API", port: 8400, what: "health check", url: "http://localhost:8400/health", up: true },
    ],
    needsYou: W.needs.map(({ key, since, handoffKey, ...n }) => ({ ...n, since: iso(since), ...(handoffKey ? { actions: [...n.actions, ...handoffButtons(handoffKey)] } : {}) })),
    extra: {
      verdicts, builds,
      usageHistory: usageHistory.filter((r) => Date.parse(r.at) > now - 8 * D),
      activity: activity(2),
      keeper: { state: "Ready", lastResult: "0", lastRun: hhmm(now - 3 * MIN), nextRun: hhmm(now + 2 * MIN) },
    },
  };
}

export function activity(days) {
  const since = Date.now() - days * D;
  return [...history, ...W.mine].filter((r) => Date.parse(r.t) >= since).sort((a, b) => Date.parse(b.t) - Date.parse(a.t)).slice(0, 3000);
}

// The three hand-off buttons the brain adds to a "Needs you" card, and the pack it would send (made up here).
// The brain decides which agents it offers: any command-line agent can be one (here Claude Code, Codex and Gemini CLI).
const DEMO_AGENTS = [["claude", "Claude", "Opens a session on this PC you can follow and steer."], ["codex", "Codex", "Works in the background and leaves a report on the card."], ["gemini", "Gemini CLI", "Opens a terminal on this PC with the agent working on it."]];
function handoffButtons(key) {
  const first = W?.rules?.["handoff.default"] ?? "claude";
  const order = [...DEMO_AGENTS].sort((x, y) => (y[0] === first) - (x[0] === first));
  return [...order.map(([id, name, how]) => ({ label: `Fix with ${name}`, verb: "handoff", args: [id, key], ...(id === first ? { primary: true } : {}),
    confirm: `${name} gets the card, its logs, the code it comes from and the related settings. ${how} It may change files on this PC (with backups first) and never posts anywhere without you.` })),
    { label: "Copy context", verb: "handoff", args: ["copy", key], copy: true }];
}
const DEMO_PACK = (n) => ["# Pitwall hand-off (demo)", "", "## The card", "", `- Text: ${n.text}`, "", "## Ground rules", "", "1. Back up every file before you change it.", "2. Never post anywhere without asking first.", "3. Log what you changed.", "", "## Files this code lives in", "", "- reviewer/tick.mjs", "- reviewer/runner.mjs", "", "## Activity events (last 4)", "", "12:01 reviews info check failed: GitHub request timed out", "12:31 reviews info check failed: GitHub request timed out", "", "## Related settings", "", "- Look for new PRs every (review.checkEveryMin = 5)"].join("\n");
const note = (text) => W.mine.push({ t: iso(Date.now()), src: "actions", text });
export function act(verb, args) {
  const [a, b] = args;
  if (verb === "sync" || verb === "sync-apply") return syncAct(W.sync, verb, args);
  if (["pause", "resume", "stop"].includes(verb)) {
    const parts = a === "all" ? ["reviews", "builder", "base", "docker"] : [a];
    for (const p of parts) W.control[p] = verb === "resume" ? "on" : verb === "stop" && p !== "docker" ? "stopped" : "paused";
    if (verb === "stop" && (a === "all" || a === "builder") && W.job) { builds.unshift({ t: iso(Date.now()), kind: W.job.kind, target: W.job.target, outcome: "stopped", note: "stopped from the panel", minutes: Math.round((Date.now() - W.job.start) / MIN) }); W.job = null; }
    if (verb === "stop" && (a === "all" || a === "reviews")) W.reviews = [];
    note(`${verb} ${a}`);
    return { ok: true, output: `${a === "all" ? "Everything" : a[0].toUpperCase() + a.slice(1)} is now ${verb === "resume" ? "on" : verb === "pause" ? "paused" : "stopped"}. (demo)` };
  }
  // Next in line buttons: the same refusals the real brain gives for the rows it would refuse.
  const row = W.skipped.find((r) => r.issue === Number(a));
  const drop = () => { W.skipped = W.skipped.filter((r) => r.issue !== Number(a)); };
  if (["build", "tell", "okay"].includes(verb) && row && !row.actions.includes(verb) && !(verb === "tell" && row.actions.includes("build"))) return { ok: false, output: `Issue ${a} will not be built: ${row.code === "blocked" ? "it is labelled Blocked" : row.code === "bot" ? "it is a bot's report, not a task" : "a PR is already on it"}. (demo)` };
  if (verb === "close") {
    if (row?.code === "bot") return { ok: false, output: `Issue ${a} not closed: it is a bot's report shared with every developer; hide it instead. (demo)` };
    if (/\b(bot|builder|automat\w*|Claude|AI)\b/i.test(b ?? "")) return { ok: false, output: `Not closed: "${/\b(bot|builder|automat\w*|Claude|AI)\b/i.exec(b)[0]}" tells teammates about our tooling. Post the result only. (demo)` };
    drop(); note(`close ${a}`); return { ok: true, output: `Closed issue ${a} with your comment. (demo)` };
  }
  if (verb === "hide") { if (row) Object.assign(row, { group: "hidden", line: "You hid this from the builder.", actions: ["unhide", "close"], code: "skiplist" }); note(`hide ${a}`); return { ok: true, output: `Hid issue ${a}; the builder leaves it alone until you unhide it. (demo)` }; }
  if (verb === "unhide") { const o = SKIPPED.find((r) => r.issue === Number(a)); if (row && o && o.group !== "hidden") Object.assign(row, { ...o }); else drop(); note(`unhide ${a}`); return { ok: true, output: `Issue ${a} is back on the builder's list. (demo)` }; }
  if (verb === "tell") { if (row) row.tell = b; note(`tell ${a}`); }
  if (verb === "okay") note(`okay ${a}`);
  if (verb === "tell" || verb === "okay") {
    const said = verb === "tell" ? `Saved for the next build of issue ${a}. ` : `Took Needs review off issue ${a}. `;
    const r = act("build", [a]); return { ...r, output: said + r.output };
  }
  if (verb === "build") {
    W.needs = W.needs.filter((n) => n.key !== `build-${a}`);
    const title = row?.title ?? ISSUES[a] ?? "Issue " + a;
    drop();
    if (!W.job && W.control.builder === "on") W.job = { kind: "build", target: Number(a), title, start: Date.now(), step: "reading the issue and the docs", runDir: "run-" + a };
    else W.queue = [Number(a), ...W.queue.filter((x) => x !== Number(a))]; // first, like the real brain
    note(`build ${a}`);
    if (W.control.builder !== "on" && W.job?.target !== Number(a)) return { ok: true, output: `Issue ${a} queued. The builder is ${W.control.builder}. (demo)` };
    return { ok: true, output: W.job.target === Number(a) ? `Building issue ${a} now. (demo)` : `Issue ${a} is next in line after the current job. (demo)` };
  }
  if (verb === "review") {
    if (!W.waiting.some((r) => r.n === Number(a))) W.waiting.push({ n: Number(a), repo: "storefront", title: pick(TITLES) });
    W.reviewFirst = [Number(a), ...W.reviewFirst.filter((x) => x !== Number(a))];
    note(`review ${a}`);
    return { ok: true, output: `PR ${a} is first in Up next: it starts in the next free review slot. (demo)` };
  }
  if (verb === "order") {
    const key = a === "build" ? "queue" : "reviewFirst", want = b === "none" ? [] : [...new Set(b.split(",").map(Number))];
    const extra = want.filter((n) => !W[key].includes(n));
    if (extra.length) return { ok: false, output: `Not changed: ${extra.join(", ")} is not in Up next. Add with Do next first. (demo)` };
    W[key] = want; note(`order ${a} ${b}`);
    return { ok: true, output: want.length ? `Up next ${a}s: ${want.join(", ")}. (demo)` : `Up next ${a}s is empty. (demo)` };
  }
  if (verb === "set" && a.startsWith("rule.")) {
    const r = RULES.find((x) => x.key === a.slice(5)); if (!r) return { ok: false, output: "unknown setting (demo)" };
    if (r.readOnly) return { ok: false, output: `refused: ${r.label} is set in ${r.setIn}, never from the panel (demo)` };
    if (r.type === "choice" && !r.choices.includes(b)) return { ok: false, output: `refused: pick one of ${r.choices.join(", ")} (demo)` };
    W.rules[r.key] = r.type === "bool" ? b === "true" : r.type === "choice" ? b : r.type === "text" ? (b === "none" ? "" : b) : Number(b); note(`set ${r.label} ${b}`);
    return { ok: true, output: `${r.label} set to ${b === "true" ? "on" : b === "false" ? "off" : r.choiceLabels?.[b] ?? b}. (demo)` };
  }
  if (verb === "defaults") {
    const n = Object.keys(W.rules).filter((k) => W.rules[k] !== RULES.find((r) => r.key === k)?.default).length;
    W.rules = { "builder.ciCommand": W.rules["builder.ciCommand"] }; note("set every setting back to its default");
    return { ok: true, output: n ? `${n} setting${n === 1 ? "" : "s"} back to default. (demo)` : "Every setting is already at its default. (demo)" };
  }
  if (verb === "review-stop") {
    const n = Number(a), was = W.reviews.some((r) => r.n === n);
    W.reviewFirst = W.reviewFirst.filter((p) => p !== n);
    W.reviews = W.reviews.filter((r) => r.n !== n); W.waiting = W.waiting.filter((r) => r.n !== n); note(`review-stop ${a}`);
    return { ok: true, output: `${was ? "Stopped" : "Skipped"} the review of PR ${a} until its next push. (demo)` };
  }
  if (verb === "handoff") { // hand a card to a model: the demo only records it on the card
    const n = W.needs.find((x) => x.handoffKey === b);
    if (!n) return { ok: false, output: "That card is gone. Reload and try again. (demo)" };
    if (a === "copy") { note("copied a card's context"); return { ok: true, output: DEMO_PACK(n) }; }
    const who = DEMO_AGENTS.find(([id]) => id === a)?.[1];
    if (!who) return { ok: false, output: `No agent called ${a}. (demo)` };
    n.handoff = { to: a, at: iso(Date.now()), text: `Sent to ${who} at ${hhmm(Date.now())}${a === "claude" ? " (opus, primary account)" : `. ${who} is working on it.`}`, log: "handoff:demo.md", logLabel: "Open the pack", ...(a === "claude" ? { url: "https://claude.ai/code", urlLabel: "Open the session" } : {}) };
    note(`sent "${n.text.slice(0, 50)}" to ${who}`);
    return { ok: true, output: `Sent to ${who} at ${hhmm(Date.now())}. (demo: nothing started)` };
  }
  if (verb === "set") {
    if (/^route\.roles(?:\.|$)/.test(a)) {
      try {
        const { role, field, value } = validateRoleSetting(routeConfig(), a, b);
        const current = W.providerRoles[role] ?? "auto";
        if (field === "pick") W.providerRoles[role] = value === "auto" ? "auto" : { ...value, fallbackToAuto: current?.fallbackToAuto === true };
        else {
          if (current === "auto") return { ok: false, output: "Choose a fixed provider before changing its fallback." };
          W.providerRoles[role] = { ...current, fallbackToAuto: value };
        }
        note(`set ${a} ${b}`);
        return { ok: true, output: `${a} = ${b} (demo)` };
      } catch (e) { return { ok: false, output: e.message }; }
    }
    if (/(^|\.)(providers?|roles|otherBuilder|command|argv|args|executable|shell|cwd|configDir|paths?|meters?|tools|models|timeoutMs|stdin|input|engine|capability|checkedBy|jobCost)(\.|$)/i.test(a)) return { ok: false, output: "Provider configuration is local-only." };
    const o = /^route\.openrouter\.(on|chores|drafts|weekCapUsd|cheapModel|midModel)$/.exec(a);
    const m = /^route\.(\w+)\.(mode|weekCap|fiveCap)$/.exec(a);
    if (o) W.openrouter[o[1]] = o[1] === "weekCapUsd" ? Number(b) : b;
    else if (m) (W.prefs[m[1]] ??= {})[m[2]] = m[2] === "mode" ? b : Number(b);
    else W.settings[a] = /^\d+$/.test(b) ? Number(b) : b;
    note(`set ${a} ${b}`);
    return { ok: true, output: `${a} = ${b} (demo)` };
  }
  if (verb === "note") { if (!W.job) return { ok: false, output: "No builder job is running, so there is nobody to read a note. (demo)" }; note("note"); return { ok: true, output: `Note sent to the build job for ${W.job.target}. (demo)` }; }
  if (verb === "meter") { W.usageAt = Date.now(); note("meter"); return { ok: true, output: "Limits read just now. (demo)" }; }
  if (verb === "fix") { note(`fix ${a}`); return { ok: true, output: "Docker is already up; nothing to fix. (demo)" }; }
  return { ok: false, output: "not allowed in the demo" };
}

// Fake local configuration: commands are never executed in demo mode or sent to the page.
// The provider engine is on: how good each model is per kind of work (0-10), and Codex's work is checked by Claude.
const CAP = { opus: { words: 9, light: 9, screens: 9, design: 9, critical: 9 }, sonnet: { words: 9, light: 8, screens: 7, design: 7, critical: 6 }, haiku: { words: 7, light: 5 } };
export function routeConfig() {
  return {
    engine: { minCapability: 8 },
    providers: [
      { id: "primary", label: "Claude primary", kind: "claude", models: [{ id: "opus", tier: 4, capability: CAP.opus }, { id: "sonnet", tier: 3, capability: CAP.sonnet }, { id: "haiku", tier: 1, capability: CAP.haiku }], tools: ["pen", "browser"], reviewAllowedTools: ["mcp__pencil__get_screenshot"], meter: "claude" },
      { id: "review", label: "Claude review", kind: "claude", models: [{ id: "opus", tier: 4, capability: CAP.opus }, { id: "sonnet", tier: 3, capability: CAP.sonnet }], tools: ["pen", "browser"], reviewAllowedTools: ["mcp__pencil__get_screenshot"], meter: "claude" },
      { id: "codex", label: "Codex", kind: "cli", models: [{ id: "gpt-6.1-sol", tier: 4, capability: { words: 8, light: 9, critical: 9 } }, { id: "gpt-6.1-mini", tier: 2, capability: { words: 8, light: 7 } }], tools: ["browser"], meter: "unknown", checkedBy: ["primary", "review"], jobCost: { build: 0.03, fix: 0.01, finish: 0.015 }, command: ["codex", "exec", "-m", "{model}", "-"] },
      { id: "openrouter", label: "OpenRouter", kind: "cli", models: [{ id: "fast-small", tier: 1 }, { id: "mid-coder", tier: 3 }], tools: [], meter: "unknown", command: ["example-llm", "--model", "{model}", "--prompt", "{promptFile}"] },
    ],
    roles: W.providerRoles,
  };
}

export function log(kind, id) {
  const ago = (m) => hhmm(Date.now() - m * MIN);
  if (kind === "handoff") return { name: "handoffs/demo.md", lines: DEMO_PACK(W.needs[0] ?? { text: "a card" }).split("\n") };
  if (kind === "run" || kind === "review") {
    const what = kind === "run" ? `issue ${String(id).replace(/^run-/, "")}` : `PR ${id}`;
    return { name: kind === "run" ? `${id}/run.log` : `review-${id}.log`, lines: [
      `▶ started (${kind === "run" ? "opus" : "fable"})`,
      `» Reading ${what} and the linked spec.`,
      "  → Bash: git fetch origin main && git log --oneline -5",
      "  → Read: src/checkout/cart.ts",
      "  → Grep: sessionExpired",
      "» The cart is cleared in two places; only one of them checks the session first.",
      "  → Edit: src/checkout/cart.ts",
      "  → Bash: npm test -- cart.spec.ts",
      "  ✗ 1 failing: keeps items after a refresh (expected 2, got 0)",
      "» The test seeds the cart before login; fixing the order in the test helper.",
      "  → Edit: src/checkout/cart.spec.ts",
      "  → Bash: npm test -- cart.spec.ts",
      "» 14 passing. Running the typecheck next.",
    ] };
  }
  if (kind === "fix") return { name: id, lines: [`${ago(31)} base refresh: fetch failed (connection reset)`, `${ago(30)} retry 1: same error`, `${ago(26)} removing the cached copy and cloning again`, `${ago(3)} clone 64% (1.2 GB of 1.9 GB)`] };
  if (kind === "builder") return { name: "builder.log", lines: activity(2).filter((r) => r.src === "builder").reverse().map((r) => `${r.t} ${r.text}`) };
  if (kind === "watcher") return { name: "watcher.log", lines: activity(2).filter((r) => r.src === "reviews").reverse().map((r) => `${r.t} ${r.text}`) };
  return { error: "no such log" };
}

// Where it went: which jobs used each account's windows (made-up). Items + other add up to `used`, as the contract says.
export function usage() {
  const now = Date.now(), h = 3600e3;
  const it = (n, kind, model, share, usd, extra = {}) => {
    const issue = kind === "build";
    return { label: `${issue ? "Issue" : "PR"} ${n}`, group: `storefront:${issue ? "i" : "p"}${n}`, kind, model, share, usd, link: `https://example.com/${issue ? "issues" : "pull"}/${n}`, runs: 1, running: false, ...extra };
  };
  const win = (label, used, resetsAt, items, extra = {}) => {
    const sum = items.reduce((s, i) => s + i.share, 0), f = sum > used ? used / sum : 1;
    const out = items.map((i) => ({ ...i, share: i.share * f })).sort((a, b) => b.share - a.share);
    return { label, used, resetsAt, items: out, other: Math.max(0, used - sum * f), estimated: f < 1 || label === "Week", ...extra };
  };
  return { usageBreakdown: { at: new Date(now - 2 * 60e3).toISOString(), readingAt: new Date(now - 4 * 60e3).toISOString(), accounts: [
    { key: "primary", name: "Claude primary", note: "Each job's share comes from its dollars (about 1.6% of the 5 h window per $1); the week is worked out from the 5 h share.", windows: [
      win("5 h", 0.21, now + 2 * h, [it(418, "build", "opus", 0.062, 3.9), it(1160, "fix", "opus", 0.021, 1.31), it(1160, "merge", "sonnet", 0.006, 0.38), it(1171, "fix", "sonnet", 0.004, 0.25, { running: true })]),
      win("Week", 0.58, now + 40 * h, [it(418, "build", "opus", 0.05, 22.4, { runs: 3 }), it(409, "build", "opus", 0.041, 18.1, { runs: 2 }), it(1160, "fix", "opus", 0.022, 9.7, { runs: 2 }), it(1102, "review", "opus", 0.018, 8.2), it(1160, "merge", "sonnet", 0.002, 0.38), it(1171, "fix", "sonnet", 0.001, 0.25, { running: true })]),
    ] },
    { key: "review", name: "Claude review", note: "Each job's share comes from its dollars (about 1.6% of the 5 h window per $1); the week is worked out from the 5 h share.", windows: [
      win("5 h", 0.97, now + 1 * h, [it(1175, "review", "fable", 0.31, 19.2), it(1168, "review", "opus", 0.24, 14.8, { runs: 2 }), it(1171, "review", "opus", 0.2, 12.3), it(1160, "review", "opus", 0.14, 8.6), it(1102, "review", "sonnet", 0.05, 3.1)]),
      win("Week", 0.71, now + 62 * h, [it(1175, "review", "fable", 0.12, 52.1, { runs: 3 }), it(1168, "review", "opus", 0.11, 47.5, { runs: 5 }), it(1171, "review", "opus", 0.09, 39.2, { runs: 3 }), it(1160, "review", "opus", 0.07, 30.4, { runs: 4 }), it(1102, "review", "sonnet", 0.03, 13.1, { runs: 2 }), it(409, "build", "opus", 0.04, 17.4)]),
    ] },
    { key: "codex", name: "Codex", note: "Codex logs no dollars: each rise of its meter goes to the jobs that were running at the time.", windows: [
      win("Week", 0.12, now + 90 * h, [it(1175, "review", "gpt-6", 0.04, 0, { runs: 2 }), it(1168, "review", "gpt-6", 0.03, 0), it(1171, "review", "gpt-6", 0.02, 0)]),
    ] },
    { key: "openrouter", name: "OpenRouter", note: "Dollars against your $5 weekly cap.", windows: [
      win("Week", 0.28, now + 100 * h, [{ label: "Daily summaries", group: "other:summaries", kind: "chore", model: "deepseek-v4", share: 0.08, usd: 0.4, link: null, runs: 41, running: false }, it(1175, "map", "deepseek-v4", 0.012, 0.06, { runs: 2 }), it(1168, "map", "deepseek-v4", 0.008, 0.04)], { usedUsd: 1.4, capUsd: 5 }),
    ] },
  ] } };
}

// If limits run low (`<brain> ladder --json`): what each kind of job would use right now, from the same readings
// as the demo's meters. Degraded unless `--limits normal` (see LIMITS_NORMAL).
export function ladder(normal = LIMITS_NORMAL) {
  const now = Date.now(), h = 3600e3, last = usageHistory.at(-1);
  const acc = { primary: { five: 0.31, fiveResets: ENDS.five, week: last.primary.week, weekResets: ENDS.primary },
    review: { five: normal ? 0.44 : REVIEW_FIVE, fiveResets: ENDS.five, week: last.review.week, weekResets: ENDS.review } };
  // The window that made jobs move (here the review 5 h), as the brain sends it on rows past step 1.
  const all = Object.entries(acc).flatMap(([k, a]) => [{ account: k, window: "5 h", used: a.five, resetsAt: a.fiveResets }, { account: k, window: "week", used: a.week, resetsAt: a.weekResets }]);
  const cause = all.reduce((m, x) => (x.used > m.used ? x : m));
  const row = (kind, lane, rung, model, account, cost, extra = {}) => {
    const after = Math.min(1, acc[account].five + cost);
    return { kind, lane, rung, model, account, hold: false, draftOnly: null, waitUntil: null, forecast: `forecast ${account} ${Math.round(acc[account].five * 100)}% now + 0% running + ${Math.round(cost * 100)}% this job = ${Math.round(after * 100)}%`, after, cause: rung >= 2 ? cause : null, ...extra };
  };
  const rows = normal
    ? [row("review", "words", 1, "sonnet", "review", 0.01), row("review", "light", 1, "opus", "review", 0.02), row("review", "screens", 1, "opus", "review", 0.05),
      row("review", "critical", 1, "opus", "review", 0.07), row("review", "design", 1, "opus", "review", 0.08),
      row("build", "words", 1, "opus", "primary", 0.1), row("build", "light", 1, "opus", "primary", 0.1), row("build", "critical", 1, "fable", "primary", 0.16),
      row("fix", "words", 1, "sonnet", "primary", 0.01), row("fix", "light", 1, "opus", "primary", 0.02), row("fix", "critical", 1, "fable", "primary", 0.06), row("merge", null, 1, "sonnet", "primary", 0.01)]
    : [row("review", "words", 1, "sonnet", "primary", 0.01), row("review", "light", 1, "opus", "primary", 0.04), row("review", "screens", 2, "opus", "primary", 0.05, { hold: true }),
      row("review", "critical", 3, "sonnet", "primary", 0.03), row("review", "design", 4, "fable", "review", 0.14, { hold: true, draftOnly: "codex" }),
      row("build", "words", 1, "opus", "primary", 0.1), row("build", "light", 1, "opus", "primary", 0.1), row("build", "critical", 5, "fable", "primary", 0.16, { hold: true, waitUntil: ENDS.five }),
      row("fix", "words", 1, "sonnet", "primary", 0.01), row("fix", "light", 1, "opus", "primary", 0.02), row("fix", "critical", 1, "fable", "primary", 0.06), row("merge", null, 1, "sonnet", "primary", 0.01)];
  // Pacing (2.13.0): the same three weeks judged against a 98% goal at the reset, from the same slopes.
  function demoPacing(acc, last, now) {
    const one = (key, name, used, resetsAt, perHour) => {
      const hoursLeft = Math.max(0.5, (resetsAt - now) / h), goal = 0.98, budget = Math.max(0, goal - used) / hoursLeft, projected = Math.min(1, used + perHour * hoursLeft);
      const state = used >= goal ? "out" : perHour > budget * 1.25 && used > (1 - hoursLeft / 168) * goal ? "fast" : projected < goal - 0.05 ? "behind" : "on";
      return { key, name, state, used, goal, line: +((1 - hoursLeft / 168) * goal).toFixed(3), perHour, budgetPerHour: budget, projected, expires: Math.max(0, goal - projected), hoursLeft: Math.round(hoursLeft), resetsAt, why: state };
    };
    return { target: 0.98, windows: [one("primary", "Primary", acc.primary.week, acc.primary.weekResets, 0.95 / 168), one("review", "Review", acc.review.week, acc.review.weekResets, 0.62 / 168), one("codex", "Codex", last.codex, ENDS.codex, 0.5 / 168)] };
  }
  // Pace: the week slope from the demo's own history (0.95 and 0.62 of a week per week); the review 5 h climbs 2% an hour.
  const fc = (account, name, window, used, resetsAt, perHour) => ({ account, name, window, used, limit: 1, resetsAt, perHour, runsOutAt: perHour ? Math.round(now + ((1 - used) / perHour) * h) : null, basisHours: window === "week" ? 24 : 2 });
  const forecasts = [fc("primary", "Primary", "5 h", acc.primary.five, acc.primary.fiveResets, null), fc("primary", "Primary", "week", acc.primary.week, acc.primary.weekResets, 0.95 / 168),
    fc("review", "Review", "5 h", acc.review.five, acc.review.fiveResets, 0.02), fc("review", "Review", "week", acc.review.week, acc.review.weekResets, 0.62 / 168),
    fc("codex", "Codex", "week", last.codex, ENDS.codex, 0.5 / 168)];
  return { at: new Date(W.usageAt).toISOString(), accounts: Object.entries(acc).map(([key, a]) => ({ key, ...a })),
    codex: { week: last.codex, weekResets: ENDS.codex }, rows, forecasts, pacing: demoPacing(acc, last, now), names: { primary: "Primary", review: "Review", codex: "Codex" } };
}
