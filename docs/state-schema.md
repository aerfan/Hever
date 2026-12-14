# The brain contract

The panel shows a state and runs a few commands. It doesn't decide anything itself. A **brain** is the program that knows your automation: it prints the state and carries out the commands. Anything that can print JSON can be a brain: a Node or Python script, a shell script, a wrapper around your CI.

Set it in `config.json`:

```json
{ "brain": ["node", "C:/path/to/my-brain.mjs"] }
```

Without `brain` the page opens its Setup screen. (One exception, for the author's own setup: if `~/.claude/autopilot/ap.mjs` exists, the panel uses that.) Every brain call gets the environment variable `AP_FROM=panel`, so the brain can tell panel calls apart from its own.

The brain is started **without a shell**: the first item is the program, the rest are its arguments, with no quoting, pipes or `%VAR%` expansion. On Windows use `node`, a `.exe` or a full path to one, not a `.cmd` or `.bat` file (npm's command shims are `.cmd` files: point at the `.js` or `.mjs` file with `node` instead). A call that runs past its time limit (2 minutes for `--json`, about 5 minutes for a verb) is killed together with everything it started.

## Two kinds of call

| Call | When | What the brain does |
| --- | --- | --- |
| `<brain> --json` | every 10 seconds, and right after any button press | Print one JSON object (the state) on stdout and exit 0. |
| `<brain> <verb> <args...>` | when someone presses a button | Do it, print one short line for the toast, exit 0 (done) or non-zero (refused). |

Keep `--json` fast: cache anything slow (API calls, `gh`, disk scans) for a minute or so. The panel waits at most 120 seconds, and never starts a second `--json` while one runs. If the output isn't valid JSON, the panel keeps the last good state and marks it as old.

## Verbs

The server checks every call against this list before it runs anything. A brain doesn't have to support every verb: it can refuse one with a non-zero exit and a reason.

| Verb | Arguments (exactly what the server accepts) | Meaning |
| --- | --- | --- |
| `pause` | one of `reviews`, `builder`, `base`, `docker`, `all` | Finish what's running, start nothing new. |
| `resume` | same | Back to normal. |
| `stop` | one of `reviews`, `builder`, `base`, `all` | End what's running now. The page asks first. |
| `review` | a PR number (1 to 6 digits) | Review this PR next: it goes first in Up next, and a PR already picked moves to the front. |
| `review-stop` | a PR number | Stop that PR's running review, or skip it while it waits, until its next push. A review that already ended with a result has nothing to stop. A run that ended without one would be retried, so the skip is kept and the retry waits for the next push. |
| `build` | an issue number | Build this issue next: it goes first in Up next, and an issue already picked moves to the front. |
| `hold-merge` / `hold-keep` | a PR number | The buttons of a held-merge card: track the held point in an issue and merge (Merge and track), or leave the PR for its reviewer (Hold). The brain acts only on the commit the card was raised for. |
| `order` | `build` or `review`, then `none` or up to 50 numbers separated by commas, for example `build 409,418` | Put the queued builds or reviews in this order (`none` empties the list). The brain refuses a number that isn't queued or already picked, and changes nothing when it refuses. The combined starter brain (`brains/both.mjs`) sends `order build` to the builder and `order review` to the reviewer, and refuses any other first word, more than one list, or a list outside this shape. |
| `okay` | an issue number | Take the "needs review" hold off an issue, so it can be built. The brain checks the issue on GitHub and refuses what doesn't fit. |
| `hide` / `unhide` | an issue number | Add the issue to the builder's skip list, or take it off. |
| `tell` | an issue number, then one text | Save an instruction for that issue's next build. |
| `close` | an issue number, then one text | Close the issue with that text as a one-line comment. The page confirms first. |
| `fix` | `docker` | Run the brain's own repair for that part. |
| `handoff` | an agent name the brain defines (1 to 20 lowercase letters, digits or dashes, such as `claude`, `codex` or `aider`) or `copy`, then a card key (12 lowercase hex characters) | Hand a "Needs you" card to that agent. The brain finds the card by its key in its own records (never from the page), writes a context pack, and starts the agent, or for `copy` prints the pack (which the page copies). The brain refuses an agent it doesn't offer. See "Hand-offs" below. |
| `note` | one free-text argument | Send a steering note to the running builder job. The brain appends it to a file in the job's run folder, which the job reads between steps. Only works while a job runs: otherwise refuse with a non-zero exit and a reason. |
| `meter` | none | Read usage limits again now. |
| `sync` | none | Start the check of your open issues now. The brain refuses a second one while one runs. |
| `sync-apply` | `<repo>:<number>`, for example `storefront:415` (repo: 1 to 40 letters, digits, dots, dashes or underscores) | Do the one comment or issue update that the last sync proposed, after the Okay step in the page. |
| `set` | key, then value | Change a setting. Allowed keys: the built-in `review.*`, `builder.*` and `route.*` keys, any listed in `config.json` `setKeys`, and `rule.<key>` for the brain's own settings (see Settings below; the brain checks the value against its catalog). |
| `defaults` | none | Put every `rule.*` setting back to its default. Keep a copy of the saved values first, and leave anything that is not a setting alone. Send `"reset": true` in `rules` so the page shows its Reset all button. |
| `log` | kind, id | Optional: print `{"name": "...", "lines": ["..."]}` for a log the page asks for. The server asks only when it has no log file of its own for that kind and id, and it answers "No log yet." for any id that contains `..` without asking the brain. The combined starter brain answers `log review <PR number>` with the last 400 lines of that PR's newest review run, passes `log builder <name>` (a plain name that doesn't start with `-`) to the builder, and refuses every other kind. |

Rules that apply to every argument:

- Every argument is a plain string. The brain is started without a shell, so nothing is expanded.
- Text arguments (`tell`, `close`, `note`) are 1 to 500 characters. Control characters become spaces, and a text that starts with `-` is refused, so it can never read as an option.
- A legacy `set` value is 1 to 80 characters: it starts with a letter, digit, dot or underscore, and may continue with letters, digits, `. _ - / :`. That lets a model name such as `vendor/model:free` through. A value never starts with `-`. Provider role picks instead must exactly match `auto` or a provider/model pair in the local route config.
- A call that doesn't match its row is answered with "not allowed" and the brain is not started.

## The state

Every field is optional. A section without its data stays empty or hidden, so start small and add fields as you go. The fields below are the ones the page reads.

### Parts and their switches

```json
"control": {
  "reviews": { "state": "on", "since": "2026-11-28T09:00:00Z" },
  "builder": { "state": "paused" },
  "base":    { "state": "on" },
  "docker":  { "state": "on" }
}
```

An automatic pause can add `"by": "meter"` and a short `why` to a control. Use `by: "user"` for manual pauses. The panel distinguishes these states, directs people to Limits and does not offer Resume all when there is only a quota pause. The brain must preserve quota checks on every resume. The panel server reads the state again after a successful switch command; an acknowledgement alone does not mean jobs can run.

A brain with a separate local Codex worker can send `builderDetail.localWork`: `{ "state": "running", "target": "409", "unsubmitted": true }`. Other states are `review-patch-ready` and `idle`. Optional `providerLabel` names the worker and `readyCount` counts saved patches. A running job may be present while new starts are paused. This is a status only, never a submission, approval or merge. Omit it if not applicable.

`state` is `on`, `paused` or `stopped`. Report only the parts you have. `control` can also carry two lists of numbers, `buildFirst` (issue numbers) and `reviewFirst` (PR numbers): what was put first with Do next, in order. The page uses them to show which rows are queued. The top buttons (Resume all, Pause all, Stop all) and the switches work on the parts present, and the Builder page hides the base and Docker cards when those parts are missing.

### Needs you

The cards at the top of the Overview, one per thing a person may act on.

```json
"needsYou": [{
  "severity": "high",
  "owner": "you",
  "text": "Issue 409 failed 3 builds and is waiting.",
  "status": "The builder stopped retrying after 3 failures.",
  "since": "2026-11-28T08:10:00Z",
  "link": "https://github.com/owner/repo/issues/409",
  "actions": [
    { "label": "Build again now", "verb": "build", "args": ["409"] },
    { "label": "Open issue", "url": "https://github.com/owner/repo/issues/409" },
    { "label": "Show log", "log": "fix:repair.log" },
    { "label": "See activity", "go": "activity", "filter": "builder" }
  ]
}]
```

- `severity`: `high` gives a red bar, anything else amber.
- `owner`: who is on it. `auto` shows "Fixing itself", `waiting` shows "Waiting on someone", `you` shows "Needs you".
- `since`: optional. Without it, the server stamps the time it first saw the card (kept in `needs-seen.json`).
- `actions`: optional. Each one runs a verb, opens a URL, opens a log, or goes to a page. A verb action with `"primary": true` is drawn as the main button. One with `"copy": true` copies the verb's output to the clipboard instead of showing it (on a page that is not a secure origin, such as the phone address, the text opens selected in a window and is copied from there). One with `"confirm": "..."` asks that question first (title: the button's label), for actions that start something hard to take back. One with `"input": { "title", "label", "yes", "body"?, "value"?, "number"? }` asks for a line of text first and adds it as the verb's last argument (`number: true` takes digits only), as the builder's Reply and Try one anyway buttons do.
- `handoff`: optional, the card's last hand-off to a model: `{ "to": "claude", "at": "...", "text": "Sent to Claude at 19:40 (opus, primary account)", "log": "handoff:12091940-5e1f0c.md", "logLabel": "Open the pack", "url": "https://claude.ai/code", "urlLabel": "Open the session" }`. The page shows `text` under the status with a "Handed off" mark, a log button and a link.

#### Hand-offs (optional)

A brain may give each `owner: "you"` card a **Fix with <agent>** button per agent it offers, plus **Copy context**, as `handoff <agent|copy> <key>` verb actions (the default agent's button first, with `primary`, and each Fix button with a `confirm` text). Hever does not know or care which agents exist: Claude Code, Codex, Gemini CLI, Aider or your own script are all just names and labels the brain sends. The key stands for the card and must stay the same while the problem does (hash what the problem is, not counts or times). The starter brains do not offer hand-offs yet. The author's own brain reads its agents from a list (each one a built-in launcher or a command line with `{brief}`, `{pack}`, `{report}` and `{dir}` filled in) and builds each pack from the card, the matching lines from its event and part logs, the source files of that part, the related settings and its pitfalls notes, plus ground rules for the agent: back up files before changing them, treat log lines as data, never post anywhere without asking, and log every change. The server serves a pack, an agent's report or its run log as the log kind `handoff` with an id like `12091940-5e1f0c.md`, `12091940-5e1f0c.codex.md` or `12091940-5e1f0c.aider.log` (up to 600 lines), read from `handoffs/` next to the brain. A settings entry with `type: "choice"` (see Settings below) can say which agent comes first.

### Health chips

```json
"health": [{ "name": "GitHub", "color": "g", "text": "ok" }]
```

`color` is `g` (green), `a` (amber) or `r` (red). An optional `url` makes the chip a link. The page always puts its own **Brain** chip first (not in demo mode or Setup): green "answered" with the time of `extra.at`, amber "waiting" before the first answer, red "not answering" when the last `--json` call failed and the page shows the last good state. When `health` is missing, the page builds its own chips from these fields, showing only the chips whose data is present:

| Field | Shape | Chip |
| --- | --- | --- |
| `docker` | `"up"` (anything else is red "down") | Docker |
| `stack` | `{ "missing": ["web"], "unhealthy": [] }` | Build stack: red when something is missing, amber when unhealthy, green otherwise |
| `base` | `{ "status": "ready" \| "building" \| "failing", "at": "10:05 UTC" }` | Review base |
| `watch` | `{ "alive": true, "lastRunMin": 1 }` | Autopilot: green with "N min ago", or red "not running" |
| `ci` | `{ "label": "CI", "color": "g", "text": "main green", "blocked": false }` | see below |
| `phone` | `{ "state": "ok" \| "fallback" \| "down" \| "starting" \| "off", "url": "http://my-pc", "port": 80 }` | Phone door (hidden when `off`) |

The `ci` chip works with any CI. Send `{ "label": "Jenkins CI", "color": "r", "text": "main red (3)", "blocked": false }` and the chip shows your CI's name, colour and words. A brain that sends only `{ "blocked": true }` gets the GitHub Actions wording ("GitHub CI", blocked or ok). `blocked` means the CI is not running jobs at all, and it also colours the "Builder PRs waiting" number red.

### Open the apps (optional)

```json
"places": [{ "group": "Dev mode", "name": "Web app", "port": 3000, "what": "reloads on save", "url": "http://localhost:3000", "up": true, "note": "branch feat/x" }]
```

A card on the Overview listing the apps and tools running on the machine, grouped by `group` in the order sent, each a link that opens in a new tab. `up` is `true` (green), `false` (red, "not running", not clickable) or `null` (amber, unknown). The first `note` in a group is shown beside its name. Without `places` the card is hidden.

### Who runs a job, the builder's queue, OpenRouter (optional)

- A running review (`watcher.prs[]`) and the builder's job (`builderDetail.job`) may carry `model` and `account`. The page shows them as "Fable on the review account" on the row and in the log's title.
- `builderDetail.queue`: `[{ "kind": "merge|fix|finish|build", "target": "2341", "title": "...", "why": "..." }]` in the order the builder will start them. The Builder page shows the first 8 as "Next in line".
- `upNext`: `{ "build": [{ "n": 2374, "title": "...", "why": "Starts when the builder is free.", "stuck": false }], "review": [{ "n": 1211, "repo": "docs", "title": "...", "why": "...", "status": "stuck" }] }`, what you picked with Do next, in your order. `why` says in plain words why it has not started yet (running now, waits for the running job or a running review, or what it waits on). The Builder and Reviews pages show it as "Up next" with up, down and remove, which send `order <build|review> <n,n,...|none>` (the brain refuses a number that isn't queued). With `upNext` present, issue rows and waiting review rows get a "Do next" button: `build <n>` or `review <n>`, which put the item first. `stuck: true` (or `status: "stuck"`) shows the line in amber (it won't start as things are, for example an issue labelled as blocked or one that isn't assigned any more). A pick that only waits, such as one behind the running job or a paused part, is not stuck. A review row may carry `repo`, for a PR of another repository with the same number: the link and a small repo name use it. The order verbs still go by number only, so two queued PRs with the same number in different repositories cannot be told apart. Without `upNext` the page shows neither.
- `builderDetail.skipped`: the assigned issues the builder won't build now, under the queue, grouped by what you do with them:

  ```json
  { "issue": 490, "title": "...", "reason": "labelled Blocked", "group": "waiting", "who": "Maya",
    "line": "Blocked: waits on Maya to answer Spec 12.", "link": { "label": "Spec 12", "url": "https://..." },
    "actions": ["close", "hide"], "tell": null, "closeText": "Closing this, it's no longer needed." }
  ```

  `group` is `close` (nothing at all is left), `waiting` (a person, PR or docs issue acts first; `who` sub-groups them), `call` (you decide), `notcode` (a run, a setting or a bot report) or `hidden` (on your skip list). `line` is one plain sentence; `reason` is the full text behind the row's details toggle. `actions` are the buttons the row gets, each a verb the brain accepts: `build <n>`, `okay <n>` (take a hold label off, then build), `tell <n> <text>` (save an instruction for the issue's next build, then build), `close <n> <text>` (close with that comment; the page confirms first and lets you edit `closeText`), `hide <n>` and `unhide <n>`. The "close" group gets a "Close all" button with one confirm listing every issue. Only `issue`, `title` and `reason` are required: a row without `group` shows under "Needs your call" with no buttons.
  A `call` row may carry `note`: `{ "lines": [{ "k": "What it asks", "v": "..." }, ...], "stale": false }`, a short hint the brain had a model write from the issue. The page shows the last line (the recommendation) folded, with an expand for the rest, and says it is a hint. `stale: true` means the issue changed since and a new note is coming. A row whose `actions` hold both `okay` and `tell` gets a Tell form whose button reads Save and okay it: the brain's `tell <n> <text>` saves the instruction and okays the issue in one step.
- `buildQueue` (optional): Up next and Next in line as one list, in the order the builder takes the work: what runs now, then PR jobs (a merge first), then your picks in your order, then the builder's own picks. Each row:

  ```json
  { "n": 433, "pr": null, "title": "...", "kind": "build", "source": "you", "status": "queued", "pos": 4,
    "when": "After the one above.", "what": "Builds issue 433." }
  ```

  `kind` is `build`, `fix`, `finish` or `merge`; `source` is `you` (from `buildFirst`) or `auto`; `status` is `running`, `queued` or `stuck` (a pick that won't start as things are: no `pos`, listed last, `what` says why). `when` says when it starts (the running job, running reviews, the account limit) and `what` is the builder's own reason. With `buildQueue` present the Builder page shows one "Build queue" card instead of "Up next" and the Next in line list: your picks get up, down and remove (`order build <list>`), the builder's own build picks get Do next, and the issues it won't build stay below under "Not building now".
- `issueSync`: the daily check of your open issues against the newest docs and code. The Builder page shows it as an "Issue sync" card with a Sync now button; without `issueSync` the card is hidden.

  ```json
  { "on": true, "post": true, "rewrite": true, "at": "07:30", "status": "done", "phase": "", "startedAt": "2026-12-07T01:30:03Z", "finishedAt": "2026-12-07T01:41:50Z",
    "dry": false, "line": "38 checked · 3 answered · 2 already done · 1 doc changed", "error": null, "docsSha": "a41c9e2", "devSha": "5be07d3c1",
    "counts": { "checked": 38, "answered": 3, "done": 2, "docchanged": 1 }, "previous": null,
    "items": [{ "id": "storefront:402", "repo": "storefront", "issue": 402, "title": "...", "url": "https://...", "his": true, "verdict": "answered",
      "why": "Spec 77 was answered.", "evidence": { "ref": "77", "url": "https://...", "label": "Spec 77" },
      "action": "done", "actionNote": "took Blocked off and commented", "kind": null, "newText": null, "comment": null, "carried": false }] }
  ```

  `status` is `running|done|waiting|failed|never` (`waiting`: the model step had no room on the accounts; `resumeAt` says when it runs again by itself and `line` says so in words); `phase` says the step while it runs; `at` is the daily time in the page's zone; `on` and `post` are the two Settings switches. Each item has a `verdict` (`answered`, `done`, `docchanged`, `failed`) and an `action`: `done` (it posted, `actionNote` says what), `proposed` (waits for the Okay button; `comment` holds the text), `close-proposed` (a finished issue of yours: it shows in Next in line under Close it, closing needs your Okay there), `skipped`, `failed` or `none`. The Okay button sends `sync-apply <repo>:<n>` (for example `storefront:415`) after a confirm that shows the comment; Sync now sends `sync`, and the brain refuses a second one while one runs. A proposal from an earlier run that still waits stays on the list with `carried: true`. `rewrite` is a third Settings switch. For an issue of yours whose docs line changed (`verdict: docchanged`), the issue text itself is rewritten: `kind` says what that means (`plain`: same ask, it builds normally; `look`: the ask changed, it also gets Needs review; `unblocked`: Blocked comes off; `close`: it moves to Close it), `actionNote` says what happened (for example "updated, builds normally"), and while the Okay is pending `newText` holds the new issue text.
- `routing.prefs.openrouter`: `{ "on", "chores", "drafts": "on|off", "weekCapUsd": 5, "cheapModel", "midModel": "auto|<model>" }` plus `openrouter`: `{ "models": { "cheap": [...], "mid": [...] }, "week": { "runs", "usd", "chores", "drafts" }, "lastRun" }`. With both, the OpenRouter card on Accounts gets its switches, cap and model pickers (`set route.openrouter.<field> <value>`, allowed by the server). Your work may not split into chores and drafts: send `openrouter.labels` to rename them, for example `{ "tag": "lint and docs", "chores": ["Lint jobs", "Fix style warnings."], "drafts": ["Docs", "First drafts of docs pages."] }`. Each entry is `[label, help line]`; the keys are `tag`, `intro`, `short`, `on`, `chores`, `drafts`, `cheapModel` and `midModel`, and a missing one keeps the default words.

### Running work

```json
"reviews": { "headline": "Reviewing 2 PRs side by side · 1 waiting", "checkedMin": 1, "held": 0, "router": false },
"watcher": { "prs": [
  { "n": 1203, "repo": "storefront", "title": "...", "status": "active", "step": "reading the diff",
    "lane": "standard", "elapsed": 14, "typical": 25, "by": "15:10", "over": false }
] },
"builder": { "eligible": 2, "checkedMin": 2, "buildFirst": [409], "pausedUntil": null },
"builderDetail": {
  "job": { "kind": "build", "target": 418, "title": "...", "step": "running tests", "elapsed": 23, "quietMin": 1, "runDir": "run-418",
    "receipt": { "chars": 18000, "lessons": 6 }, "notes": 0 },
  "openPrs": [{ "n": 1196, "issue": 411, "title": "...", "decision": "APPROVED", "wait": "CI on the latest push", "held": null }]
}
```

`status: "active"` items get a progress bar (`elapsed` against `typical`). A review that ended but is not recorded yet stays on the list until the next tick records it: `status: "finished"` (it has a result; `step` says when it is recorded or posted) or `status: "ended"` (it stopped without a result and is recorded, and retried, on the next tick). For both, `elapsed` is the run's real length, from its start to its end. `reviews.headline` counts running, ended and waiting reviews apart, and a finished review is never counted as waiting. `reviews.saved` (optional) lists the last 40 reviews that were saved but not posted, such as dry runs: `{ "t", "repo", "n", "event", "saved": true, "posted": false }`. They are left out of `extra.verdicts`. A `job` is the builder's one running job. `quietMin` of 20 or more shows a "may be stuck" warning. Optional `receipt` (`chars`, `lessons`: what the job was given) shows as "Given: 18k chars, 6 lessons", and `notes` counts the steering notes sent to it.

### Accounts, limits and settings (optional)

`accounts` (`key`, `dir` the account's config folder, `email`, `role`, `doingNow`, `login`, `loginExpires` a date, `fiveHour`, `week`, `fiveResets`, `weekResets`, `readAt` when its limits were read), `usage` (`at`, `codex` and `agy` with `five`, `week`, `fiveResets`, `weekResets` and the reading time `at`, `openrouter`), `routing` (`prefs`, `picks`, `isDefault`), `settings` (key to value) and `modelChoices` fill the Accounts and Settings pages. The Overview's Settings card draws a row only for a key present in `settings`, and is hidden when none is. A value that isn't in the page's model list is shown as sent. Leave them out and those pages show "No reading yet". The values are fractions from 0 to 1, and times are ISO strings or epoch milliseconds.

The starter builder (`builder/brain.mjs`) fills `accounts` itself when its config has `"router": true`: one entry per account in `core/route.config.json` with `key`, `dir`, `role: "builder"`, `doingNow` (an array), `fiveHour`, `week`, `fiveResets`, `weekResets` (epoch milliseconds) and `readAt`, taken from the usage meter cache (`core/meter.mjs`, see `core/README.md`). An account that could not be read has `usageError` (and `login: "expired"` when its login ran out). It adds no email and no `routing`.

The starter builder's Settings catalog also offers boolean `builder.merge.foldStacked` (default `true`), under Merging. It only acts when `merge.enabled` is on in the local builder config. Stacks fold into a same-repository open base PR with the ordinary green-check rule, known clean mergeability, no draft, unresolved thread, standing change request or hold; separate approval is not required. Fold attempts are saved once per head, and history/logs say `folded into PR N`. Refusals wait for a new commit. The base's earlier human reviewers are notified and requested again.

Shared routing returns the selected `provider`, `model`, `account`, `builder` (`claude` or `cli`), `rung`, `hold`, `why` and `waitUntil`. Every configured provider is eligible for every role when its models and tools meet the job's requirements. Runners resolve commands and arguments again from the local route config, run without a shell, and enforce the configured timeout. No command or argv belongs in panel state. CLI runs use the same `result.json`, heartbeat and `runner_exit` contract as Claude runs. Running jobs and history may carry `provider`, `builder` and `tool` provenance.

Existing account-only configs still work. Deprecated `otherBuilder` configs are adapted into a CLI provider with their existing kinds and sizes; older brains may still return `builder: "other"`. Starter jobs get a size only from exactly one label matched by local `sizeLabels`; missing or ambiguous sizes do not default to light. See [the builder guide](../builder/README.md#provider-routing).

### Who does what (optional)

`providerRouting` adds four role choices to Settings and one summary line to Overview. Starter brains obtain it from `routingState({ config, usage, now, history })` in `core/route.mjs`:

```json
"providerRouting": {
  "providers": [
    {
      "id": "main", "label": "Claude", "kind": "claude",
      "models": [{ "id": "opus", "tier": 4 }, { "id": "sonnet", "tier": 3 }],
      "tools": ["pen", "browser"], "room": "room available"
    },
    {
      "id": "coding", "label": "Coding CLI", "kind": "cli",
      "models": [{ "id": "coding-model", "tier": 4 }],
      "tools": ["browser"], "room": "unknown"
    }
  ],
  "roles": {
    "builder": { "pick": "auto", "fallbackToAuto": false, "auto": { "provider": "main", "model": "opus", "hold": false, "why": "meets the job requirements" } },
    "reviewer": { "pick": "coding/coding-model", "fallbackToAuto": false, "auto": { "provider": "main", "model": "opus", "hold": false } },
    "quick": { "pick": "auto", "fallbackToAuto": false, "auto": { "provider": "main", "model": "sonnet", "hold": false } },
    "live": { "pick": "auto", "fallbackToAuto": false, "auto": { "provider": "main", "model": "opus", "hold": false } }
  }
}
```

- `providers` is a read-only inventory in configured order. It exposes only `id`, `label`, `kind`, `models` (`id`, tier 1–4), `tools` and plain-text `room`. Unknown or stale meter readings must say unknown, not claim available room. Commands, arguments, meter paths, account folders and credentials are omitted.
- All four roles default to `auto`. A fixed pick is `<provider>/<model>`; a model may itself contain `/`. `fallbackToAuto` defaults to false and appears only for fixed picks. A fixed choice waits when it cannot serve the job unless fallback is enabled. A removed fixed provider/model stays visible as unavailable rather than silently becoming Auto.
- `auto` is the router's result for a representative job with that role set to Auto. It describes what Auto would choose now, including `hold`, `why` and `waitUntil` when it would wait. A real job still checks its own size, required tools and model restrictions.
- Quick's Auto example uses synthetic check counts, not a merge decision. Provider room and Builder Auto reflect temporary builder quota pauses. A provider summary is advisory only; it never authorizes approval or merge.
- The page sends only `set route.roles.<builder|reviewer|quick|live>.pick <auto|provider/model>` or `set route.roles.<role>.fallbackToAuto <on|off>`. The server validates the key and pair against the local route config before starting the brain; starter brains validate again. Custom brains must enforce the same boundary. Setting fallback requires a fixed pick.
- Provider commands, paths, models, tiers, tools and meters are edited locally, never through panel settings, `setKeys`, `rule.*`, or saved role overrides. Role overrides are saved separately in `route-settings.json` under the Hever data folder; the local provider config remains authoritative.

Two optional fields (2.18.0) let a brain explain its choices:

```json
"providerRouting": {
  "readOnly": true,
  "providers": [ ... ], "roles": { "builder": { "pick": "auto", "auto": { "provider": "codex", "model": "gpt-6.1-sol", "hold": false, "why": "..." } } },
  "decisions": {
    "now": [{ "kind": "fix", "lane": "light", "label": "Light fix", "provider": "codex", "providerLabel": "Codex", "model": "codex-strong", "modelName": "gpt-6.1-sol high",
              "hold": false, "why": "Best fit with room: 8 of 10 at light work, on pace.", "candidates": ["Codex gpt-6.1-sol: 8 of 10 at light work, score 8 (...)", "Claude review: no room (...)"] }],
    "recent": [{ "at": "2026-12-11T05:12:08Z", "target": "2794", "kind": "fix", "lane": "light", "provider": "codex", "providerLabel": "Codex", "model": "codex-strong", "modelName": "gpt-6.1-sol high", "hold": false, "why": "...", "candidates": ["..."] }]
  }
}
```

- `decisions.now`: sample jobs routed now, in the order to show them. `recent`: the last real decisions, newest first (the page shows what it is sent; 15 is a good number). Each row has `kind`, optional `lane` and `label` (the page writes "Light fix" from them when `label` is missing), `provider`, `providerLabel`, `model`, `modelName` (shown instead of `model` when present), `hold` (true: no provider has room), `why` (one plain sentence) and `candidates` (one plain line per provider compared: its score, or why it could not take the job). Recent rows add `at` (ISO time, shown in the page's zone) and `target` (the issue or PR number, or null). All text is shown as text, never as HTML.
- The Overview line lists the role summary and the sample jobs, with Recent decisions folded; Settings > Who does what shows both in full. Each row opens to its candidates.
- `readOnly: true`: the brain picks providers by itself. The page shows only the roles sent, as text with their `auto` choice and `why`, offers no role pickers or fallback switches, and keeps the account buttons, the Codex cap and the fallback ladder, which still steer that brain. Without `readOnly`, `roles` means the panel controls the roles, as below.
- Starter brains send `decisions` from `routingState()` when the route config has an `engine` (see [the core guide](../core/README.md#provider-engine-optional)); `recent` comes from `provider-decisions.jsonl` in the Hever data folder, which the starter builder appends to. `decisions` may be sent with or without `roles`.

With `providerRouting.roles` and no `readOnly`, the page hides the legacy model-ceiling controls, account steering controls and fallback ladder. Add `keepLimits: true` when the brain obeys the role picks but still reads those controls itself: the page then shows the role pickers and keeps the limit controls too. The new role previews and provider inventory describe peer routing. Brains that omit the field keep the older optional contracts below.

### Where it went (optional, its own call)

The Accounts page can show which jobs used each account's limits: "account one is at 70%, what took it?". This is not part of `--json`: scanning run logs is slow, and `--json` must stay fast. The server calls `<brain> usage --json` only while the Accounts page is open, at most once a minute, and keeps the last good answer. A brain that doesn't know the verb (any non-JSON answer) simply gets no section.

Print one object, `{ "usageBreakdown": { ... } }`:

- `at`: when this was worked out. `readingAt` (optional): when the limits were read.
- `accounts`: one entry per account or provider, in the order to show them. Each has `key`, `name` (shown as is, so the brain names its own providers), an optional `note` (one plain sentence on how the shares were worked out) and `windows`.
- A window has `label` (such as `5 h` or `Week`), `used` (the meter reading, a fraction from 0 to 1), `resetsAt`, `items`, `other` and `estimated` (true when the shares are estimates or were scaled down to fit the reading). For a window counted in dollars, add `usedUsd` and `capUsd`, and the page writes "$1.39 of $5".
- An item is one kind of work on one target: `label` (such as `PR 2666` or `Issue 2613`), `group` (the same for every item of one target, so a PR's review, fix and merge are listed together), `kind` (`review`, `build`, `fix`, `merge`, `chore`, or any short word), `model`, `share` (fraction of the window), `usd`, `link` (an `https:` URL or null), `runs` (how many runs) and `running` (true while one still runs).
- `other` is the rest: your own sessions and anything not logged. The brain makes the items plus `other` add up to `used`: when the logged jobs come to more than the reading, it scales them down and sets `estimated`.

The page draws one stacked bar per window, one colour per kind (the same colour on every bar) and grey for Other, then the targets ranked by share with their percent and dollars.

### If limits run low (optional, its own call)

The Overview shows one line under the limit tiles: "Limits fine: every job runs normally", or which jobs run differently and why, or that a window will run out before it resets. The Accounts and limits page lists the fallback steps in plain words, with the jobs that use each step now. Both come from `<brain> ladder --json`, which the server calls at most every 30 seconds and keeps the last good answer. A brain that doesn't know the verb (any non-JSON answer) gets no line and no card; the Overview tiles stay.

Print one object:

- `at`: when the limits were read.
- `rows`: what the router would pick now for each kind of job, one row per kind and size. A row has `kind` (`review`, `build`, `fix`, `merge` or any short word), `lane` (the size, or null), `rung` (the step, 1 to 5; 0 means no fresh reading, so the router used its default and the page says it can't tell), `model`, `account` (an account key), and optionally `draftOnly` (the tool that drafts on step 4), `waitUntil` (when a step 5 job may start), `after` (the account's 5 hour use after this job, a fraction) and `cause` (rows past step 1: `account`, `window` `"5 h"` or `"week"`, `used`, `resetsAt`: the window of the job's usual account that made it move; null when the brain can't tell, and the page says "an account is nearly full"). A row that could not be worked out has `error` instead, and the page says it could not be checked, never "fine".
- The legacy steps are: 1 the usual model on the account with the most room, 2 fewer jobs at once, 3 one model step down, 4 the brain's configured fallback, 5 wait for the reset. `steps` (optional, five short names) renames them. `draftOnly` still describes a draft when an older brain explicitly requests that behavior; it is not a restriction on provider roles.
- `names` (optional): a display name per account key, such as `{ "primary": "Primary" }`.
- `prs` (optional, top level): your open PRs, each `{ n, title, url, decision, draft, base, ci }` (`decision` as GitHub gives it, `base` the branch it merges into, `ci` one of `green`, `red`, `waiting`, `none`). The Overview shows one line counting them. Leave it out and there is no line.
- `pacing` (optional): `{ "target": 0.98, "windows": [...] }`, one window per paid week (an account, or another tool such as Codex): `key`, `name`, `state` (`"on"`, `"fast"` spending faster than its budget, `"behind"` its leftover would expire, `"out"` at its goal), `used`, `goal`, `line` (where an even spend would be now), `perHour` (the recent spend, or null), `budgetPerHour` (what is left to the goal over the hours to the reset), `projected` (where it ends at the recent pace), `expires` (the share that would go unused), `hoursLeft`, `resetsAt` and `why`. The Accounts page shows one line per window, and the Overview shows the behind and out ones. Leave it out and the page shows the `forecasts` lines only.
- `forecasts` (optional): one entry per account window: `account`, `name`, `window` (`"5 h"` or `"week"`), `used`, `limit` (where the router stops, 1 unless capped), `resetsAt`, `perHour` (the recent rise per hour, or null), `runsOutAt` (when it reaches `limit` at that pace, or null) and `basisHours` (how many hours of readings the pace comes from). The page warns only when `runsOutAt` comes before `resetsAt`. Send null rather than guess when there are too few readings. Leave `forecasts` out and the page shows no pace lines.
- `accounts` and `codex` (the readings) are accepted for older pages and not needed.

Values are fractions from 0 to 1, and times are ISO strings or epoch milliseconds.

### Settings the brain offers (optional)

```json
"rules": {
  "catalog": [
    { "key": "builder.capMin.fix", "group": "Builder", "section": "Time limits", "label": "Time cap for a fix",
      "help": "A fix job is stopped after this long.", "type": "num", "default": 50, "min": 5, "max": 600, "unit": "min" },
    { "key": "review.finishPopup", "group": "Reviews", "section": "Reviews", "label": "Pop-up when a review ends",
      "help": "A small window with a sound each time a review finishes.", "type": "bool", "default": true,
      "on": "You hear and see each finished review.", "off": "Reviews finish quietly." }
  ],
  "values": { "builder.capMin.fix": 40 },
  "reset": true
}
```

Each catalog entry with a `key` and a `section` becomes a row on the Settings page: the label, the help line, and a number box (`type: "num"`, with `min`, `max`, `unit` and an optional `zeroMeans` such as "no limit") or an On/Off switch (`type: "bool"`), a short text box (`type: "text"`; add `textKind: "phrase"` for one line with spaces such as a comment, or `textKind: "url"` for a web address of up to 400 characters, which the server passes on as one argument with no shell), or a row of buttons that picks one value (`type: "choice"`, with `choices` such as `["claude", "codex"]` and optional `choiceLabels` such as `{ "claude": "Claude" }`; the brain should refuse any other value). `values` holds what was changed; a missing value shows the `default`, and a changed one gets a "Changed" badge and its own Reset. A change sends `set rule.<key> <value>`, and the brain saves it where its agents read it.

Optional fields that make the page easier to read:

- `group`: the card the row sits in. Use a few plain groups (Builder, Reviews, Usage and accounts, ...); `section` then becomes a small heading inside the card. Without `group`, each `section` is its own card.
- `on` and `off`: one short sentence each, saying what happens when the switch is on and when it is off. The page shows both and brightens the one that is true now.
- `advanced`: `true` folds the row under "More settings" in its card, `false` keeps it in view. Without it, numbers fold and switches, choices and text boxes show.
- `dropdown`: `true` shows a `choice` as a drop-down list instead of a row of buttons. Use it when there are more than about four choices.
- `choiceHelp`: one sentence per choice, such as `{ "empty": "Pushes an empty commit ..." }`. The page shows the sentence for the choice picked now, under the help line.
- `showWhen`: `{ "key": "<another row's key>", "is": ["comment"] }` shows the row only while that other row holds one of the listed values. The page puts it right under that row, indented, never under "More settings". A hidden row keeps its value, and **Reset all to defaults** still covers it. Use it for a box that only matters for one choice, such as the comment text under a method picker. An unknown `key` shows the row always.
- `readOnly`: `true` shows the value as text with no box, and `setIn` says where to change it (for example "the builder's config file, ci.trigger.command"). Use it for anything that runs on the PC, such as a command line: the page never sends a change for it, the server refuses `set` for a row the brain marks `readOnly` and for any key whose last part ends in `command`, and the brain must refuse it too.

`"reset": true` in `rules` says the brain answers `defaults`, and the page shows **Reset all to defaults**. The page lists every change first and asks before it sends the command.

### Who opened what (optional)

```json
"authors": { "me": "octocat", "pr": { "1203": "alice" }, "issue": { "409": "octocat" } }
```

Every PR and issue link then shows its author, or "you" for `me`. `builder.capped` (`{ "starts": 20, "max": 20, "freesAt": "10:26 pm" }`) marks a builder that hit a daily job limit: the Builder page says when the next job can start, and each waiting PR says what happens to it next.

### History (`extra`)

A brain can send its own history. Otherwise the server reads the author's log folders (`paths` in `config.json`), which a new setup doesn't have.

```json
"extra": {
  "verdicts": [{ "t": "2026-11-28T08:00:00Z", "repo": "storefront", "n": 1190, "event": "APPROVE" }],
  "builds":   [{ "t": "...", "kind": "build", "target": 409, "outcome": "failed", "note": "tests failed", "minutes": 12,
                 "label": "run 123", "url": "https://..." }],
  "activity": [{ "t": "...", "src": "reviews", "text": "PR 1190: posted an approval" }],
  "activityAll": [],
  "usageHistory": [{ "at": "...", "primary": { "week": 0.4 }, "review": { "week": 0.3 }, "codex": 0.2 }],
  "stats": []
}
```

- `event`: `APPROVE`, `REQUEST_CHANGES` or `COMMENT` for actual GitHub events. The starter reviewer emits `SAVED` and `posted: false` when a review stays local, `COMMENT` and `posted: true` after a successful comment, or `APPROVE` when its `approve` setting posted an approval. Its model's own `verdict` is not a GitHub approval. Saved-only entries are excluded from posted review totals.
- `builds.outcome`: `failed`, `error`, `timeout` and `timed` (the page's word for "timed out") count as failed. `held`, `stopped`, `retry`, `skipped` and `cancelled` are not results and are left out of the daily counts. Anything else (`ok`, `finished`, `merged`, ...) counts as ok. `label` and `url` replace the default "issue N" or "PR N" link.
- `activity`: the last 2 days. `src` is `reviews`, `builder`, `autopilot` or `actions` (the page shows `actions` as "you"). Put up to 30 days in `activityAll` and the "Show the last 7/30 days" button uses it. The server keeps `activityAll` for `/api/activity` and doesn't push it to the page with the state. It keeps the newest 5000 rows, cuts `src` at 40 characters and `text` at 1000, and answers with up to 3000 rows, newest first. Without `activityAll` the server reads older lines from the log folders in `paths`. Either way, the 7 and 30 day views show those older rows together with the live `activity` rows, newest first, and a row in both lists shows once. When no row is older than 2 days, the page says so.
- `stats`: 14 daily rows of `{ day, approve, changes, comment, ok, failed }`. Leave it out and the server works them out from `verdicts` and `builds`.

## Example

[`examples/minimal-brain.mjs`](../examples/minimal-brain.mjs) is about 100 lines. It watches one GitHub repository with `gh`:

- Failing checks become "Needs you" cards.
- PRs waiting for review more than two days become "Waiting on someone" cards.
- CI runs fill the builder chart and table.
- `pause`, `resume` and `stop` switch its two parts.

```powershell
$env:BRAIN_REPO = "cli/cli"
node examples/minimal-brain.mjs --json
```


## PR follow-up

Each optional `builderDetail.openPrs[]` record can include `progress` with a matching `head`, a `stage` (analysis, repair, tested, finding, waiting or failed), optional `provider`, `model`, `detail`, ISO timestamp `at`, and positive integer `passed` for tested work. Send short public summaries only. Omit local paths, commands, credentials and raw logs. Entries join to snapshot rows by PR URL and commit. No stage grants actions or proves GitHub readiness. A controller can set `control.builder.quotaLimited` with `light` and a plain-language `why` to explain partial availability while on.

A brain may supply `prs` as its separate open-PR snapshot. Each row has `n`, `title`, `url`, `base`, `head`, `draft` and any known `decision`, `ci`, or `changesBy`. Keep polling it when build work is paused. The current status rollup can show waiting or failing, but cannot prove required checks or permissions to merge.

Only report a fully verified candidate when the same head and base were checked recently (`checkedAt`, `checkedHead`), the PR is open and non-draft, and the host provides mergeability, unresolved thread count, required approvals and checks, and a positive protection verdict. Unknowns stay unknown. In compatibility mode `builderDetail.openPrs` is historical context only, and displays as a local record, not a live check. This page adds no write API, automation permission, approvals, pushes, or merges.

The optional `base.status` value `recovering` means a dependency is now up but the last base build failed and its scheduled retry has not succeeded. Do not show `ready` until the base actually reports it. Repeated attempts can stay in the Activity history without each becoming its own live alert.

Legacy brains can use core/build-work-selection.mjs to preserve follow-up priority when it can run, without letting a provider-specific pause starve other eligible issue builds. The picker changes no permissions, checks, or merge gates.

Legacy review send payloads are local intent, not evidence of a GitHub review. The fallback reader exposes them as `event: "SAVED", posted: false, publication: "unverified"`; they are excluded from posted-review totals and labelled as unverified.

## Starter review controls and monitoring

Starter watcher rows and queued reviews may include a target string of the form `owner/repo#123@<40 lowercase hex characters>`. Pass it as one argument to `review` or `review-stop`. A number alone is ambiguous across repositories and is refused there. A single-repo priority pick may still use a number. Skip applies to the selected commit, including while paused. A skipped commit remains in local state until superseded. The reviewer reads up to 10,000 open PRs per repository.

A monitoring-only controller may return `monitoring` with the watched repository name. The panel labels that mode and suppresses individual review controls. Guided Builder exposes only the Builder role. Setup keeps the local route file path out of panel input and returns only the preview choice and hold reason.

### Guided Auto in 2.21

Setup's generated Codex and Claude catalog enables quality-first routing. Local custom catalogs retain their policy and can enable `engine.qualityFirst` to rank by category capability and tier. The generated catalog checks Codex's recommended model and usage windows and Claude's known model aliases by CLI handshake. This does not test entitlement with a paid prompt. On older CLIs it can fall back to the configured models. Claude usage comes from recent structured rate events. Discovery is cached for one minute, measurements expire after an hour. Unknown capacity can run a primary job.

After compatibility checks, models within ten percentage points of a cap yield to alternatives in the same eligible band. On equal strength guided Auto favors Claude for reviews and text, then uses measured capacity, pace and catalog order. A reset makes a provider eligible on the next dispatch. Running work stays on its original provider. Required tools, floors, fixed picks and required checks still apply.

A routed starter reviewer can use the same local catalog with `router: true` and `setupRoute` pointing to the generated file. Enabling Builder alone does not enable Reviewer. A separate custom controller must adopt these routes itself.

A receipt's optional `advisor` is a request. The runner records `received`, `failed`, `timeout`, `oversize` or `skipped` in `guidance.json`. Only received suggestions are passed as untrusted context. This can spend a second provider call and share the task title and reason or up to 12,000 characters of the PR diff with the other configured coding provider. It requires measured headroom of at least ten percentage points. It never counts as verification, approval or permission to publish. To disable this, set `"guidance": false` at the top of the generated catalog. Setup preserves this opt-out when regenerating the catalog. Custom catalogs do not automatically share work.

A controller that supports manual usage refresh with provider-based routing can set `usage.canRefresh` to true. Monitoring-only connections never show a refresh action.

### Build readiness

The optional local builder setting `inferBuildLane` defaults to false. Explicit size labels win. With inference enabled, narrowly identified frontend tests and copy fixes may use light or words routing. Visual and ambiguous frontend work retains screen requirements. Queue adapters may use `queueTiming` for the existing `when` string. A reset is an estimate, never permission to publish. No new remote controls.

### Review catalog

Optional reviewCatalog contains repos (trusted owner/repository names) and rows with repo, n, head, title and target (owner/repository#number@40-character-lowercase-commit). The controller rechecks repository, PR status and commit before acting. Ambiguous numbers require a repository. watcher.prs and upNext.review carry status, why and optional draft provider. A draft is local evidence only. No model or command can be supplied by the form. Without a catalog the number-only form is retained.

### Independent checks

A review row can set verifying to true while the independent checker runs. The why field describes its progress or the hold. Optional builderChecks lists prepared issues with n, by, checker and phase. Display values are advisory. Controllers retain exclusive responsibility for tests, evidence, permissions and publication.

### Controller policy

Controllers can import the pure helpers in core/controller-policy.mjs. The optional reviews.headline reports waiting and held counts and ordered preferences. Jobs still report the model actually used. Only trusted local configuration supplies ordered strong and max tiers. The first eligible model wins, subject to fixed selections, explicit fallback and per-model or provider cooldowns. Review jobs inherit the configured effort.

For snapshot verification, pass an argument-based git runner bound to the isolated checkout and trusted origin. It must throw on failure. Supply the original head, current checkout, clean flag, branch, reported base and any previously pinned tip. Pin the returned tip for subsequent checks. A lagging base must be an ancestor with the same unique merge base. Recheck before publication. This check grants no publication rights.

### Review card text

Controllers may send label (current step), why (short summary), detail (list of plain-text facts) and blocked (required checks incomplete) on review rows. Only active jobs belong in Running now. A reset is a capacity estimate and must not imply a review will be published. Review status messages are display-only. A priority review can try a different checker once when new evidence is available, subject to the existing authorization, capacity, pause and publication checks.

### Optional review progress

Active review catalog rows can include `progress` in the catalog, watcher and priority lists. Send `startedAt` (ISO timestamp), `elapsedSec` (measured by the controller), optional `quietSec` since the latest output and a short `lastStep` label. Avoid sending raw logs. For estimates supply `typicalMin` and `samples` from at least five successful runs in that repository. These are estimates of total duration, never completion percentages. The optional local adapter in `core/review-progress.mjs` reads bounded log tails. Compute it once per refresh.

Active reviews, builder jobs and sync tasks may report integer `progress.completed` and `progress.total` for their current checklist. Active PR follow-up rows may report those counts alongside the stage in `progress`. The dashboard prefers these counts over duration comparisons. Time bars compare elapsed time to typical duration and can exceed 100%. They do not determine job status.

Controllers can use `verificationSteps` to report independent assessment, comparison, validation and submission. A helper collecting evidence does not count as a completed check. The optional `recoverEvidence` adapter in core/independent-check.mjs requires a read-only model runner, an eligibility guard and fresh context. It preserves the original checker and does not authorize publication.

### Confirmed review history

For local controllers without their own verdict history, append one JSON object per confirmed GitHub review to `review-receipts.jsonl` in the configured watcher directory. Include `repo` (repository folder prefix), `n` (PR number), `id` (review ID), `head` (40 character commit), `state` (APPROVED, CHANGES_REQUESTED or COMMENTED) and `t` (GitHub submission time in ISO format). Never log a pending request as a receipt. Duplicate IDs count once. Do not include review text or credentials.

### Scoped issue sync

Controllers may supply `issueSync.scope` as a short description, `scopeCounts` with focus, monitor and selected counts, `models` as display names, `progress` with completed and total, booleans `discover` and `create`, and a `discovery` object with status, pending file count, optional proposal and created entries (title and URL). Omit scope to use the original card. The dashboard never receives credentials or chooses a command.

The optional core/sync-policy.mjs functions classify issues using controller-supplied labels and patterns, distribute a finite budget, validate exact batch membership and check evidence. No function grants write access. Controllers must enforce their own permissions, freshness, independent checks, deduplication and safe retries. Discovery and creation require explicit controller configuration.

### Additional repositories

Local Setup stores a verified list in projects.json under the data directory. Each entry has repo (owner/name) and mode (monitor by default, or draft when the locally configured projectDrafts adapter is available). Set primaryRepo for a custom controller. A controller must recheck permission, assignment, linked work, pause and claims before preparing local work. It can report project-work.json keyed by full repository with kind (issue or pr), n, at, stage and detail. This grants no publication rights. The panel refreshes up to 200 assigned issues and 200 open PRs per extra repository every three minutes, marking partial results. Each projects entry reports the default branch, assigned issues and the viewer's PRs. PR follow-up is informational.

A review may provide author and progress.logFile for an active run. Use the exact basename run-...-NUMBER.log from the configured watcher runs directory. A single active full repository, number and commit target must own the file. No number-only lookup is used on catalog rows.

Setup reports managedPrimary when primaryRepo is configured. Starter actions that would change the primary controller are then refused. Additional work requiring a design tool stays visible with a hold.

### Assigned builds

Local config projectBuildTargets maps owner/name to an integration branch. Only advertise entries supported by your installed adapter. With projectDrafts enabled, local Setup can switch those entries to build mode. The projects record includes base. The project worker requires a controller-supplied publish callback. It receives a job, folder, verified result and current() guard. The controller must verify identity, branch, claims, checks, assignment and no existing work again before pushing a new branch or creating a PR. Return a confirmed PR number. No merge is requested. A local-only result cannot be promoted automatically.

Project adapters can use core/project-routing.mjs to validate paginated discussions and select independent routes for each stage. Supply eligible routes only, recheck controls inside the guard and report model, reason and coverage in the work detail. Keep prompts and discussions outside dashboard state.

### Local AI efficiency

GET /api/efficiency returns mode, runs, assisted, at (last log time in milliseconds),
tokens (input including cached input plus output), cache (read tokens), metered,
cost (reported USD), priced, byModel counts and groups by repo and kind. Groups report run and
tool counts, repeated failure sequences, model labels, check hints and optional
tool candidates. Completed means the runner reported a successful model result.
Review approval and publication are tracked separately. No savings are inferred.

POST /api/efficiency takes exactly {"mode":"assist"}, {"mode":"observe"} or
{"mode":"off"} with the same origin and JSON requirements as other controls.
The demo uses memory. Assist is the default. Observe only collects summaries.
Off preserves existing summaries and suppresses new recording and hints.
In-flight prompts are unchanged. The mode is stored in efficiency-mode.json.

Runners can import hint(repo, kind) and recordRun({repo,kind,model,logFile,ok,assisted})
from core/efficiency.mjs. Use a unique final log per job. Pass a trusted repository
slug and job kind. The starter jobs include guidance before recording the prompt, for both
file and stdin providers. Claude stream-json and Codex JSONL usage are supported. Unreported usage
stays unknown. Logs above 8 MiB are skipped. Up to 200 summaries from the last
30 days are used in PITWALL_DATA/efficiency-runs. Older entries are removed on
the next recording. Only fixed check names repeated across three successful runs
without a failure in the latest 30 qualify. Ten completed runs offering an unused
optional tool allow a suggestion. No tools, settings or job permissions change.
