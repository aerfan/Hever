# What Pitwall does and how

![One round: an issue is built into a draft PR, the builder reviews its own work, opens it for review, the review watcher posts a verdict, and the PR is merged](loop.svg)

Pitwall is a control panel for AI coding agents that work in the background. The agents review pull requests and build GitHub issues. Pitwall shows what they are doing, tells you when a person is needed, and gives you a few safe buttons to steer them.

This page explains each part of the panel: what starts it, and what each button does. The same text is in the panel, on the How it works page. Next to each main heading in the panel there is a small "?" that jumps to the matching part here.

## First run

On the computer running Pitwall, enter a GitHub repository and choose Monitor only to see recent checks without giving an agent work. To switch projects, open Setup and stop monitoring first.

For automatic builds, sign in to GitHub and a supported local agent. Auto uses a configured local catalog or detects signed-in Claude Code and Codex installations. Choose a dedicated clone. Saving runs a preview. Read the selected provider or waiting reason before enabling the five-minute schedule. A successful preview does not establish write access inside the agent sandbox.

## The panel and the brain

The panel decides nothing. It is a web page, served from your own computer, that only shows a state and sends a few commands.

A **brain** is a command that knows your automation. Every 10 seconds the panel's server runs `<brain> --json` and gets the whole state as JSON. When you press a button, the server runs `<brain> <verb> <arguments>`, for example `pause builder`. The brain does the work and prints one line, which shows up as a message at the bottom of the page. If the brain refuses, the message says why.

The server checks every command against a fixed list before it runs anything, so the page cannot run other commands. The list and the exact shape of the state are in [the brain contract](state-schema.md).

Every field in the state is optional. A part the brain does not report is hidden, not shown empty. So a small brain gives a small panel, and the parts described below appear only when your brain sends them.

If the brain stops answering, the page dims and a banner says when the last update came. It never shows a green "all good" while it is not live.

## Needs you

The top of the Overview. It lists only things a person can act on. Each card says who is on it:

- **Needs you**: a person has to decide or fix something.
- **Fixing itself**: the agents are handling it.
- **Waiting on someone**: somebody else has to act first, for example a reviewer.

Cards that are fixing themselves or waiting sit in a folded line under the real ones, so the number in the menu counts only what needs you. A card also says since when it has been open.

Each card has buttons. A button can run a command (for example "Build again now"), open a link on GitHub, open a log, or jump to another page. After you press a command button it shows "Sent" until the next state arrives.

## Running now

The Overview lists what is running at this moment: every review in progress, and the builder's one job. A row shows the PR or issue, which provider and model does it, the step it is on, and how long it has run. A progress bar compares the time with the usual time.

A job quiet for 20 minutes or more gets a "may be stuck" warning. The Log link opens what the job has done so far.

## Accounts and limits

Your configured providers can report their limits. Claude subscription accounts have 5-hour and weekly windows; other providers use the meter you configure, or show unknown room when they have no meter. The Overview shows the readings the brain sends. The Limits page (Accounts and limits in the menu) shows the detail.

For each Claude account the page shows two bars, one for 5 hours and one for the week, and when each resets. A brain that offers account preferences can also show these buttons:

- **Auto**: the router decides.
- **Prefer**: use this account whenever it has room.
- **Avoid**: use it only when the other account has no room.
- **Off**: never use it.

The **caps** keep an account from being filled up. A mark on the bar shows the cap. Some brains also report weekly or dollar caps for other providers. All configured providers are peers: any can produce a review or take another role when its model and tools meet the job's requirements.

**Read limits now** reads all accounts again. It takes one to three minutes and works at most once every five minutes. Without a press the limits are read about every 30 minutes. A chart shows each account's weekly use over the last 7 days.

**Who does what** on Settings lists Builder, Reviewer, Quick and Live. Each role can use Auto or a fixed provider/model, and the Overview summarizes those choices. A brain that weighs how good each model is at each kind of work also shows **Right now a new job would go to**, a few sample jobs (a light fix, a critical build, a screen fix and so on) with the provider and model each would get and why, and **Recent decisions**, its last real choices with the time and the issue or PR. Open any line to see every provider it compared, with its score or why it could not take the job. A brain that picks providers by itself shows its picks read only and keeps the account buttons and caps above. The provider list shows configured models, their tiers and available room; Auto previews show representative choices and the reasons for them. Live is a routing choice for brains that run live work, not a button that starts a session.

**Where it went** answers "this account is at 70%: what took it?". For each account and each of its windows (5 hours, week) a bar splits the reading by kind of job (review, build, fix, merge and so on, one colour each) and grey for Other: your own sessions and anything not logged. Under the bar the PRs and issues are ranked by how much they used, with their percent and dollars. The parts always add up to the reading. When the logged jobs come to more than the reading, they are scaled down and the window says "estimated". The brain works this out from its run logs at most every 5 minutes, and only while the page is open. A brain that doesn't offer it shows no card.

### If limits run low

When your brain can answer it, the Overview shows one line under the limit tiles. Most of the time it says "Limits fine: every job runs normally". When a limit is nearly full it names the jobs that now run differently and why, for example "Review 5 h is at 97%, resets 04:10, so 2 kinds of job changed". It also warns when, at the recent pace, a limit would run out before it resets.

With provider routing, Auto checks the tools and model tier the job needs, then compares suitable providers using capacity and pacing. It prefers the lowest available tier that meets the requirement. Known room comes before unknown room at the same tier. It can step down only to the job's configured floor, and otherwise waits with a reason and a reset time when known. It does not raise a small job's tier just to spend unused allowance.

A fixed role keeps its chosen provider/model and waits if it cannot run. The **Fall back to Auto** switch appears only for a fixed pick and is off by default. No provider is restricted to drafts because of its name, and screen reviews still need a provider configured with the required design tools.

A provider configured with a meter waits when that reading is stale or unreadable. A provider explicitly configured without a meter may run with unknown room. Older Claude-only configurations keep their existing behavior, including their default choice when usage cannot be read. Brains may still send an **If limits run low** card with their own step names; the job's reason explains its actual route.

## Health

Small chips on the Overview, one per check: Docker, the build stack, the review base, the watch keeper, CI, the phone door and so on. The brain says which checks exist. A chip is green (fine), amber (look soon) or red (broken). Problems come first. When every check is fine they fold into one line, "All N checks OK", which you can open. A chip that has a link opens it in a new tab.

## Auto reviews

The Reviews page is for the review watcher. About every five minutes it looks at your repositories. A PR is reviewed when:

- it is open and not a draft,
- its author is on your trusted list,
- it has no skip label, and
- it is new or has a new push since the last review.

A review starts when a slot is free. How many reviews run side by side is a setting. A re-review after a push reads only what changed.

The page has these parts:

- **The switch** (On, Paused, Stopped). On works normally. Paused lets running reviews finish and starts nothing new. Stopped ends everything that is running.
- **Running and waiting**: each review in progress and each PR waiting for a slot. **Stop** ends one review (a new push reviews the PR again). **Skip** leaves a waiting PR alone until its next push. Both ask first.
- **Review now**: type a PR number and press it. That PR goes first and skips the queue.
- **Do next**: on a waiting PR, puts it first in Up next.
- **Up next**: the reviews you picked, in your order. The arrows move one, the cross removes it. A review waits for a free slot but never stops one that runs. If a PR is in a different repository from the usual one, its repository name is shown and the link goes to that repository. A row in amber will not start as things are, and says why.
- **Posted reviews**: every verdict posted, newest first, with approved, changes asked or comment.

The starter reviewer only ever posts a comment, and only when its `post` setting is on. Until then it is a dry run.

## Issue builder

The Builder page is for the builder. About every five minutes it looks at GitHub and starts at most one job at a time. A job is one of:

- **build**: an issue assigned to you (with your label, if you set one), with no open PR on it. The agent writes the change and opens a PR.
- **fix**: one of your PRs has review comments, a merge conflict or failing checks. The agent answers them and pushes.
- **finish**: a brain may also send finish jobs, which ready a PR to be merged.
- **merge**: merges an approved PR whose checks are green. It is off in the starter builder until you turn it on.

The page has these parts:

- **The switch** (On, Paused, Stopped), same meaning as for reviews.
- **Working on**: the running job, with its log. **Send note** gives the running job an instruction, which it reads between steps. It works only while a job runs.
- **Build next**: type an issue number to put that issue first.
- **Builder PRs waiting**: each PR the builder opened and what happens to it next.
- **Recent jobs**: finished jobs with their result and how long they took. A result is, for example, "PR opened", "merged", "failed", "timed out" or "nothing to do". Jobs that are held or skipped are not counted as results in the charts.
- **Review base**: the shared copy of the repository that every review starts from. It has its own switch.
- **Docker auto-start**: starts Docker again if it stops. It has its own switch, and Paused simply leaves Docker alone.

A job that fails for a code reason gets a couple of tries, then waits until the issue or PR changes. A job that ends because of a limit or a network problem waits 15, 30, then 60 minutes and tries again. A daily cap on job starts keeps a loop from running all day, and the page says when the next job can start.

## Build queue

One list, numbered in the order the builder takes the work:

- what is running now,
- then jobs on PRs (a merge first),
- then the issues you picked, in your order,
- then the builder's own picks.

Each row says when it starts and why. Your own picks are tagged "you picked" and have arrows to move them and a cross to remove them. The builder's own picks have **Do next**, which puts one first. A pick that will not start as things are is shown last, in amber, with the reason. A running job is never stopped by reordering.

If a brain does not send a build queue, the page shows two lists instead: Up next for your picks, and Next in line for the builder's order.

## Issues the builder holds back

Below the queue is a list called "Not building now": your assigned issues that the builder will not build, sorted by what you do about them:

- **Close it, nothing left to build**: the work is already done. **Close** posts a one-line comment you can edit and closes the issue. **Close all** does every issue in the group after one confirm.
- **Needs your call**: only you can decide. The "Needs review" label holds an issue here until you look. **Okay it** takes the label off and puts the issue next in line. Failed issues land here too. Some rows carry a short hint written by a cheap model; it is a hint, and you decide.
- **Waiting on someone**: another person, PR or docs question acts first. The rows are grouped by whom they wait on.
- **Not code work**: a run, a setting or a bot report. There is no code to write.
- **Hidden**: issues you hid from the builder. **Unhide** lets it build them again.

**Hide** adds an issue to the builder's skip list. Each button asks the brain, and the brain checks the issue on GitHub again and refuses anything that no longer fits, for example an issue that is already closed.

**Tell the builder** opens a box on a row. What you write is saved and used on the next build of that issue. On a row that is held for your okay, the button reads "Save and okay it" and does both. The builder treats the text as an instruction from you.

## Issue sync

An optional daily check of your open issues against the newest docs and code. A brain shows it only if it sends the check. The card has a **Sync now** button (one run at a time) and says when the last run was and when the next is due.

For each issue it finds one of these:

- **Answered**: a blocker closed, or the person it waited on replied.
- **Already done**: the main branch already does what the issue asks.
- **Doc changed**: a docs line the issue builds on changed. For your own issues the text is rewritten to the new line, and the old words stay in a folded block.
- **Not finished** or **Checked, not trusted**: the check did not finish, or its proof did not hold up, so nothing is posted.

Depending on a setting, it either posts when it is sure or only proposes. A proposal waits for **Okay**, which shows you the text first. It never closes an issue by itself and never builds anything. The switches for it are in Settings.

## Settings

The top card counts how many switches are on and how many settings differ from their default. **Changed only** hides everything you never touched.

Below it, one card per group (for example Builder, Reviews, Usage and accounts). The brain decides which settings exist. Switches come first. Each one says in two short lines what happens when it is **On** and when it is **Off**, and the line that is true now is bright. Numbers, such as time limits, fold under **More settings** in their card.

A setting you changed gets an amber edge and a **Changed** badge, and **Reset** next to it puts that one back. **Reset all to defaults** lists every change first and asks before it does anything. The brain keeps a copy of your current values, so a reset can be undone by hand.

**Who does what** chooses Auto or a configured provider/model for Builder, Reviewer, Quick and Live, and shows why each job goes where (see Accounts and limits). Fixed picks show their optional fallback switch; Auto picks show what would be chosen now. Commands, login folders, meter files, model tiers and tools are configured only on the PC, never from the panel. Older brains can keep their own model settings. Other settings control how many jobs run side by side. **Look** switches the page between dark, light and your system's choice; it is kept in this browser only.

A change is saved at once. The agents read it on their next check, so a running job is not changed halfway.

Under the settings, "Where this runs" shows the address of the panel on this PC and on your phone, and a link to Setup when you are on the PC.

## Pause all, Stop all and Undo

The top bar has buttons for every part at once. They work on the parts your brain reports.

- **Pause all**: every part that is on finishes what it is doing and starts nothing new. Gentle.
- **Resume all**: turns back on every part that is paused or stopped.
- **Stop all**: ends what is running now. When something is running it asks first, because the work in progress is lost and it counts as a failed try. If nothing is running it simply keeps everything off. Docker is never stopped.

After a pause or resume the message at the bottom has an **Undo** button for about ten seconds. Each part also has its own switch on its page. Clicking the state it is already in does nothing.

## The GitHub limit pause

GitHub limits how many calls you may make. When a limit runs out, the starter builder and reviewer both stop asking GitHub until it resets. They write one line in their log, the panel shows one card ("GitHub's limit is used up, so GitHub checks pause until a time"), and the checks start again by themselves when the time comes. Jobs that are already running carry on. Without this pause, every five minute check would fail and write the same error.

There is one limit that is easy to miss. Search has its own small budget. `gh issue list --assignee X --label Y` and `gh pr list --author X` look like simple lists, but `gh` turns those filters into a GitHub search. The search budget runs out long before the main one, and it does not show as an empty bucket in `gh api rate_limit`. In that case the pause waits 15 minutes and then tries once.

That is why the starter brains avoid search. They ask GitHub's GraphQL API for the issues with the `filterBy` option, which counts against the main budget. For pull requests they list the open ones and keep your own in code, instead of using `--author`. If you write your own brain, do the same.

## Activity

Everything the agents and you did, newest first, grouped by day. Filters: Everything, Reviews, Builder, Autopilot, and Your actions. The page shows the last two days. **Show 7 days** and **Show 30 days** load more. **Builder log** and **Watcher log** open the raw log in a window.

The agents check the same things every ten minutes, so a problem that stays would write the same line again and again. Neighbouring identical lines from the same source on the same day are folded into one row. It shows the newest time, how many times it came, and the time span, for example "×11 · 04:44 to 06:23".

## Phone access

The panel can also be opened from your phone. It is opt-in: you set `phone` in the config with your Tailscale address and your Tailscale login. The server then listens on that address too, asks Tailscale who is calling, and lets in only your own devices. Everyone else on your tailnet gets a refusal. The phone door appears as a "Phone" chip in Health.

On a phone the menu moves to the bottom, rows stack, and every button is at least 44 pixels high. You can add the page to the home screen to open it full screen. Setup works only on the PC itself, never through the phone. The README has the steps, including the optional HTTPS.

## Setup and demo mode

With no brain set, the panel opens on **Setup**: check the tools, save your project, run a dry run that shows what the builder would pick up, then turn it on. Setup works only on 127.0.0.1.

`node server/server.mjs --demo` serves made-up data. Its buttons change only the demo, and nothing is written to disk.


## PR follow-up

**Latest PR work** shows what your local worker reported for the current commit. A tested patch may still be on your computer. Read its next step before assuming the PR was updated. GitHub checks and approvals appear separately. A local test result never counts as approval.

**Provider limits** means a provider has limited capacity while the switch remains on. Depending on your controller, another provider can still inspect feedback or prepare local fixes. Required checks still apply before publication. Accounts and limits shows the latest available usage. An unavailable reading does not mean zero usage.

- **Reviews** looks at other people's eligible pull requests and shows review work in progress.
- **Builder** picks up eligible issues assigned to you and prepares a change. An existing pull request belongs in follow-up instead of starting the same issue again.
- **PR follow-up** checks open pull requests outside the issue queue. It tells you if a draft, a review, checks or conflicts are blocking the PR. If data is missing, it says so. It can show a fix or merge job already planned by your brain, but it does not start that job, approve anything, or merge anything.
