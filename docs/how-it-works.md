# What Hever does and how

![One round: a PR is pushed, the review watcher picks it, reviews it on your computer, posts a verdict when checks pass, and you merge it](loop.svg)

Hever reviews pull requests in the background. This dashboard shows what it is doing, tells you when a person is needed, and gives you a few safe buttons to steer it. The "?" next to a heading jumps to the matching part here.

If Hever stops answering, the page dims and says when the last update came. It never shows "all good" while it is not live.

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

Your configured providers can report their limits. Claude subscription accounts have 5-hour and weekly windows; other providers use the meter you configure, or show unknown room when they have no meter. Models › Providers shows the readings, with each provider's caps inside its card.

For each Claude account the page shows two bars, one for 5 hours and one for the week, and when each resets.

The **caps** keep an account from being filled up. A mark on the bar shows the cap. All configured providers are peers: any can produce a review or take another role when its model and tools meet the job's requirements.

**Read limits now** reads all accounts again. It takes one to three minutes and works at most once every five minutes. Without a press the limits are read about every 30 minutes. A chart shows each account's weekly use over the last 7 days.

**Who does what** on Models › Providers lists Reviewer, Quick and Live. Each role can use Auto or a fixed provider/model, and Models summarizes those choices. With the provider engine on, it also shows **Right now a new job would go to**, a few sample jobs (a light review, a critical review, a screen review and so on) with the provider and model each would get and why, and **Recent decisions**, its last real choices with the time and the PR. Open any line to see every provider it compared, with its score or why it could not take the job. The provider list shows configured models, their tiers and available room; Auto previews show representative choices and the reasons for them.

**Where it went** answers "this account is at 70%: what took it?". For each account and each of its windows (5 hours, week) a bar splits the reading by kind of job (review, PR map and so on, one colour each) and grey for Other: your own sessions and anything not logged. Under the bar the PRs are ranked by how much they used, with their percent and dollars. The parts always add up to the reading. When the logged jobs come to more than the reading, they are scaled down and the window says "estimated". It is worked out from the run logs at most every 5 minutes, and only while the page is open.

### If limits run low

Models shows one line above the provider cards. Most of the time it says "Limits fine: every job runs normally". When a limit is nearly full it names the jobs that now run differently and why, for example "Review 5 h is at 97%, resets 04:10, so 2 kinds of job changed". It also warns when, at the recent pace, a limit would run out before it resets.

With provider routing, Auto checks the tools and model tier the job needs, then compares suitable providers using capacity and pacing. It prefers the lowest available tier that meets the requirement. Known room comes before unknown room at the same tier. It can step down only to the job's configured floor, and otherwise waits with a reason and a reset time when known. It does not raise a small job's tier just to spend unused allowance.

A fixed role keeps its chosen provider/model and waits if it cannot run. The **Fall back to Auto** switch appears only for a fixed pick and is off by default. No provider is restricted to drafts because of its name, and screen reviews still need a provider configured with the required design tools.

A provider configured with a meter waits when that reading is stale or unreadable. A provider explicitly configured without a meter may run with unknown room.

## Health

A small line at the top of Reviews, one entry per check, such as GitHub. Green is fine, amber means look soon, red is broken. When every check is fine it says "All checks OK". Open it to see each one.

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

Hever posts to GitHub only when **Post reviews to GitHub** is on. Until then each review is only saved on your computer. Approving and requesting changes have their own switches.

## Settings

The top card counts how many switches are on and how many settings differ from their default. **Changed only** hides everything you never touched.

Below it, one card per group (for example Reviews, Usage and accounts). Switches come first. Each one says in two short lines what happens when it is **On** and when it is **Off**, and the line that is true now is bright. Numbers, such as time limits, fold under **More settings** in their card.

A setting you changed gets an amber edge and a **Changed** badge, and **Reset** next to it puts that one back. **Reset all to defaults** lists every change first and asks before it does anything. A copy of your current values is kept, so a reset can be undone by hand.

**Who does what** chooses Auto or a configured provider/model for Reviewer, Quick and Live, and shows why each job goes where (see Models). Fixed picks show their optional fallback switch; Auto picks show what would be chosen now. Commands, login folders, meter files, model tiers and tools are configured only on your computer, never from the panel. Other settings control how many jobs run side by side. **Look** switches the page between dark, light and your system's choice; it is kept in this browser only.

A change is saved at once. The agents read it on their next check, so a running job is not changed halfway.

## Pause reviews, Stop reviews and Undo

The review card at the bottom of the sidebar has one control for reviews.

- **Pause reviews**: a running review finishes and nothing new starts. Gentle.
- **Resume reviews**: turns reviews back on when they are paused or stopped.
- **Stop reviews**: ends the review that is running now. When something is running it asks first, because the work in progress is lost and it counts as a failed try. If nothing is running it simply keeps reviews off.

After a pause or resume the message at the bottom has an **Undo** button for about ten seconds. Clicking the state it is already in does nothing.

## The GitHub limit pause

GitHub limits how many calls you may make. When a limit runs out, Hever stops asking GitHub until it resets. The panel shows one card ("GitHub's limit is used up, so GitHub checks pause until a time"), and the checks start again by themselves when the time comes. Jobs that are already running carry on. Without this pause, every five minute check would fail and write the same error.

## Activity

Everything the agents and you did, newest first, grouped by day. Filters: Everything, Reviews and Your actions. The page shows the last two days. **Show 7 days** and **Show 30 days** load more. **Review log** opens the raw log in a window.

Hever checks the same things every few minutes, so a problem that stays would write the same line again and again. Neighbouring identical lines from the same source on the same day are folded into one row. It shows the newest time, how many times it came, and the time span, for example "×11 · 04:44 to 06:23".

