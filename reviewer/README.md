# The reviewer

Everything the reviewer can do, and every setting. To install it, follow the [setup guide](../docs/setup.md).

`tick.mjs` runs every 5 minutes. It lists the open pull requests, starts reviews and posts the finished ones. `node reviewer/tick.mjs --plan` shows what it would do and starts nothing.

## Review format

Reviews are written for the PR author's coding agent (Claude Code or Codex), so each point can be fixed with no guessing. The first line is `VERDICT: LOOKS_GOOD|CONCERNS|BLOCKERS`. Each task gives a `Problem:` in plain words, the file and line, the exact `Now:` and `New:` text or a `Do:` action, a `Why:` that quotes the rule, and a `Done when:` check an agent can run. `F` tasks must be fixed before the merge, `S` tasks are optional. A pattern lists every place it occurs in the same task. The second look answers in the same shape and is merged into the one list: the same file and line becomes one task with the stricter severity and "(both reviewers)", new ones get the next numbers. The posted review shows people the author's name, the counts, how many earlier points are fixed, and each problem in plain words; the exact edits sit in a fold for the author's agent. An approval is one line, with optional points folded. A re-review keeps the earlier numbers. When an older open PR already takes the same document version, the newer PR gets an optional point about it. The whole review stays under about 40 lines.

- **Re-reviews read only the PR's own change.** When a push also merges the main branch, what came in with it is left out (`owndiff.mjs`). The panel shows how many files were left out. Without a local checkout, or when git fails, GitHub's compare is used.
- **An earlier point keeps its ID.** A second look that repeats an earlier point joins it instead of adding a new one.
- **The author's answers are read in full** from `answers.md`, as claims to check. Other people's comments stay shortened.
- **A point can wait on another PR** with the line `Waits on: #1445`. It is never a change request and does not hold the approval. The review still names the PR it waits on.
- **Only optional points approve the PR**, unless `approveOptional` is off. What was not read is still listed under Not checked.
- **A missing test is optional** when the rule or the code is already right. The reviewer marks such a point with `Tests only: yes`, and Hever makes it optional, unless `testsOptional` is off. A test that is wrong still holds the merge.
- **You can approve a PR yourself** from Hever: open it under Reviewed, or use Approve on a waiting PR. It approves the exact commit shown, and refuses when a newer one was pushed. A new push withdraws it, like any Hever approval.

## Safety

- **Trusted authors only.** Only PRs opened by a login in `trustedAuthors` are reviewed. The list is empty by default, so nothing is reviewed until you fill it. A diff from a stranger is text that tries to steer a model.
- **Read-only review.** The Claude runner gets only `Read`, `Grep` and `Glob`, with no shell, network tool or `gh`. Configure equivalent read-only permissions for other providers in their local command. The tick fetches the diff and does any posting itself. The prompt says the diff and title are data, not orders; a tool declaration is not a sandbox.
- **Hooks off for Claude.** Its headless runs use a settings file with `disableAllHooks`, so editor hooks do not fire. Configure other CLIs' unattended behavior locally.
- **Newer commits.** A finished review is posted only when its commit is still the newest one, checked when posting starts and again right before it is sent. When a newer commit has arrived, nothing is posted: the PR is reviewed again, and an old point stays only if the new code still has it.
- **Usage limits.** When a model or provider reaches its usage limit, the reset time it gives is recorded (`limitResets` in `state.json`) and it is tried again 5 minutes after that reset. The Providers and Reviews pages show both times. With no reset time given, it is tried again after about 30 minutes.
- **Hard limits.** Every run has a time limit per lane, and is killed after 15 minutes of silence (no output at all). A failed run retries after 15, 30, then 60 minutes, and stops after 4 failures on one push until the PR changes.
- **A throwaway checkout.** With `checkouts` set, the reviewer fetches the PR head into that clone and switches to it. Do not point it at a clone you work in. Without it the model sees only the diff.
- Nothing runs against a repo you did not list.

## What each saving does

| Saving | In plain English |
| --- | --- |
| **Lanes** | Each PR is sorted by the files it touches and its size: `words` (docs only), `light` (small code), `screens` (UI files), `critical` (risky paths such as auth or migrations, or a very big change). The cheap model does the easy ones and the strong model the hard ones. You set the path patterns and the size limits. |
| **Model per lane** | Either the legacy table in `models`, or with `"router": true` the [shared router](../core/README.md) picks an eligible provider and model using tiers, tools and capacity. Critical reviews have a tier 4 floor; screen reviews also require `pen`. |
| **A fixed prompt, then the run** | `prompts/review.md` is identical on every run and comes first, so a provider with prompt caching can reuse it. Everything that changes (PR, lane, diff path) goes last, under "## This run". |
| **Re-reviews read only what changed** | After the first review, a new push is reviewed from the diff since the head it last reviewed, not the whole PR again. If GitHub cannot compare (a force push), it falls back to the whole PR. A push that changes nothing costs nothing. |
| **Huge PRs get a lighter pass** | Past `hugeLines` changed lines, only the riskiest files (risky paths, then UI files, then the biggest changes, up to `hugeFiles`) go into the diff, and the review says the rest was not read. Lockfiles and generated files are never counted. |
| **Codex second look (off)** | Optional and read-only. An eligible lane, including critical, gets a separate Codex look under the weekly cap when Claude is primary. Unknown/exhausted capacity or an external primary skips it without blocking the primary review. `alwaysLanes` makes a lane eligible, not exempt from caps. The usage reading comes from saved sessions; it does not make an extra model call. |
| **PR map (off)** | A free NVIDIA model writes a short map of the diff in the background, through the `opencode` CLI and the NVIDIA login already set up. It runs in an empty folder with no checkout and gets only the diff. The reviewer reads the map only if it is already there, never waits for it, and never quotes it. |
| **Time and silence limits** | A runaway run cannot burn tokens for hours. |

## Settings

These go in `~/.hever/reviewer.config.json`. Changes you make on the dashboard are saved in `~/.hever/reviewer/settings.json` and win over the file.

| Key | What it does |
| --- | --- |
| `repos`, `trustedAuthors` | Required. `owner/name` list, and the logins whose PRs may be reviewed. |
| `skipLabels` | A PR with one of these labels is skipped (default `no-review`). Drafts are always skipped. |
| `checkouts` | `{ "owner/name": "path" }`, a throwaway clone per repo. Optional. One review per clone at a time. |
| `post` | `false` (default) writes `review.md` only. `true` posts it. Only a real `true` counts. |
| `approve`, `requestChanges` | `false` by default. `true` lets a posted review approve the PR, or request changes when it finds a blocker. |
| `approveOptional`, `testsOptional` | `true` by default. Optional points, and points that only ask for a missing test, do not hold the approval. |
| `withdrawOnPush` | `true` by default. A new push withdraws Hever's older approvals and change requests. |
| `ownPrs` | `false` by default. `true` also reviews the PRs you opened. GitHub never lets you approve your own. |
| `manualOnly` | `false` by default. `true` reviews only the PRs you queue. |
| `bothLooks` | `true` posts a review only when a second tool has looked too. The example file sets `false`, so one tool is enough. |
| `cooldown` | `enabled`, `minutes`: wait until a PR has had no push for this long. |
| `code` | `enabled`, `path`, `branch`: a read-only copy of your code to check names against. |
| `maxParallel` | Reviews at once (default 2). |
| `dataDir` | State, log, settings and `runs/`. Default `~/.hever/reviewer`. A relative path is relative to the config file. `~` is your home folder. |
| `claudeCommand` | How `claude` is started. A full path works too. |
| `router`, `models` | Use shared provider routing, or the legacy lane-to-Claude-model table when routing is off. |
| `triage` | `wordsPaths`, `screensPaths`, `criticalPaths`, `ignorePaths` (glob lists: `**` any folders, `*` inside one folder), `criticalMinLines`, `hugeLines`, `hugeFiles`. |
| `caps` | `minutes` per lane, `silenceMinutes`, `quietDeadMinutes` (no heartbeat for this long: the run is ended, default 10), `startsPer24h`. |
| `codex` | `enabled`, `weekCap` (percent), `lanes`, `words` (docs-only PRs too), `alwaysLanes`, `command`, `model`, `models` and `efforts` per lane, `effort`, `minutes`. |
| `fallback` | Off by default. `enabled`: when Claude is over `caps.weekPct` or its 5 h is at `claudeFivePct` (95), the review runs on the first of `providers` (default `["codex"]`, read-only `cli` providers from the route config) that has room, instead of waiting. A provider's lane model comes from `models.<id>.<lane>`, then `codex.models` for Codex, then its first review model. A provider is skipped when its week reaches `weekCap` (90) or its 5 h reaches `fivePct` (95), set per provider under `caps.<id>`. Usage is read for `codex` from its session files and for `agy` (Antigravity) from `agy usage --json`; any other provider has no reading and is skipped. Providers in `noShell` (default `["agy"]`) are told to read files with their file tools, because a headless run cannot approve a shell command. Fallback reviews get no second look and post as comments unless `approve` is true. |
| `prmap` | `enabled`, `via` (`opencode`), `command` (the `opencode` CLI), `model` (default `nvidia/nvidia/nemotron-3-ultra-550b-a55b`), `maxDiffChars`. |

## Choosing the AI tool

- With `"router": false` (the default), Claude reviews with the model in `models`. **Models › Review order** and **Fall back when Claude is full** bring in the other tools.
- With `"router": true`, the [shared router](../core/README.md) picks a tool and model for each review.
- The tools come from `~/.hever/route.config.json`. The dashboard can pick only what that file lists.
- A tool must start its answer with `VERDICT:`, or write `primary.md` in the run folder.

## GitHub limits

A used-up GitHub rate limit pauses the whole tick: the shared pause (`core/ghlimit.mjs`) is recorded, one line is logged, state is saved and the tick exits. This holds for the PR list, the file list and the diff reads too, so a limit is never turned into a skipped PR. A finished review that cannot be posted because of the limit waits and is posted once the limit refills.

## Files

| File | What it is |
| --- | --- |
| `tick.mjs` | One scheduler tick: finish runs, list PRs, pick lane and model, start runs. |
| `runner.mjs` | Runs the selected provider and any optional second look with the time and silence limits. |
| `triage.mjs`, `plan.mjs`, `prompt.mjs` | The decisions and the prompt, as pure functions. |
| `codexmeter.mjs`, `prmap.mjs` | The Codex week reading and the PR map worker. |
| `brain.mjs`, `common.mjs` | Answers the dashboard; config and helpers. |
| `prompts/` | `review.md` (fixed) and `second-look.md`. Edit them to taste, and keep them fixed. |
| `selftest.mjs` | `node reviewer/selftest.mjs`: checks lanes, re-reviews, the Codex cap, when the PR map runs, prompt order and the dry-run default on fixtures. It calls no GitHub, Claude, Codex or NVIDIA. |
