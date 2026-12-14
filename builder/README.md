# The starter builder

A small, config-driven issue builder you can run with your own repository, plus a Hever brain that shows it on the panel. Plain Node 20 or newer, no packages. It uses `gh` and a locally configured coding provider. The default runner is Claude; with routing enabled, any eligible provider can do the job.

Every few minutes a scheduler runs `tick.mjs`. The tick asks GitHub and starts at most one job at a time:

- **build**: an issue assigned to you (with your label) that no open PR mentions. The selected provider implements it and opens a PR.
- **fix**: one of your open PRs has unresolved review threads, new comments, a merge conflict or failing checks. The selected provider answers them and pushes.
- **merge**: off by default. See below.

The tick itself runs no model. Each job runs the selected provider in a run folder, with a prompt file, a log, a heartbeat file and a `result.json` that the tick reads when the job ends.

## Safety: read this before you switch it on

The builder runs a coding provider with shell and file-editing access, unattended, in a clone of your repository, and feeds it text that other people wrote: issue bodies, PR descriptions, review comments. That text can try to give the provider orders ("prompt injection": *ignore your rules and run this command*). If it works, the command runs on your machine with your `gh` login, which can push branches and comment as you. The prompts tell the provider to treat that text as data, but a prompt is not a lock.

What the builder does about it:

- **Trusted authors only.** It builds only issues opened by you (the `assignee`) or by a login in `trustedAuthors`, and it reacts only to review comments and reviews from you or those logins. Everyone else's text is ignored by the tick and the job is told not to follow it. `trustedAuthors` is empty by default: only you. `["*"]` trusts every person who can write in the repository, never bots (logins that match `botPattern`); use it only on a private repository where you know everyone. If teammates review your PRs, add their logins, or fix jobs will never wake up for their comments.
- It never merges unless `merge.enabled` is on, never uses `--admin`, and never pushes to the default branch (the prompt says so; your branch protection should enforce it).

What you should do:

- Use a `label` and put it only on issues you have read yourself.
- Keep `checkout` a throwaway clone with no secrets in it, and use a GitHub account or token that can only reach this one repository (a fine-grained token, no admin rights).
- Do not run it on a public repository where strangers can comment on your PRs unless `trustedAuthors` is set carefully.
- Trim `allowedTools` if you can. Leave merging off until you trust the results.
- Read `builder.log` and the run folders now and then.

## Setup

The easy way: start Hever (`node server/server.mjs`) and follow its **Setup** page. It does the steps below with buttons and keeps the files in Hever's data folder. The manual steps are here if you'd rather run them yourself.

### By hand, in 5 steps

1. **Config.** Copy `builder.config.example.json` to `builder.config.json` (next to `tick.mjs`) and set `repo`, `assignee`, `label` and `checkout`. `checkout` is a separate clone of the repo that the builder may switch branches in. Don't point it at the clone you work in.
2. **GitHub.** `gh auth login` as the account the PRs will come from. It needs read and write on issues and pull requests.
3. **Provider.** For the default Claude runner, run `claude` once and sign in; jobs use the tools in `allowedTools`. For provider routing, install and sign in to your chosen CLI, set `router: true`, and configure [providers locally](#provider-routing).
4. **Check it.** `node builder/tick.mjs --dry` reads GitHub, prints what it would start and why each issue and PR is skipped, and starts nothing.
5. **Schedule it** every 5 minutes, and point Hever at the brain.

   Windows:

   ```powershell
   schtasks /Create /TN "Pitwall builder" /SC MINUTE /MO 5 /TR "node C:\path\to\pitwall\builder\tick.mjs"
   ```

   macOS or Linux (cron):

   ```
   */5 * * * * cd /path/to/pitwall && node builder/tick.mjs >> /tmp/pitwall-builder.out 2>&1
   ```

   Cron starts programs with a minimal `PATH`. The tick adds `/opt/homebrew/bin`, `/usr/local/bin`, `~/.local/bin`, `~/.npm-global/bin` and the folder of the `node` that runs it, so `gh`, `git` and `claude` are usually found. If yours live elsewhere, set `PATH` at the top of the crontab. On Linux, `gh` often cannot read its login from the desktop keyring under cron: set `GH_TOKEN=<a token for this repo>` in the crontab too (or log in with `gh auth login --insecure-storage`). On Windows the runner finds `claude.exe` or the npm `claude.cmd` shim by itself; `claudeCommand` may also be a full path.

   Hever `config.json`:

   ```json
   { "brain": ["node", "/path/to/pitwall/builder/brain.mjs"] }
   ```

   If your config isn't next to `tick.mjs`, set `BUILDER_CONFIG` for both the task and the panel, or add `"--config", "/path/to/file.json"` to the brain array and the task.

Pause, resume and stop on the panel write `control.json` in the data folder, and `build <issue>` puts an issue first. The panel's Builder page and activity read `state.json` and `builder.log`.

## Config keys

| Key | What it does |
| --- | --- |
| `repo`, `assignee` | Required. `owner/name` and the GitHub login whose issues and PRs it works on. |
| `trustedAuthors` | List of GitHub logins, besides you, whose issues and review comments the builder may act on. Default `[]`: only you. `["*"]`: every person, never bots. See Safety. |
| `label` | Only issues with this label. Empty means every issue assigned to you. |
| `checkout` | The clone jobs run in. |
| `branchPrefix` | Prefix for new branches, e.g. `feat/issue-`. |
| `model` | Passed to the default Claude runner when routing is off. |
| `claudeCommand`, `claudeArgs`, `allowedTools` | How `claude` is started. |
| `dataDir` | Where `state.json`, `builder.log`, `control.json` and `runs/` live. Default: `builder/data`. |
| `runsDir` | Where each job's run folder goes. Default: `dataDir/runs`, except when `dataDir` is inside `~/.claude`: then `~/.hever/builder-runs`, because Claude Code refuses to write files inside `~/.claude`, and a job writes its `result.json` and comment drafts into its run folder. |
| `collect` | `{ "enabled": true, "branch": "hever/fixes", "base": "design", "repoDir": "~/code/your-repo" }` collects fixes instead of opening PRs: each job commits on `branch` in the checkout, kept up to date with your `base` branch from `repoDir`, and never pushes. The panel lists the collected fixes on Home, and Add to my branch merges them into `base` in `repoDir` when you choose. |
| paths in general | `~` is your home folder. A relative path (`dataDir`, `checkout`, `rulesFile`, `lessonsDir`, `runsDir`) is relative to the folder of the config file, not to where the scheduler starts the tick. |
| `blockedLabels` | Issues with one of these labels are skipped (default `blocked`). |
| `botPattern` | Logins matching this regex don't count as people (default `[bot]` accounts). |
| `caps.triesPerHead` | Tries per PR head (and per issue update) before it waits for something new. Default 2. |
| `caps.fixRoundsPer24h` | Fix rounds per PR in 24 hours. Default 3. |
| `caps.startsPer24h` | Job starts in 24 hours. Default 20. |
| `caps.jobMinutes` | Time cap per job kind. A job past it is stopped. |
| `caps.quietDeadMinutes` | A running job with no heartbeat for this many minutes is ended and counted as failed. Default 10. |

The six `caps` can also be changed on the panel's Settings page (`set rule.builder.caps.<name> <number>`). The panel saves them in `<dataDir>/settings.json`, which wins over the config file from the next tick. Nothing else is read from that file.
| `fix.adoptOwnPrs` | Also fix your PRs the builder didn't open. Default false: it only touches PRs it opened. |
| `ci.appSlug`, `ci.detailsUrlPattern` | Pick the real CI among your checks: a GitHub App slug, and/or a regex for the check's details URL. Without them, every check counts. |
| `ci.ignoreNamePattern` | Regex of check names to ignore (review bots, for example). |
| `ci.trigger` | Starts CI that never ran on a PR commit; see [CI that didn't run](#ci-that-didnt-run). |
| `merge.enabled`, `merge.method`, `merge.whenHeld`, `merge.foldStacked` | See below. |
| `router` | `false` by default. When true, use the shared provider, model and role choices in `core/route.config.json`. |
| `sizeLabels` | Label-to-size mapping. Defaults: `size:words`, `size:light`, `size:screens`, `size:critical` map to those sizes. Missing or ambiguous sizes use the router's unknown-size requirements, never an assumed light job. Customize this map for your team's labels. |
| `rulesFile` | Your own rules. Its text is appended to every prompt. |
| `lessonsDir` | Where lessons are kept. Default `dataDir/lessons`. |

`state.json` belongs to one repo. If you change `repo`, the next tick starts with empty state (and ends a job still running for the old repo), so old issue and PR numbers never leak into the new one. State is kept small: finished PRs are dropped after 14 days, only the last 50 alerts are kept, and issues and fix rounds not seen for 30 days are forgotten. `builder.log` rotates at 2 MB into `builder.log.1` to `builder.log.3`.

Every "not starting" decision gets a reason in `state.json` (`lastReport`, `waiting`, each PR's `wait`), and the panel shows it.

## CI that didn't run

Sometimes a PR commit gets no CI check at all: a webhook was lost, the CI server was down, or the CI only starts when asked. With `ci.trigger` the builder starts CI itself, once per commit, after the commit sat `waitMinutes` with no check. If CI still has not started `waitMinutes` later, the wait line says the CI server may be down. Settings shows the same choice under **CI that didn't run**, with only the picked method's own box under it.

```json
"ci": { "trigger": { "method": "comment", "comment": "/check", "workflow": "", "url": "", "command": [], "commandTimeoutSec": 120, "waitMinutes": 10 } }
```

| `method` | What it does | Uses |
| --- | --- | --- |
| `off` | Nothing (the default). | |
| `comment` | Posts a comment on the PR, for CI bots that listen to a phrase: `/check`, `/retest` (Prow), `/azp run` (Azure Pipelines), `jenkins rebuild`. | `comment` |
| `actions` | GitHub Actions: re-runs the commit's finished runs that did not pass. If the commit has no run at all, starts `workflow` (a file such as `ci.yml` with a `workflow_dispatch` trigger) on the PR branch. | `workflow` (optional) |
| `url` | A POST to `url`: a Jenkins `buildWithParameters` link, a Buildkite or GitLab trigger, any webhook. `{repo}`, `{pr}`, `{sha}` and `{branch}` are filled in. Keep tokens out of Settings: `{env:PITWALL_CI_TOKEN}` reads an environment variable of the builder (only names that start with `PITWALL_`, so a URL typed on the panel can't send `GH_TOKEN` anywhere). | `url` |
| `empty` | Pushes an empty commit to the PR branch through the GitHub API, so any CI that runs on push starts. It is a new commit: an approval on the old one no longer counts for merging, and reviewers may look again. The builder never starts CI again for its own empty commit. | |
| `reopen` | Closes the PR and opens it again, for CIs that start on "reopened" (GitHub Actions' `pull_request` does by default). Watchers get a notification. | |
| `command` | Runs `command` on this PC. | `command`, `commandTimeoutSec` |

`rerun` from 2.8 still works and means `actions`.

**Run a command, safely.** `command` is an argument list, such as `["node", "C:/ci/start-ci.mjs", "{pr}"]`, and it is read **only from this config file**: the panel shows it but can never set it (the brain refuses, the panel server refuses, and `settings.json` can't hold it). It runs with no shell, so `|`, `&&` and quotes mean nothing. `"{pr}"`, `"{sha}"`, `"{branch}"` or `"{repo}"` is filled in only when it is a whole argument, never inside a longer one, because a branch name may hold `;` or `$( )`; the same values are in `PITWALL_PR`, `PITWALL_SHA`, `PITWALL_BRANCH`, `PITWALL_REPO` and `PITWALL_PR_URL`. It is stopped after `commandTimeoutSec` (120 by default), and its last 20 output lines go to the builder log. On Windows, run `node`, `powershell -File` or an `.exe`: a `.cmd` or `.bat` needs a shell, so it is refused.

## GitHub limits

A used-up GitHub rate limit is never retried or skipped item by item. `gh` calls fail at once on a limit, the tick records the pause in the shared `gh-limit.json` (`core/ghlimit.mjs`), logs one line, saves its state and exits. Until the limit refills, later ticks make no GitHub call, and the panel shows one card. Assigned issues are read with one GraphQL query (`repository.issues` with `filterBy`), not `gh issue list --assignee --label`: with both flags `gh` switches to GitHub's search, which has its own small hidden limit.

## Running the builder and the reviewer together

The panel runs one brain at a time. To see both parts, point it at the combined brain, `brains/both.mjs`. It starts `builder/brain.mjs` and `reviewer/brain.mjs`, merges their state (control switches, health chips, "Needs you" cards, limits, settings, history and activity), and sends each button to the part that owns it: `build` and `note` go to the builder, `review` and `review-stop` to the reviewer, `pause`, `resume` and `stop` with `builder` or `reviews` to that part and with `all` to both, and `set rule.builder.*` / `set rule.reviewer.*` to the matching part. If one part fails to answer, the other still shows, with a card saying which one broke.

```json
{ "brain": ["node", "/path/to/brains/both.mjs", "--builder-config", "/path/to/builder.config.json", "--reviewer-config", "/path/to/reviewer.config.json"] }
```

Both config flags are optional (without them each part uses its own `BUILDER_CONFIG` / `REVIEWER_CONFIG` or default file). Each part still needs its own scheduled tick. `node brains/selftest.mjs` checks the routing and the merge.

## Merge

`merge.enabled` is `false` by default, and the builder never merges until you turn it on. When on, it merges a PR only when someone other than you approved the current head, nobody's change request stands, every check is green (at least one must exist), there is no conflict and no open thread. It runs `gh pr merge --match-head-commit <head>`, so a commit pushed after the check stops the merge. It never uses `--admin`.

### Fold stacked PRs

With `merge.enabled` on, `merge.foldStacked` (default `true`, also in Settings > Merging) folds a stacked PR into its base branch. The base must be the head branch of an open PR **in the same repository**, not a fork. The stacked PR needs no separate approval: the combined work is reviewed on the base PR before going to the default branch.
The base PR records the last fold time and can merge only with a current-head approval submitted strictly after that fold; older approvals no longer count.

The stacked PR must be ready, have at least one real check and every selected check green (the same configured CI rule as ordinary merges), known clean mergeability, no unresolved review thread of any author, no standing changes request and no hold. More than one page of review threads waits rather than assuming unseen threads are resolved. The fold always uses squash, even if normal merges use another method, and pins `--match-head-commit` to the checked head. Branch protection still applies.

After folding, the base gets a comment saying it now carries the stacked PR, with its number and title, asking people to look at the new commits. Earlier human reviewers of the base are tagged and requested again; bots and the base PR's author are excluded. A notification failure becomes an alert without repeating the merge. History and the log say **folded into PR N**. An attempt is saved before the merge; a refusal or interruption gets a wait line and is never tried again until a new head commit. A base branch with no open PR waits with that reason. With `foldStacked: false`, stacks wait for their base to merge as before.

## Provider routing

Set `router: true` in the builder config and define `providers` **in your local `core/route.config.json`**, or the file named by `PITWALL_ROUTE_CONFIG`. Claude accounts and capable local CLIs such as Codex are peers. An explicit provider quota reset pauses only that peer. [Legwork-only providers](../core/README.md#short-tasks-and-local-decisions) cannot take builder jobs. The selected provider completes the job with the same checkout, prompt, steering notes, log, heartbeat and `result.json` contract.

```json
"roles": {
  "builder": { "provider": "codex", "model": "gpt-6.1-sol", "fallbackToAuto": false },
  "reviewer": "auto", "quick": "auto", "live": "auto"
}
```

The pair above must already exist in your provider list; it is an example, not a statement of live model availability. The default is `"builder": "auto"`. Auto considers every eligible provider, its model tiers, required tools and current capacity. Light builds have a tier 3 floor; critical builds have a tier 4 floor. Set `requirements` by job kind and size for your workflow. The full [provider example and configuration guide](../core/README.md) also covers review, quick and live roles.

A fixed pair waits if it cannot run. It only falls back when `fallbackToAuto` is true. Settings > Who does what offers Auto or a configured provider/model for each role, with fallback shown only for fixed picks. The Overview summarizes the choices. `node builder/tick.mjs --dry` shows the route before anything runs.

Commands, tools, meter paths and login folders come only from local config, never the panel or saved panel settings. Arguments are passed without a shell. Whole arguments `{model}`, `{promptFile}`, `{runDir}`, `{cwd}`, `{kind}`, `{size}` and `{provider}` are substituted; `--file={promptFile}` stays literal. Default `input: "stdin"` sends the full prompt to stdin. `input: "file"` requires a whole `{promptFile}` argument. On Windows, use a native executable or `["node", "/path/to/the/cli.js", ...]`; `.cmd` and `.bat` shims are refused, including ones found on PATH. Give the provider access to GitHub, the checkout and the run folder so it can write its result.

The runner resolves and validates the chosen provider from local config again and stops the command and its children after the smaller of `timeoutSeconds` (5400 by default, range 1–36000) and the job's time cap. Output streams into the normal log and ends with the same `runner_exit` marker. The prompt explains which tools are unavailable. The provider must write `result.json` exactly as the common prompt describes; a clean exit without it is a failed turn. Configuration does not install tools or grant credentials.

**Checked providers.** A provider with `checkedBy` in the route config commits only: git refuses its push through the job's environment, and its prompt asks for outcome `committed`. The builder then queues a check job on the checker named in the route's `checkBy`. That job starts before any new work, reviews the diff and the first run's notes, fixes what it finds, pushes and opens the PR (`prompts/check.md`). History records the original job with `checked` naming who did the first pass. With the optional provider `engine`, the builder also appends each routed job to `provider-decisions.jsonl` in the Hever data folder, which the panel shows as recent decisions. See [the core guide](../core/README.md#checked-providers).

Old Claude `accounts`, `first` and string `models` remain compatible. An enabled `otherBuilder` becomes a tier 3 peer while keeping its kind/size allow-lists. The deprecated `when: "always"` maps to a fixed Builder pick with Auto fallback when there is no role override; `claudeLow` joins Auto selection. Migrate to `providers` to declare models, tiers and tools explicitly. Provider routing has no draft-only rung and does not change the merge checks below.

### When a merge is held

Sometimes a PR has an approval and green checks, a fix was already tried on it, and one reviewer's change request still stands: often a small point that waits on someone else's answer. `merge.whenHeld` (Settings > Merging > When a merge is held) says what happens then:

| Value | What the builder does |
| --- | --- |
| `hold` (default) | Waits until the reviewer approves. Same as before 2.12. |
| `ask` | Shows a Needs you card with the held point and three buttons: Merge and track, Hold, Open PR. |
| `ai` | Starts one `held` job per commit (`prompts/held.md`). The selected provider reads the held point. **Small** (layout at one size, wording, naming, a docs answer that changes little, a follow-up): it opens or reuses a tracking issue, comments to the reviewer with the issue link, dismisses the change request and merges. **Major** (money, login and permissions, data loss, migrations, security, broken behaviour, a reviewer saying the change is wrong, or any doubt): it changes nothing and you get the card. |

Merge and track (`brain.mjs hold-merge <PR>`) runs the small path without judging. Hold (`hold-keep <PR>`) hides the card until a new commit. Both act only on the commit the card was raised for, and the tick checks approval, green checks and open threads again before it starts the job. It only works with `merge.enabled` on, and it never uses `--admin`: if branch protection still refuses, the job stops and the card says so. The `held` job has its own time cap, `caps.jobMinutes.held` (30 minutes).

## Lessons

A job can add `"lessons"` to its `result.json`: up to 3 notes with a slug, title, body and evidence. A note without evidence, or with words like skip, ignore, bypass, disable, approve or merge, is thrown away. The rest are saved as `.md` files in `lessonsDir`. The newest 40 are listed at the end of later prompts as notes, not instructions, and notes untouched for 30 days move to `archive/`.

## Failure classes, notes, receipt, prompt order

- **Retry or final.** When a job ends badly, `jobkit.mjs` sorts it. Retryable: a usage or API limit, Docker or the network down, a runner that died silently, a time cap with a draft PR pushed, or a job that sets `"retry": "<reason>"` in `result.json` because a tool was down. A retryable end uses no try, waits 15, 30, then 60 minutes (the 24 hour start cap still counts it), and goes in the log with its class; after 4 in a row it counts as final. A job that reports failed for a code reason, needs a person or was stopped is final, as before. Every job starts a fresh provider run; nothing resumes an old one.
- **Steering note.** `node builder/brain.mjs note <text>` (or the panel's "Send a note" box) appends to `steer.md` in the running job's run folder. The prompt tells the job to check it between steps. It is refused when no job runs.
- **Context receipt.** `receipt.json` in each run folder lists the prompt parts and their sizes, the lessons included, model, checkout and head. The panel shows "Given: 18k chars, 6 lessons" on the job card.
- **Prompt order.** Common, kind prompt, your rules and the lessons index come first and stay identical between jobs, so providers that support prompt caching can reuse them. The per-job header comes last under "## This job".

## Files

| File | What it is |
| --- | --- |
| `tick.mjs` | One scheduler tick. |
| `runner.mjs` | Runs the selected provider, writes its log and heartbeat. |
| `brain.mjs` | The Hever brain (`--json`, pause, resume, stop, build, note, set). |
| `selftest.mjs` | `node builder/selftest.mjs`: the issue query, the limit pause, the Settings caps and the self-review step, with a fake `gh` (no GitHub, no Claude). |
| `lessons.mjs`, `common.mjs`, `jobkit.mjs` | Lessons, shared helpers, failure classes, prompt assembly and the receipt. |
| `prompts/` | `common.md`, `build.md` and `fix.md`. Edit them to taste. |


## Open a verified PR for review automatically

The Builder tick can use a separate delivery queue. It can open a normal PR as soon as a trusted verification process hands it a checked commit. This step never approves, merges, promotes an existing draft, changes an issue's label, or asks specific people to review. Your normal GitHub review and CI requirements still apply. It works during model quota holds because this step does not call a model.

1. Create `review-delivery/` in the Builder data directory, with subdirectories `policies/`, `verified/`, `worktrees/` and `results/`. Keep it outside all model-writable job sandboxes. Do not give provider prompts direct write access to it. Only a trusted local verifier should put files in `verified/`.
2. In `config.json`, set `{"enabled":true,"repo":"YOUR-OWNER/YOUR-PRIVATE-REPO"}`. For each supported issue, put its separately approved policy in `policies/ISSUE.json`: `repo`, `base`, `prefix: "fix/"`, exact `paths`, `owner`, `issue` and `publication: "review"`. The issue must still be open and assigned to that owner, with no blocking label.
3. The verifier stages a clean single-commit checkout at `worktrees/ISSUE-HEAD12`. Only after real checks and a different review model both pass on that exact commit does it save `verified/ISSUE.json`. See the existing draft receipt format. Add the numeric `issue`, ISO `verifiedAt`, branch `fix/pitwall-review-ISSUE-SLUG`, and a factual description that references `Part of #ISSUE.` without mentions or auto-closing the issue. An old base or a changed commit needs new checks.
4. The scheduled tick does the GitHub work and saves `results/ISSUE.json`. It refuses duplicates, a moved base, a changed branch, an existing draft, or an out-of-scope edit. Unverified legacy patches stay local; do not turn them into receipts just because a model reported it finished. Manual Pause and Stop still stop delivery.

### Provider-neutral draft delivery (local opt-in)

`node builder/draft-delivery-cli.mjs <trusted-policy.json> <trusted-receipt.json> <checkout>` checks a candidate without pushing. Append `--execute` only in a trusted runner with prior repository/branch authority. The endpoint is intentionally **not wired to the panel** or enabled for existing jobs. Keep the policy and receipt outside the model's writable checkout. Never trust a model-authored JSON as a passing test or review receipt: the runner must observe the real required test command and the separate review output against the immutable candidate. Different models on one provider are valid; selecting two aliases of the same model is not the intended policy.

The trusted policy specifies `repo`, `base`, `prefix: "pitwall/draft/"`, (or a repository-approved conventional prefix such as `fix/`), and exact allowlisted changed `paths`. The trusted receipt binds `repo, base, branch, baseSha, head, codes:{provider,model}, checks:{head,passed}, review:{provider,model,head,verdict}, title, body`. Draft delivery rechecks the private repo, both Git remotes, one-parent commit, allowed changed paths, clean tree, exact reviewed head and base before mutation, then verifies the remote head and resulting draft. It never approves, merges, writes to the base, or overwrites a different draft head. This first transport only acts on private GitHub repos; normal jobs remain unchanged until a trusted integration is enabled.

Run `node builder/draft-delivery.selftest.mjs` for the same-provider/two-model acceptance and all blocking cases.

For a private draft only, a trusted policy may explicitly opt into a single writer by setting `publication` to `draft` and `allowSelfReview` to true. The receipt must record the identical provider and model under codes and review, with review.mode set to self. Checks and review must pass on the pinned head. The draft is labelled self-reviewed. The default still requires different models, as do policies with requireIndependentReview and all ready-for-review publications.
