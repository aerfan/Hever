# How the dashboard and the reviewer talk

For people who change the code. The dashboard decides nothing. Its server runs one command, `reviewer/brain.mjs` ("the brain"), to read the state and to carry out button presses. To use your own command, set `"brain": ["node", "/path/to/brain.mjs"]` in `~/.hever/config.json`.

## Two kinds of call

| Call | When | What it does |
| --- | --- | --- |
| `brain.mjs --json` | every 10 seconds, and after any button press | Prints the state as one JSON object. It must answer within 2 minutes. |
| `brain.mjs <verb> <arguments>` | when someone presses a button | Does it and prints one line for the message. A non-zero exit means refused. |

The server starts the brain without a shell, with `HEVER_DATA` set to the data folder. If an answer isn't valid JSON, the page keeps the last good state and marks it as old.

## Verbs

`argsFor()` in `server/server.mjs` refuses anything that is not in this list. The brain checks again.

| Verb | Arguments | What it does |
| --- | --- | --- |
| `pause`, `resume`, `stop` | `reviews` or `all` | Pause lets running reviews finish. Stop ends them. |
| `review` | a PR number, `owner/repo#123` or `owner/repo#123@<commit>` | Puts the PR first in the queue. |
| `review-stop` | a PR number or target | Stops the running review, or skips the PR until its next push. |
| `approve` | `owner/repo#123@<40-character commit>` | Approves that exact commit on GitHub. Refused when the PR moved, closed, is a draft or is your own. |
| `order` | `review`, then `none` or up to 50 numbers such as `409,418` | Sets the order of the queued reviews. |
| `alert-dismiss`, `alert-retry` | one or more `owner/repo#123-<short commit>` | Hides a Needs you card, or tries those reviews again. |
| `meter` | none | Reads the usage limits again. |
| `set` | key, value | Changes a setting: `rule.<key>` or a `route.roles.*` choice. Commands, paths and tools are always refused. |
| `defaults` | none | Puts every `rule.*` setting back to its default. |
| `log` | `review`, PR number | Prints `{ "name", "lines" }` with the end of that PR's newest run log. |
| `usage --json`, `ladder --json` | none | Extra data for the usage pages. Asked only while they need it. |

## The state

Every field is optional. The page hides a part that has no data.

| Field | What it holds |
| --- | --- |
| `control.reviews` | `state` (`on`, `paused`, `stopped`), `since`, `by` (`user` or `meter`), `why`, `manual` |
| `needsYou` | Cards: `severity` (`high` or other), `owner` (`you`, `auto`, `waiting`), `text`, `status`, `since`, `link`, `actions` |
| `health` | Chips: `name`, `color` (`g`, `a`, `r`), `text`, `url` |
| `reviews` | `headline`, `checkedMin`, `held`, `saved`, `modelLimits` |
| `watcher.prs` | Running and waiting reviews: `n`, `repo`, `title`, `status`, `step`, `lane`, `elapsed`, `typical`, `model`, `target`, `progress` |
| `upNext.review` | The PRs you queued, in order, each with `why` it still waits |
| `accounts`, `usage` | Limits per account. Fractions from 0 to 1; times as ISO strings or milliseconds |
| `providerRouting` | `providers`, `roles` and `decisions` for the Models page. Never commands or paths |
| `rules` | `catalog` (every setting), `values` (what was changed), `reset` |
| `authors` | `me` and `pr`, a map from PR number to login |
| `extra` | `verdicts`, `activity`, `activityAll`, `usageHistory`, `stats` |

`server/demo.mjs` returns a full example. Open `http://127.0.0.1:47800/api/state` to see your own.

### Card buttons

Each entry in `actions` has a `label` and one of these:

- `verb` and `args`: runs a verb. `confirm` asks first, `primary` makes it the main button, `hides` hides the card at once.
- `url`: opens a link.
- `log`: opens a log, such as `review:1203`.
- `go`: opens another page.

### Settings rows

Each `rules.catalog` entry becomes a row in Settings.

| Field | Meaning |
| --- | --- |
| `key`, `section`, `label`, `help` | Required. `group` picks the card it sits in. |
| `type` | `bool`, `num` (`min`, `max`, `unit`, `zeroMeans`), `text` or `choice` (`choices`, `choiceLabels`, `choiceHelp`, `dropdown`) |
| `default` | Shown when `values` has no entry for the key |
| `on`, `off` | One sentence each for a switch |
| `advanced` | `true` folds the row under More settings |
| `showWhen` | Shows the row only while another row has a value: `{ "key", "is": [...] }` |
| `readOnly`, `setIn` | Shows the value as text and says which file changes it |
