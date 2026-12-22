# Changelog

What changed in each release. Installers for every version are on the [Releases](https://github.com/suv0/pitwall/releases) page. Versions follow [Semantic Versioning](https://semver.org/).

## Unreleased

- New setting, **Missing tests are optional** (on by default, under Posting). A point that only asks for a missing test, where the rule or the code is already right, no longer holds the merge. A wrong test still does.

- Reviews are written for the author's coding agent. A short opening line that names the author, then one task list: `F` must fix and `S` should fix, each with the file and line, the exact Now and New text or a Do action, the rule it breaks and a Done when check. A pattern lists every place it occurs in one task. The second look uses the same shape and is merged into the same list instead of its own section, so the two no longer repeat or disagree on severity. A looks-good review is one sentence, and a re-review opens with `Replaces <commit>: F1 fixed, S2 still open.`

- New setting, **Review only PRs I queue** (off by default, at the top of Settings › Reviews). Automatic reviews stop and only the PRs you add with **Queue a PR** are reviewed; the others show why they wait in Up next. Pause and Stop still win. Review cards and Done now show who opened each PR, as `@username`.

- Stale reviews no longer stand. A new push dismisses the reviewer's older approvals and change requests right away (**Withdraw old reviews on a new push**, on by default), every new review dismisses the older ones it replaces and opens with `Replaces the review of <commit>`, and a new setting, **Request changes for**, makes only blockers request changes by default, so a review with concerns is a comment.

- New optional setting, **Check names against the code** (off by default). The reviewer reads a local read-only copy of a code repository, refreshed at most every 10 minutes, and lists names that differ from the PR under **Code differs**, as information that never changes the verdict. Claude and read-only Codex use it; Antigravity and NVIDIA skip it. See docs/setup.md.

- Hever is review-only now. Remove the issue builder and everything that served it: `builder/`, the build queue, PR follow-up, the Builder tab, Setup's build wizard, the build caps, the `build`, `note`, `okay`, `tell`, `close`, `hide`, `unhide`, `hold-merge` and `hold-keep` verbs, and the Builder role. Issue sync moves to the Reviewer tab. `brains/both.mjs` keeps its path and now runs only the reviewer.

- Remove the OpenRouter and Z.ai providers from the reviewer, the router and the panel. The PR map now runs only through opencode on a free NVIDIA model, so its API key and weekly dollar cap are gone.

- Accounts and limits now shows AI efficiency. Choose Assist, Observe only or Off. Local checks can inform future jobs without removing tools or skipping verification.

- Support per-stage provider routing and independent model fallback for additional projects. Preserve every issue comment and reject incomplete pages.

- Build assigned issues across authorized repositories, including issues opened by teammates. Setup shows the target branch for each repository.

- Protect controller-managed primary repositories in Setup and identify design work that requires a separate tool.

- Connect additional repositories in local Setup. Track assigned issues and PRs by repository. Show review authors and exact run logs or activity on Overview and Reviews.

- Show issue sync scope, selected work, model use and new issue discovery. Add optional controller policies for bounded review, evidence checks and duplicate detection.

- Link identified Activity entries to their PRs and issues. Count confirmed GitHub review receipts in the 14-day chart and distinguish unverified submissions.

- Add an optional independent review recovery step. A different model can locate missing evidence for the original checker to verify.

- Pin active reviews above the queue. Show measured step counts or a clearly labeled time comparison, using successful job history instead of a fixed builder timer.

- Show elapsed review time, recent activity and a history-based estimate on active review cards when the controller provides measurements.

## [2.23.0] - 2026-12-13

- Keep failed submissions editable, prevent duplicate requests and check for changed reviews, issues and sync suggestions before acting. Confirm builder schedule changes and cloning. Stop bulk closes on failure and show progress.

- Separate active work, queues and missing checks. Show review outcomes and publication state first, with model names and evidence in Details. Shorten instructions across the dashboard.

- Share controller model selection, cooldown handling, review effort and queue summaries. Verify live branch tips before retrying reviews with older PR metadata.

- Show independent review progress and pending builder checks. Add a shared model selection and review agreement check for controllers.

- Keep the manual review form and priority reviews above long queues.

- Review now supports repository selection, PR links, commit-specific controls and draft progress when the controller supplies a review catalog.

- Builder checks later eligible issues when the first needs an unavailable tool. Automatic routing saves short-window capacity for checks and complex work. Optional title classification is off by default.

## 2.22.0

- Add all panel pages to the desktop tray and reflect provider limits, local reviews, offline status and confirmed switches.

- Show recent local PR work, provider, model, test counts and remaining steps when reported by the controller. Keep GitHub checks separate.
- Clarify quota limits, improve mobile PR rows and keyboard access, and keep read-only switches locked.
- Restore Activity and Help retries, confirm Stop even between scans and show Setup progress.

- Continue PR checks and eligible local merges during a Claude quota pause. Skip unavailable PR routes without changing the required checker.
- Wait for GitHub merge clearance and resolved threads even when a reviewer has approved. Honor blocked labels.
- Add reusable checks for known failures inherited from the base branch and for isolated follow-up drafts. Repository-specific controllers opt in locally.

## 2.21.0

- Guided Auto checks model availability and capacity before dispatch. It favors stronger eligible models, protects tight quotas and reconsiders providers after reset.
- Ask a second eligible provider for bounded suggestions when it has measured room. Record the outcome locally. Keep approval and required checks separate.
- Apply the same catalog to panel role validation and support provider pauses for routed reviews.

## 2.20.0

- Start in read-only GitHub monitoring or let Setup detect signed-in Codex and Claude Code. Auto respects existing local catalogs. Saving previews the selected route. Schedule changes require confirmation from the scheduler.
- Scope review controls to the repository and commit. Keep queued skips, reconcile existing comments and check the current head before posting.
- Separate PR follow-up from new builds. Keep verified publication independent of provider capacity. A trusted private draft policy may allow a clearly labelled self-review. Normal review publication still requires distinct models.
- Render the active screen on updates, wrap the phone header, and include starter workers and prompts in desktop resources.

- Builder distinguishes a pause on new jobs from work still running and can count saved local patches. Review history separates saved verdicts from actual GitHub comments. The PR summary no longer infers merge readiness. Settings shows only roles the controller offers.

- Resume all verifies the switches with the controller. Phone and desktop show quota pauses, accounts switched off and local work separately. Limits also shows current routing decisions and keeps the Codex cap when the brain supports it.

- A routed builder can keep working on another eligible account when a provider reports a quota reset. Pinned jobs and required checks still wait for their chosen provider.
- Quick now previews a synthetic task rather than a merge. The OpenRouter example accepts only bounded public or synthetic check counts, never repository jobs.

## 2.19.0

- Who does what: a brain can turn on the role pickers and keep its limit controls (`providerRouting.keepLimits`). Account steering, the Codex week cap, the fallback ladder and model ceilings stay on the page while Builder, Reviewer and Quick follow your picks.
- **Up next works on both pages.** Up, down and remove on the Builder and Reviews pages now save your order (`order build` and `order review` go through the combined brain), and Do next puts the item first instead of last. A pick that can't start, such as a blocked or unassigned issue, shows in amber with the reason; one that only waits says what it waits for.
- **Finished reviews stay visible.** A review that ended stays on the Reviews page as finished, or ended without a result, until the next tick records it, with its real run time. It is no longer counted as waiting, and the Activity line no longer says "after 5 min" for a 25-second run.
- **Only posted reviews count.** The review charts and the 7-day count include only reviews posted to GitHub. Dry runs are sent as `reviews.saved`.
- **Skip sticks.** Skip on a waiting review, or on a run that ended without a result, now holds until the PR's next push instead of being lost on the next tick.
- **Review logs open.** The log link on a review row shows that PR's newest run log with the combined brain, and a missing log says "No log yet."
- **Activity keeps recent lines.** Show 7 days and Show 30 days keep the last 2 days' lines next to the older ones, newest first, instead of showing only older builder lines.
- **Settings card shows what the brain sends.** Rows appear only for settings your brain reports, and a value outside the model list shows as itself.
- **A Brain chip on the Overview** says when the brain last answered, or that it is not answering.
- **Setup won't add a cron line beside a stopped agent.** When a launchd agent for the builder exists but is not loaded, Setup shows the command to start it and a Check again button instead of Turn it on, so the brain is not replaced and no keychain-less cron line is added.
- **Review effort.** The reviewer config takes `effort` (`low`, `medium`, `high`, `xhigh` or `max`), passed to Claude as `--effort` when the reviewer picks its own model. Set `"effort": "medium"` there to run reviews at Medium effort. It has no effect when the router picks the route.
- **For brain authors:** see `docs/state-schema.md` for the `order` routing, the `log` verb, `watcher.prs` statuses `finished` and `ended`, `reviews.saved`, and how `activityAll` is held.

## 2.18.0 (2026-12-11)

- **Why each job goes where.** Settings > Who does what and the Overview line show sample jobs (a light fix, a critical build, a screen fix) with the provider and model each would get and why, plus recent decisions with the time and the issue or PR. Open a line to see every provider compared, with its score or why it could not take the job.
- **Brains that route by themselves.** A brain can send `readOnly`: the panel shows its picks and reasons without role pickers and keeps the account buttons, the Codex cap and the fallback ladder.
- **Provider engine (optional).** With `engine` in the route config, models carry `capability` per kind of work (0 to 10). Weak models are skipped, heavy work takes each provider's top model, a job needs room for its size (`jobCost` x `sizeRoom`), and providers are ranked by capability x pace. Without it, routing is unchanged.
- **Checked providers.** `checkedBy` names who must check a provider's work before it is pushed. The provider is picked only when a checker has room; it commits only (git refuses its push through its own environment), then a check job on the checker reviews, fixes, pushes and opens the PR.

## 2.17.0 (2026-12-11)

- **Providers are peers.** Claude accounts, Codex, OpenRouter and other configured CLIs can take any suitable role. Auto considers required tools, editable model tiers, capacity and pacing, steps down only to the job's floor, and waits when no provider fits.
- **Who does what.** Settings offers Auto or a configured provider/model for Builder, Reviewer, Quick and Live, with a matching Overview summary. Fixed picks wait by default; their optional fallback switch appears only when it applies. Provider details show models, tiers, room and representative Auto choices.
- **Run the chosen provider.** The starter builder and reviewer pass the selected provider to their runners, keeping their normal logs and result contracts. CLI arguments, tools, login folders and meter paths stay local; panel choices cannot change them. Runs use argument arrays without a shell and have time limits.
- **Keep existing configurations.** Claude account and model tables remain supported. An enabled `otherBuilder` becomes a peer; its old `when` restrictions and the draft-only rung are deprecated. Providers without meters show unknown room; stale or unreadable configured meters make that provider wait.

## 2.16.0 (2026-12-11)

- After a stacked PR is folded in, the base PR waits for an approval of its current head submitted after the last fold.
- Fold green, clean stacked PRs into their open base PR, notify its human reviewers and request their review again. Enabled by default when merging is on; refused folds wait for a new commit.
- Let an explicitly configured local tool build or fix matching jobs, with kind/size allow-lists, Claude-usage routing, optional tool allowance caps and a timed runner that shares the usual logs and results. Off by default; executable settings stay local.

## 2.15.0 (2026-12-10)

- **Stuck checks get pushed again.** Checks that started but stay pending with no change for `ci.trigger.stuckMinutes` (30) get the CI trigger again, up to 3 times per commit. After the third try you get one alert that the CI server may be down. An empty-commit trigger re-triggers by comment instead, so the approval on the commit stays.
- **Stacked PRs wait.** A PR whose base is another PR's branch is never merged into that branch. It waits, with no card, until its base PR merges and GitHub moves it to the default branch.

## 2.14.0 (2026-12-10)

- **Open PRs in one line.** Under Limits on the Overview: how many of your PRs are open, and of the approved ones how many are ready to merge, stacked on another PR, or waiting on CI, plus those with changes asked, waiting for review, and drafts. It turns amber when more than three sit ready to merge.
- **For brain authors:** each `prs` entry may carry `base` (the branch it merges into) and `ci` (`green`, `red`, `waiting` or `none`).

## 2.13.0 (2026-12-10)

- **Pacing: use every paid week, not too early and not too late.** Weekly limits don't carry over, so a week that resets at 75% throws a quarter away, and one that hits 100% on day four stops work for three days. The router now judges each account's week against a goal (98% by default) at its reset: what is left, spread over the hours to the reset, is the daily budget.
- **Too fast slows down, behind speeds up.** An account spending faster than its budget gets jobs last, and when every account is too fast the work goes light. An account whose leftover would expire gets jobs first and runs them on the ceiling model. At the goal an account starts nothing new; the 5 h caps and the reserve account for your own sessions stay as they were.
- **See it on Accounts and limits.** One line per week: on pace, too fast (with the spend and the budget per day), behind (how much would expire), or at its goal. Behind and at-goal lines also show on the Overview.
- **For brain authors:** the meter now appends each reading to `usage-history.jsonl` in the data folder, `core/pace.mjs` turns it into a plan, and `ladder --json` may send `pacing` (see `docs/state-schema.md`). Settings: `pace` in the route config (`enabled`, `target`, `fastAt`, `behindBy`, `liftModel`). Set `pace.enabled` to false for the fixed week caps.

## 2.12.0 (2026-12-10)

- **When a merge is held.** A PR with an approval and green checks that one change request still stops, after a fix was tried, no longer just waits. Settings > Merging > When a merge is held picks what happens: **Always hold** (the default, as before), **Always ask** (a Needs you card), or **AI decides**.
- **AI decides tells small points from major ones.** Once per commit Claude reads the held point. A small one (layout at one screen size, wording, naming, a docs answer that changes little, a follow-up) gets a tracking issue, a comment to the reviewer with the issue link, the change request dismissed with that reason, and a merge pinned to the checked commit. A major one (money, login and permissions, data loss, migrations, security, broken behaviour, a reviewer saying the change is wrong, or any doubt) changes nothing on GitHub.
- **A card with three buttons.** Merge and track runs the small path without judging, Hold hides the card until the next commit, Open PR opens it. Both buttons act only on the commit the card was raised for, and the builder checks approval, checks and threads again before it starts. Never `--admin`.
- **For brain authors:** two new verbs, `hold-merge` and `hold-keep`, each with one PR number (see `docs/state-schema.md`). The combined brain sends them to the builder, and builder logs may now carry `held` jobs.

## 2.11.0 (2026-12-10)

- **Limits in one line.** The Overview no longer shows the "If limits run low" table. Under the limit tiles one line says "Limits fine: every job runs normally", or names which jobs changed and why, for example "Review 5 h is at 97%, resets 04:10, so 2 kinds of job changed: review (critical) uses Sonnet; build (critical) waits for the reset".
- **A warning before a limit runs out.** When your brain sends a pace forecast, the line also warns when a window would run out before it resets: "Primary week is at 89% and resets 13 Dec 10:00. At the recent pace it runs out about today 18:30". It stays quiet when the pace is fine.
- **The steps, in plain words, on Accounts and limits.** The five fallback steps are listed with one sentence each, and the jobs sit under the step they use now. Jobs with the same answer are grouped, with "after this job: Primary 5 h at 32%" instead of a percent of a window.
- **For brain authors: `ladder --json` is documented.** Rows can add `after` and `cause`, and the answer can add `forecasts`, `names` and `steps`. A brain without them hides those parts. See `docs/state-schema.md`. The demo shows a degraded case; `--limits normal` shows the everyday one.

## 2.10.0 (2026-12-10)

- **When CI didn't run: one dropdown, only the boxes you need.** Settings > CI that didn't run is now a dropdown, and only the picked method's own box shows under it, indented. A sentence under the dropdown says what the picked method does.
- **More ways to start CI.** Post a comment, GitHub Actions (re-runs what failed, or starts a named workflow when the commit has no run), call a URL, push an empty commit, close and reopen the PR, or run a command. `rerun` from 2.8 keeps working as GitHub Actions.
- **Run a command, safely.** The command line is set only in the builder's config file. The panel shows it read-only and can never change it: the server, the brain and `settings.json` all refuse it. It runs with no shell and a time limit, and its output goes to the builder log.
- **Its own /check is not a new comment.** A comment that only starts CI (the trigger phrase, or a bare `/check`, `/retest` or `/azp run`) no longer counts as someone asking for work, so it never queues a fix job.
- **Tokens stay out of Settings.** A CI URL can read `{env:PITWALL_...}` environment variables, and a failed call never shows the filled-in URL.
- **For brain authors: dependent and read-only rows.** A settings row can show only for one choice of another row (`showWhen`), show a value it can't change (`readOnly` with `setIn`), use a dropdown (`dropdown`) and explain each choice (`choiceHelp`). See `docs/state-schema.md`.
- **Text boxes on Settings take what they say.** A web address or a comment with spaces is no longer refused by the page's own check, and text boxes are wide enough to read.
- **AGENTS.md** says how to think a Pitwall feature through before building it.

## 2.9.1 (2026-12-10)

- **Dragging works in the desktop app.** The app's file-drop handler took every drag on Windows, so Up next rows could not be dragged there. It is off now; the page handles drags itself.
- **A typed position moves the row at once.** Picks that are waiting (Won't start) now move on the page right away too, not only at the next refresh.

## 2.9.0 (2026-12-10)

- **Reorder long Up next lists in one move.** Drag one of your picks onto another (a line shows where it lands), or type its new position in the box on its row and press Enter. The arrows stay for one-step moves. Builds and reviews both have it, and on a phone the position box does the job.

## 2.8.0 (2026-12-10)

- **CI that didn't run gets started.** When a PR's latest commit has no CI check, the builder starts CI by itself, once per commit, and moves the PR on when the checks pass. Settings > CI that didn't run picks how: post a comment (for example `/check`, `/retest` or `jenkins rebuild`), re-run the commit's GitHub Actions runs, or call a URL. It is off until you pick one. If CI still hasn't started, the wait line says the CI server may be down.
- **Waiting rows link what they wait on.** "PR 2338" or "issue 2677" in an Up next reason is now a link.
- **Settings read what really runs.** A review model is the most a review may use; code reviews never go below Opus, and the help line says which model each kind of review runs on.
- **Settings text boxes take a comment or a web address.** A brain setting with `textKind: "phrase"` takes one line with spaces, and `textKind: "url"` a web address of up to 400 characters (`docs/state-schema.md`, Settings).

## 2.7.0 (2026-12-09)

- **Where it went.** The Accounts and limits page answers "this account is at 70%: what took it?". For every account and provider the brain reports (Claude accounts, Codex, OpenRouter) and each window (5 hours, week), a bar splits the reading by kind of job, and the PRs and issues are ranked by how much they used, with percent and dollars. Your own sessions and anything not logged show as Other, and the parts always add up to the reading.
- **New brain call `usage --json`.** It is asked only while the page is open, at most once a minute, and never slows the main state read. See "Where it went" in `docs/state-schema.md`; a brain without it simply shows no card.

## 2.6.1 (2026-12-09)

- **Do next really goes next.** A PR you pick with Do next now starts in the next free review slot even while it waits out earlier failed runs. Before, the starter reviewer kept it waiting for its retry time or a new push.

## 2.6.0 (2026-12-09)

- **Any agent, not just Claude or Codex.** The Fix buttons come from the brain: each agent it offers (Claude Code, Codex, Gemini CLI, Aider, your own script) gets its own button, and the page asks the question the brain sends before starting it. The `handoff` verb accepts any agent name the brain defines.
- **Pitwall no longer gets stuck on Setup.** On a busy PC the first state read could run past its time limit; the panel took the stopped read for "the brain can't start" and showed Setup. A slow read now keeps the panel, and once the brain answers the page leaves Setup by itself (also after the app reopens).

## 2.5.1 (2026-12-09)

- **Open the pack shows all of it.** A hand-off pack opens whole (up to 600 lines), from the card at the top, and a Codex run that stopped without a report shows its own log.

## 2.5.0 (2026-12-09)

- **Hand a problem to a model.** Every "Needs you" card can get **Fix with Claude**, **Fix with Codex** and **Copy context**. The brain packs the card with its log lines, the code it comes from, the related settings and ground rules (back up first, never post without asking, log every change). Claude opens as a session you can watch on the PC or the phone; Codex works in the background. The card then says when it was sent, with the pack and the session one click away, and Activity records it.
- **Pick the main Fix button** in Settings > Hand-offs. Settings now support a choice row (`type: "choice"`).
- **Copy works on the phone.** Where the browser has no clipboard access (plain http), the text opens selected and is copied from there.
- Fixed: a text setting briefly showed as empty right after you changed it.

## 2.4.1 (2026-12-09)

- **Smaller, current desktop app.** The tray app talks to the panel with ureq 3 and no TLS stack (it only calls `127.0.0.1`), on the latest Tauri CLI, Tauri build and window-state plugin. Release builds use tauri-action v1, checkout v7 and setup-node v7.
- **Dependabot** now opens at most one grouped pull request per ecosystem a week, with major Rust updates kept apart.

## 2.4.0 (2026-12-09)

- **Quick colour switch.** A button under the page list goes Dark, Light, Match system in one click, and remembers the choice. The browser bar colour now matches the theme on load and follows the system when Match system is on.
- **Open-source housekeeping.** Contributing guide, code of conduct, security policy with private reporting, issue and pull request templates, code owners, Dependabot, and this changelog. `main` now only changes through pull requests that pass Check.
- **README.** Badges, install steps for the desktop app, and links to the new guides.

## 2.3.0 (2026-12-09)

- **How it works, in pictures.** The round from issue to merge with the lit step moving through it, who talks to whom, and one card per part: what it does, when it acts, which switch controls it. The "?" next to each heading jumps to its card.
- **Settings you can scan.** A summary of switches on and settings changed, one card per group, two-line On and Off texts, rare settings under More settings, a Reset per setting and **Reset all to defaults** that asks first.
- **Easier to read.** Bigger text, a light theme and Match system (Settings > Look), every colour pair checked against WCAG AA in both themes.
- **For brain authors.** A `defaults` verb and catalog fields `group`, `on`, `off` and `advanced` (see [docs/state-schema.md](docs/state-schema.md)).
- Also: a starter PR reviewer with lanes and delta re-reviews, the combined builder and reviewer brain, a GitHub rate-limit pause in every starter part, one Build queue on the Builder page, decision notes on rows you have to decide, one server with HTTPS for the phone, and job results such as "timed out" read correctly.

## 2.2.0 (2026-12-07)

First public release with installers.

- **Desktop app** for Windows, macOS and Linux: tray icon with a status dot, notifications, start at login, and it starts the bundled server when none is running.
- **Panel:** Needs you counts only what needs you, a not-live banner, a confirm before stopping a review, 44 px phone targets, readable charts and home-screen app tags.
- **Server:** runs on a fresh machine and on macOS and Linux, blocks framing, serves the home-screen icons and pushes only changes.
- **Builder:** a Setup page (tool checks, project form, dry run, turn on), issue sync with an Okay step before any comment, trusted authors only, and no second job in one checkout.
- **Core:** a generic usage meter and model router.


### PR follow-up and review-base health

Open PRs have their own read-only view, separate from the issue queue. Review and CI hints do not certify merge readiness. Review-base recovery can show as waiting for a retry rather than two identical active failure cards.
