# Changelog

What a user would notice, newest first. For everything before Hever, see the [Pitwall changelog](https://github.com/suv0/pitwall/blob/main/CHANGELOG.md).

## Unreleased

- **A pause ends as soon as there is room again.** When a provider hits its limit, Hever still waits for the reset time it was given, but it now also rechecks the provider's usage. If less than half of its limits is used, the pause is lifted early and the Usage page says so. If the provider hits its limit again within 6 hours, Hever waits for the full reset time.

- **Hever keeps its data in `~/.hever`** and its settings files with it, so the repo folder holds no personal files. Set `HEVER_DATA` to use another folder. The services are now called `com.hever.panel` and `com.hever.reviewer`, and the `PITWALL_*` settings are now `HEVER_*`.

- **Setup is shorter.** The example settings work as they are: set `repos` and `trustedAuthors` and run the installer. One AI tool is enough.

- Remove what only Pitwall used: issue sync, phone access, hand-offs, the review base and Docker controls, the example brains and the old recordings.

- New setting, **Missing tests are optional** (on by default, under Posting). A point that only asks for a missing test, where the rule or the code is already right, no longer holds the merge. A wrong test still does.

- Reviews are written for the author's coding agent. A short opening line that names the author, then one task list: `F` must fix and `S` should fix, each with the file and line, the exact Now and New text or a Do action, the rule it breaks and a Done when check. A pattern lists every place it occurs in one task. The second look uses the same shape and is merged into the same list instead of its own section, so the two no longer repeat or disagree on severity. A looks-good review is one sentence, and a re-review opens with `Replaces <commit>: F1 fixed, S2 still open.`

- New setting, **Review only PRs I queue** (off by default, at the top of Settings › Reviews). Automatic reviews stop and only the PRs you add with **Queue a PR** are reviewed; the others show why they wait in Up next. Pause and Stop still win. Review cards and Done now show who opened each PR, as `@username`.

- Stale reviews no longer stand. A new push dismisses the reviewer's older approvals and change requests right away (**Withdraw old reviews on a new push**, on by default), every new review dismisses the older ones it replaces and opens with `Replaces the review of <commit>`, and a new setting, **Request changes for**, makes only blockers request changes by default, so a review with concerns is a comment.

- New optional setting, **Check names against the code** (off by default). The reviewer reads a local read-only copy of a code repository, refreshed at most every 10 minutes, and lists names that differ from the PR under **Code differs**, as information that never changes the verdict. Claude and read-only Codex use it; Antigravity and NVIDIA skip it. See docs/setup.md.

- Hever is review-only now. Remove the issue builder and everything that served it: `builder/`, the build queue, PR follow-up, the Builder tab, Setup's build wizard, the build caps, the `build`, `note`, `okay`, `tell`, `close`, `hide`, `unhide`, `hold-merge` and `hold-keep` verbs, and the Builder role. Issue sync moves to the Reviewer tab. `brains/both.mjs` keeps its path and now runs only the reviewer.

- Remove the OpenRouter and Z.ai providers from the reviewer, the router and the panel. The PR map now runs only through opencode on a free NVIDIA model, so its API key and weekly dollar cap are gone.
