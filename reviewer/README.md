# The starter reviewer

A small, config-driven pull request reviewer you can run on your own repository, plus a Pitwall brain that shows it on the panel. Plain Node 20 or newer, no packages. It uses `gh` and a locally configured provider. Claude is the default runner; with routing enabled, any eligible provider can be the reviewer.

It is built around one idea: **a review should cost as few tokens as it can without getting worse.** Every saving below is a setting you can read, change or turn off.

## Try it without risk

It is a **dry run until you say otherwise**. A finished review is written to a file in the run folder, and nothing is posted to GitHub until `"post": true`.

1. Copy `reviewer.config.example.json` to `reviewer.config.json` (next to `tick.mjs`). Set `repos`, `trustedAuthors` and `dataDir`. `checkouts` is optional.
2. `gh auth login`, and sign in to your provider. For the default runner, sign in once with `claude`; for peers, enable `router` and follow [Provider routing](#provider-routing).
3. `node reviewer/tick.mjs --plan` reads GitHub, prints which PRs it would review (lane, model, whether the optional second look and PR map take part) and why it skips the others. It starts nothing and writes nothing.
4. `node reviewer/tick.mjs` starts the reviews. Read `<dataDir>/runs/<run>/review.md`. The selected provider receives the prompt and any context its configured tools read; the tick does not post the review yet.
5. When you like what it writes, set `"post": true`. It then posts a plain comment. It never approves and never requests changes.
6. Schedule it every 5 minutes, the same way as the builder (see [builder/README.md](../builder/README.md), step 5), with `node reviewer/tick.mjs`.

To show it on the panel, set `"brain": ["node", "/path/to/pitwall/reviewer/brain.mjs"]` in Pitwall's `config.json`. The panel runs one brain at a time: use this one, or the builder's, or a small wrapper of your own that merges the two JSON outputs.

## Safety

- **Trusted authors only.** Only PRs opened by a login in `trustedAuthors` are reviewed. The list is empty by default, so nothing is reviewed until you fill it. A diff from a stranger is text that tries to steer a model.
- **Read-only review.** The Claude runner gets only `Read`, `Grep` and `Glob`, with no shell, network tool or `gh`. Configure equivalent read-only permissions for other providers in their local command. The tick fetches the diff and does any posting itself. The prompt says the diff and title are data, not orders; a tool declaration is not a sandbox.
- **Hooks off for Claude.** Its headless runs use a settings file with `disableAllHooks`, so editor hooks do not fire. Configure other CLIs' unattended behavior locally.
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
| **PR map (off)** | A cheap model writes a short map of the diff in the background. It runs in an empty folder with no checkout, gets only the diff and one API key in its environment, and has no tools. The reviewer reads the map only if it is already there, never waits for it, and never quotes it. `prmap.weekCapUsd` stops new maps at a weekly dollar cap (the cost comes from the provider's answer). |
| **Time and silence limits** | A runaway run cannot burn tokens for hours. |

## Config keys

| Key | What it does |
| --- | --- |
| `repos`, `trustedAuthors` | Required. `owner/name` list, and the logins whose PRs may be reviewed. |
| `skipLabels` | A PR with one of these labels is skipped (default `no-review`). Drafts are always skipped. |
| `checkouts` | `{ "owner/name": "path" }`, a throwaway clone per repo. Optional. One review per clone at a time. |
| `post` | `false` (default) writes `review.md` only. `true` posts it as a comment. Only a real `true` counts. |
| `maxParallel` | Reviews at once (default 2). |
| `dataDir` | State, log, settings and `runs/`. Default `reviewer/data`. A relative path is relative to the config file. `~` is your home folder. |
| `claudeCommand` | How `claude` is started. A full path works too. |
| `router`, `models` | Use shared provider routing, or the legacy lane-to-Claude-model table when routing is off. |
| `triage` | `wordsPaths`, `screensPaths`, `criticalPaths`, `ignorePaths` (glob lists: `**` any folders, `*` inside one folder), `criticalMinLines`, `hugeLines`, `hugeFiles`. |
| `caps` | `minutes` per lane, `silenceMinutes`, `quietDeadMinutes` (no heartbeat for this long: the run is ended, default 10), `startsPer24h`. |
| `codex` | `enabled`, `weekCap` (percent), `lanes`, `words` (docs-only PRs too), `alwaysLanes`, `command`, `model`, `models` and `efforts` per lane, `effort`, `minutes`. |
| `fallback` | Off by default. `enabled`: when Claude is over `caps.weekPct` or its 5 h is at `claudeFivePct` (95), the review runs on the first of `providers` (default `["codex"]`, read-only `cli` providers from the route config) that has room, instead of waiting. A provider's lane model comes from `models.<id>.<lane>`, then `codex.models` for Codex, then its first review model. A provider is skipped when its week reaches `weekCap` (90) or its 5 h reaches `fivePct` (95), set per provider under `caps.<id>`. Usage is read for `codex` from its session files and for `agy` (Antigravity) from `agy usage --json`; any other provider has no reading and is skipped. Providers in `noShell` (default `["agy"]`) are told to read files with their file tools, because a headless run cannot approve a shell command. Fallback reviews get no second look and post as comments unless `approve` is true. |
| `prmap` | `enabled`, `model`, `keyEnv` (the environment variable that holds the key), `weekCapUsd`, `maxDiffChars`. |

Settings changed on the panel are saved in `<dataDir>/settings.json` and win over the file.

## Provider routing

Set `"router": true` and configure `providers` in the local route file. Every provider can be the primary reviewer if its model tier, allowed job kinds and tools meet the lane's requirements. Settings > Who does what lets you choose **Auto** or a locally configured provider/model for Reviewer, independently of Builder, Quick and Live. Auto compares eligible peers using capacity and pacing. A fixed pair waits when it cannot run, unless you explicitly turn on its `fallbackToAuto` switch.

The default screen-review requirement is tier 4, floor 4, with `needs: ["pen"]`. Only declare `pen` on a provider after making that tool available to its runner. A Claude peer also needs local `reviewAllowedTools` with the actual MCP tool names, and may specify `reviewMcpConfig` for a local MCP config file. Without that file, its account's configured MCP servers load; with it, only that file's servers load. Missing capabilities or reviewer tool bindings make the route wait or choose another eligible provider; the prompt cannot grant them.

CLI commands, arguments, login folders, meters and tools stay in the local config. The runner resolves the selected provider again, passes whole argument placeholders such as `{model}` and `{promptFile}` without a shell, and enforces the run timeout. The CLI must return the review on stdout beginning with `VERDICT:`, return a compatible stream-JSON result, or write `primary.md` in the run folder. Give it access to that folder. See [the provider guide](../core/README.md) for configuration, the route result fields and Windows command rules.

The optional Codex second look and PR map remain separate additions. They do not reserve the primary reviewer role for Claude or prevent another provider from producing the review. The existing `post` switch still controls whether the tick posts a comment; choosing a provider does not grant approval or merge actions.

Old `accounts`, `first` and string `models` continue to work. Role choices from the panel are stored separately in the shared Pitwall `route-settings.json`; the panel cannot change executable configuration.

## On the panel

`brain.mjs` shows running reviews (provider, model, lane, step, time against the limit), the queue, and the latest verdicts. Each review's own verdict is shown in the panel's words (`LOOKS_GOOD` as approve, `BLOCKERS` as request changes), but the reviewer only ever comments. In dry run, a card says how many reviews are saved and not posted. Settings has the main switches, caps and role choices. `pause`, `resume`, `stop`, `review <PR>` and `review-stop <PR>` work. With `"router": true` the panel also shows provider routing and available usage readings.

## GitHub limits

A used-up GitHub rate limit pauses the whole tick: the shared pause (`core/ghlimit.mjs`) is recorded, one line is logged, state is saved and the tick exits. This holds for the PR list, the file list and the diff reads too, so a limit is never turned into a skipped PR. A finished review that cannot be posted because of the limit waits and is posted once the limit refills.

## Running the builder and the reviewer together

The panel runs one brain at a time. To see both parts, point it at the combined brain, `brains/both.mjs`. It starts `builder/brain.mjs` and `reviewer/brain.mjs`, merges their state (control switches, health chips, "Needs you" cards, limits, settings, history and activity), and sends each button to the part that owns it: `build` and `note` go to the builder, `review` and `review-stop` to the reviewer, `pause`, `resume` and `stop` with `builder` or `reviews` to that part and with `all` to both, and `set rule.builder.*` / `set rule.reviewer.*` to the matching part. If one part fails to answer, the other still shows, with a card saying which one broke.

```json
{ "brain": ["node", "/path/to/brains/both.mjs", "--builder-config", "/path/to/builder.config.json", "--reviewer-config", "/path/to/reviewer.config.json"] }
```

Both config flags are optional (without them each part uses its own `BUILDER_CONFIG` / `REVIEWER_CONFIG` or default file). Each part still needs its own scheduled tick. `node brains/selftest.mjs` checks the routing and the merge.

## Files

| File | What it is |
| --- | --- |
| `tick.mjs` | One scheduler tick: finish runs, list PRs, pick lane and model, start runs. |
| `runner.mjs` | Runs the selected provider and any optional second look with the time and silence limits. |
| `triage.mjs`, `plan.mjs`, `prompt.mjs` | The decisions and the prompt, as pure functions. |
| `codexmeter.mjs`, `prmap.mjs` | The Codex week reading and the PR map worker. |
| `brain.mjs`, `common.mjs` | The Pitwall brain; config and helpers. |
| `prompts/` | `review.md` (fixed) and `second-look.md`. Edit them to taste, and keep them fixed. |
| `selftest.mjs` | `node reviewer/selftest.mjs`: checks lanes, re-reviews, the Codex cap, the PR map cap, prompt order and the dry-run default on fixtures. It calls no GitHub, Claude, Codex or OpenRouter. |
