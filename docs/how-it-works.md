# What Hever does and how

![One round: a PR is pushed, the review watcher picks it, reviews it on your PC, posts a verdict when checks pass, and you merge it](loop.svg)

Hever is a control panel for AI coding agents that work in the background. The agents review pull requests. Hever shows what they are doing, tells you when a person is needed, and gives you a few safe buttons to steer them.

This page explains each part of the panel: what starts it, and what each button does. The same text is in the panel, on the How it works page. Next to each main heading in the panel there is a small "?" that jumps to the matching part here.

## First run

Point the panel at a brain in `config.json`, for example the starter reviewer (see [reviewer/README.md](../reviewer/README.md)). Until then the panel opens on a short page that says no brain is set. Sign in to GitHub and a supported local agent before the reviewer's first run, and try `node reviewer/tick.mjs --plan` to see what it would review.

## The panel and the brain

The panel decides nothing. It is a web page, served from your own computer, that only shows a state and sends a few commands.

A **brain** is a command that knows your automation. Every 10 seconds the panel's server runs `<brain> --json` and gets the whole state as JSON. When you press a button, the server runs `<brain> <verb> <arguments>`, for example `pause reviews`. The brain does the work and prints one line, which shows up as a message at the bottom of the page. If the brain refuses, the message says why.

The server checks every command against a fixed list before it runs anything, so the page cannot run other commands. The list and the exact shape of the state are in [the brain contract](state-schema.md).

Every field in the state is optional. A part the brain does not report is hidden, not shown empty. So a small brain gives a small panel, and the parts described below appear only when your brain sends them.

If the brain stops answering, the page dims and a banner says when the last update came. It never shows a green "all good" while it is not live.

## Needs you

The top of Reviews. It lists only things a person can act on. Each card says who is on it:

- **Needs you**: a person has to decide or fix something.
- **Fixing itself**: the agents are handling it.
- **Waiting on someone**: somebody else has to act first, for example a reviewer.

Cards that are fixing themselves or waiting sit in a folded line under the real ones, so the number in the menu counts only what needs you. A card also says since when it has been open.

Each card has buttons. A button can run a command (for example "Review again now"), open a link on GitHub, open a log, or jump to another page. After you press a command button it shows "Sent" until the next state arrives.

## Running now

Reviews › Running lists what is running at this moment: every review in progress. A row shows the PR, which provider and model does it, the step it is on, and how long it has run. A progress bar compares the time with the usual time.

A job quiet for 20 minutes or more gets a "may be stuck" warning. The Log link opens what the job has done so far.

## Accounts and limits

Your configured providers can report their limits. Claude subscription accounts have 5-hour and weekly windows; other providers use the meter you configure, or show unknown room when they have no meter. Models › Providers shows the readings the brain sends, with each provider's caps inside its card.

For each Claude account the page shows two bars, one for 5 hours and one for the week, and when each resets. A brain that offers account preferences can also show these buttons:

- **Auto**: the router decides.
- **Prefer**: use this account whenever it has room.
- **Avoid**: use it only when the other account has no room.
- **Off**: never use it.

The **caps** keep an account from being filled up. A mark on the bar shows the cap. Some brains also report weekly or dollar caps for other providers. All configured providers are peers: any can produce a review or take another role when its model and tools meet the job's requirements.

**Read limits now** reads all accounts again. It takes one to three minutes and works at most once every five minutes. Without a press the limits are read about every 30 minutes. A chart shows each account's weekly use over the last 7 days.

**Who does what** on Models › Providers lists Reviewer, Quick and Live. Each role can use Auto or a fixed provider/model, and Models summarizes those choices. A brain that weighs how good each model is at each kind of work also shows **Right now a new job would go to**, a few sample jobs (a light review, a critical review, a screen review and so on) with the provider and model each would get and why, and **Recent decisions**, its last real choices with the time and the PR. Open any line to see every provider it compared, with its score or why it could not take the job. A brain that picks providers by itself shows its picks read only and keeps the account buttons and caps above. The provider list shows configured models, their tiers and available room; Auto previews show representative choices and the reasons for them. Live is a routing choice for brains that run live work, not a button that starts a session.

**Where it went** answers "this account is at 70%: what took it?". For each account and each of its windows (5 hours, week) a bar splits the reading by kind of job (review, PR map and so on, one colour each) and grey for Other: your own sessions and anything not logged. Under the bar the PRs are ranked by how much they used, with their percent and dollars. The parts always add up to the reading. When the logged jobs come to more than the reading, they are scaled down and the window says "estimated". The brain works this out from its run logs at most every 5 minutes, and only while the page is open. A brain that doesn't offer it shows no card.

### If limits run low

When your brain can answer it, Models shows one line above the provider cards. Most of the time it says "Limits fine: every job runs normally". When a limit is nearly full it names the jobs that now run differently and why, for example "Review 5 h is at 97%, resets 04:10, so 2 kinds of job changed". It also warns when, at the recent pace, a limit would run out before it resets.

With provider routing, Auto checks the tools and model tier the job needs, then compares suitable providers using capacity and pacing. It prefers the lowest available tier that meets the requirement. Known room comes before unknown room at the same tier. It can step down only to the job's configured floor, and otherwise waits with a reason and a reset time when known. It does not raise a small job's tier just to spend unused allowance.

A fixed role keeps its chosen provider/model and waits if it cannot run. The **Fall back to Auto** switch appears only for a fixed pick and is off by default. No provider is restricted to drafts because of its name, and screen reviews still need a provider configured with the required design tools.

A provider configured with a meter waits when that reading is stale or unreadable. A provider explicitly configured without a meter may run with unknown room. Older Claude-only configurations keep their existing behavior, including their default choice when usage cannot be read. Brains may still send an **If limits run low** card with their own step names; the job's reason explains its actual route.

## Health

Small chips at the top of Reviews, one per check: Docker, the stack, the review base, the watch keeper, CI, the phone door and so on. The brain says which checks exist. A chip is green (fine), amber (look soon) or red (broken). Problems come first. When every check is fine they fold into one line, "All N checks OK", which you can open. A chip that has a link opens it in a new tab.

## Auto reviews

Settings › Reviews holds the review watcher's switches. About every five minutes it looks at your repositories. A PR is reviewed when:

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

## Issue sync

An optional daily check of your open issues against the newest docs and code. A brain shows it only if it sends the check. The card has a **Sync now** button (one run at a time) and says when the last run was and when the next is due.

For each issue it finds one of these:

- **Answered**: a blocker closed, or the person it waited on replied.
- **Already done**: the main branch already does what the issue asks.
- **Doc changed**: a docs line the issue builds on changed. For your own issues the text is rewritten to the new line, and the old words stay in a folded block.
- **Not finished** or **Checked, not trusted**: the check did not finish, or its proof did not hold up, so nothing is posted.

Depending on a setting, it either posts when it is sure or only proposes. A proposal waits for **Okay**, which shows you the text first. It never closes an issue by itself. The switches for it are in Settings.

## Settings

The top card counts how many switches are on and how many settings differ from their default. **Changed only** hides everything you never touched.

Below it, one card per group (for example Reviews, Usage and accounts). The brain decides which settings exist. Switches come first. Each one says in two short lines what happens when it is **On** and when it is **Off**, and the line that is true now is bright. Numbers, such as time limits, fold under **More settings** in their card.

A setting you changed gets an amber edge and a **Changed** badge, and **Reset** next to it puts that one back. **Reset all to defaults** lists every change first and asks before it does anything. The brain keeps a copy of your current values, so a reset can be undone by hand.

**Who does what** chooses Auto or a configured provider/model for Reviewer, Quick and Live, and shows why each job goes where (see Models). Fixed picks show their optional fallback switch; Auto picks show what would be chosen now. Commands, login folders, meter files, model tiers and tools are configured only on the PC, never from the panel. Older brains can keep their own model settings. Other settings control how many jobs run side by side. **Look** switches the page between dark, light and your system's choice; it is kept in this browser only.

A change is saved at once. The agents read it on their next check, so a running job is not changed halfway.

Under the settings, "Where this runs" shows the address of the panel on this PC and on your phone.

## Pause reviews, Stop reviews and Undo

The review card at the bottom of the sidebar has one control for reviews. On a phone it sits at the top right of the header.

- **Pause reviews**: a running review finishes and nothing new starts. Gentle.
- **Resume reviews**: turns reviews back on when they are paused or stopped.
- **Stop reviews**: ends the review that is running now. When something is running it asks first, because the work in progress is lost and it counts as a failed try. If nothing is running it simply keeps reviews off.

After a pause or resume the message at the bottom has an **Undo** button for about ten seconds. The review base and Docker have their own switches under Settings › Upkeep. Clicking the state it is already in does nothing.

## The GitHub limit pause

GitHub limits how many calls you may make. When a limit runs out, the starter reviewer stops asking GitHub until it resets. They write one line in their log, the panel shows one card ("GitHub's limit is used up, so GitHub checks pause until a time"), and the checks start again by themselves when the time comes. Jobs that are already running carry on. Without this pause, every five minute check would fail and write the same error.

There is one limit that is easy to miss. Search has its own small budget. `gh issue list --assignee X --label Y` and `gh pr list --author X` look like simple lists, but `gh` turns those filters into a GitHub search. The search budget runs out long before the main one, and it does not show as an empty bucket in `gh api rate_limit`. In that case the pause waits 15 minutes and then tries once.

That is why the starter reviewer avoids search. It lists the open pull requests and keep your own in code, instead of using `--author`. If you write your own brain, do the same.

## Activity

Everything the agents and you did, newest first, grouped by day. Filters: Everything, Reviews, Autopilot, and Your actions. The page shows the last two days. **Show 7 days** and **Show 30 days** load more. **Review log** opens the raw log in a window.

The agents check the same things every ten minutes, so a problem that stays would write the same line again and again. Neighbouring identical lines from the same source on the same day are folded into one row. It shows the newest time, how many times it came, and the time span, for example "×11 · 04:44 to 06:23".

## Phone access

The panel can also be opened from your phone. It is opt-in: you set `phone` in the config with your Tailscale address and your Tailscale login. The server then listens on that address too, asks Tailscale who is calling, and lets in only your own devices. Everyone else on your tailnet gets a refusal. The phone door appears as a "Phone" chip in Health.

On a phone the menu moves to the bottom, rows stack, and every button is at least 44 pixels high. You can add the page to the home screen to open it full screen. The README has the steps, including the optional HTTPS.

## Setup and demo mode

With no brain set, or when the one set never starts, the panel opens on **Setup**, a short page that says so and shows the brain's error. Add a brain to `config.json` and restart the panel.

`node server/server.mjs --demo` serves made-up data. Its buttons change only the demo, and nothing is written to disk.
