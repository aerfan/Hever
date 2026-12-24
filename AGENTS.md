# Working on Hever

For coding agents and people. [CONTRIBUTING.md](CONTRIBUTING.md) has the steps and the rules.

## Where things are

- `server/server.mjs` serves `server/index.html` on 127.0.0.1 and runs `reviewer/brain.mjs` to read the state and carry out button presses. [docs/state-schema.md](docs/state-schema.md) describes that exchange.
- `reviewer/tick.mjs` runs every 5 minutes: it lists pull requests, starts `runner.mjs` for each review and posts finished ones. `plan.mjs`, `triage.mjs` and `prompt.mjs` hold the decisions as pure functions.
- `core/paths.mjs` gives the data folder (`HEVER_DATA`, else `~/.hever`). Never write runtime data into the repo.

## Before you change something

- Hever is public. Never build in one person's repo, path or account.
- Nothing the page sends may run a program. Commands live only in local settings files and run with an argument list, no shell and a time limit.
- Posting is off by default. Keep it that way.

## Checks

- Run every selftest in `.github/workflows/check.yml`.
- Look at a page change in the demo, in dark and light.
- Update `docs/state-schema.md` when the exchange between the server and the brain changes.
