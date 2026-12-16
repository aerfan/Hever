# Hever

[![Check](https://github.com/suv0/pitwall/actions/workflows/check.yml/badge.svg?branch=main)](https://github.com/suv0/pitwall/actions/workflows/check.yml)
[![Latest release](https://img.shields.io/github/v/release/suv0/pitwall?sort=semver)](https://github.com/suv0/pitwall/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Windows, macOS, Linux](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey)

**See what your AI coding agents are doing, why work is waiting and where you need to step in.**

Monitor pull requests and prioritize AI reviews from a local dashboard. The desktop app adds a tray icon and notifications. Available controls depend on the connected automation.

**[Download Hever](https://github.com/suv0/pitwall/releases/latest)** · [Try the demo with sample data](#quick-start-demo-one-command) · [Connect a repository](#use-it-with-your-own-repo)

1. Install Node.js 20.11 or newer. Choose Windows `.exe`, macOS `.dmg` or Linux `.AppImage` or `.deb`. The installers are [unsigned](app/README.md).
2. Open Hever and point it at a brain, for example the [minimal brain](examples/minimal-brain.mjs) for a read-only view. GitHub access requires your own credentials.
3. For automated reviews, set up the [starter reviewer](reviewer/README.md) and try `node reviewer/tick.mjs --plan` before you schedule it. AI usage counts toward your account limits.

**Set up the reviewer: see [docs/setup.md](docs/setup.md).** One script installs the panel and the reviewer as services and creates the config files you need.

The dashboard reads state and sends a limited set of commands to a local controller, called a [brain](#write-your-own-brain). You can bring your own automation. The demo below uses sample data.

<p align="center"><img src="docs/demo.gif" alt="Walkthrough of the panel in demo mode: Overview with needs-you cards, Pause all and its Undo, stopping one running review, the Reviewer page, Settings with a switch, a number and Reset all, and the How it works page" width="900"></p>
<p align="center"><sub>Demo mode, made-up data. <a href="docs/demo.mp4">MP4 version</a>.</sub></p>

## How it works

<p align="center"><img src="docs/loop.svg" alt="One round: a PR is pushed, the review watcher picks it, the review runs on your PC, the verdict is posted, and you merge. A change request sends it back to the author." width="900"></p>

The **How it works** page in the panel shows this round with the lit step moving through it, then one card per part with a sample of what it looks like and three short answers: what it does, when it acts, and which switch controls it. A small "?" next to each main heading in the panel jumps to its card. The full text is in [docs/how-it-works.md](docs/how-it-works.md).

<p align="center"><img src="docs/help.png" alt="How it works page in demo mode: the round from push to merge, who talks to whom, and a card per part with a sample and what, when and which switch" width="640">&nbsp;<img src="docs/phone/help.png" alt="How it works on a phone: the round as a list of steps, each with who does it" width="200"></p>

## What it does

- **Needs you first.** Only things a person can act on, each with who is on it (fixing itself, waiting on someone, needs you) and one safe button. When every health check is fine they fold into one line.
- **Steer the agents.** Pause, resume or stop each part or all of them, with Undo on a pause. Stop or skip a single review from its row; a stop always asks first.
- **See who and why.** Every PR shows who opened it, each waiting PR says what happens to it next, and a daily job limit shows when the next job can start.
- **Choose who does what.** Reviewer, Quick and Live can use Auto or a configured provider/model. Claude accounts and capable local CLIs such as Codex compete per job; Auto considers tools, model tiers, capacity and pacing. A provider marked [legwork only](core/README.md#short-tasks-and-local-decisions) is restricted to bounded public or synthetic summaries. Fixed picks wait unless you turn on fallback.
- **Change how the agents work.** Settings lists the brain's own rules as plain settings (time limits, retries, how many reviews run at once, usage levels, pop-ups), each a number or an On/Off switch that the agents read on their next check.
- **Dark or light.** A switch under the page list goes Dark, Light or Match system and remembers your choice; every colour pair passes WCAG AA in both.
- **Up next and Issue sync.** Pick which reviews go first and in what order; a daily sync checks your open issues against the newest docs and proposes changes for your Okay.
- **Honest when it's not live.** If the server stops answering, the page dims and says when it last updated, instead of showing an old all-clear.
- **Desk and phone.** On a phone the menu moves to the bottom, rows stack and every button is at least 44 pixels. Add it to the home screen and it opens full screen with its own icon.

<p align="center"><img src="docs/overview.png" alt="Overview in demo mode: one needs-you card, the running reviews, and each account's limits" width="640">&nbsp;<img src="docs/phone.png" alt="Overview on a phone: needs-you cards with their buttons, and the page menu at the bottom of the screen" width="200"></p>
<p align="center"><img src="docs/settings.png" alt="Settings page in demo mode: a summary of switches on and settings changed with Reset all to defaults, then one card per group where each switch says what On and Off do" width="430"></p>

<p align="center"><img src="docs/how-it-works.svg" alt="Animated diagram: the server reads the brain's state, the tray turns amber and Windows shows a notification when something breaks, and a button press sends a whitelisted command back" width="900"></p>

## Quick start (demo, one command)

Needs Node 20.11 or newer. No npm install. Same command on Windows, macOS and Linux.

```powershell
node server/server.mjs --demo
```

Open **http://127.0.0.1:47810**. It must be `127.0.0.1`: the server turns away `localhost` on purpose (see Security model).

To run the real reviewer on your own repos, follow [docs/setup.md](docs/setup.md).

Demo mode serves a made-up but realistic state: needs-you cards, running reviews, 14 days of history, accounts, activity and logs. The buttons change only that state, in memory. The demo writes no files, starts no phone access and doesn't touch any real panel running on 47800. `PITWALL_DEMO=1` does the same as `--demo`, and `--port 5000` picks another port.

## Write your own brain

A brain is any command that:

1. prints the state as one JSON object when called with `--json` (every 10 seconds, so cache slow calls), and
2. carries out `pause`, `resume`, `stop`, `review`, `review-stop`, `fix`, `meter`, `defaults` or `set` with checked arguments, printing one line for the toast. It can also take `order` for the Up next list (see `upNext`). The optional Issue sync card (see `issueSync`) uses `sync` and `sync-apply`.

Every field is optional. Start with a few cards and chips, then add more. The full contract is in [docs/state-schema.md](docs/state-schema.md).

[`examples/minimal-brain.mjs`](examples/minimal-brain.mjs) is a working brain of about 100 lines. It watches one GitHub repository through the `gh` CLI:

- Failing checks become "Needs you" cards.
- PRs that have waited a long time for review become "Waiting on someone" cards.
- CI runs show in Activity.

```powershell
$env:BRAIN_REPO = "cli/cli"
node examples/minimal-brain.mjs --json
```

Then point the panel at it in `config.json` (next section) and start `node server/server.mjs`.

## Use it with your own repo

The quickest way is [docs/setup.md](docs/setup.md): `scripts/install-service.sh` (macOS, Linux) or `scripts/install-task.ps1` (Windows) installs both services and creates the config files. The steps below do the same by hand.

The panel only shows state; the work is done by a **brain**. [`reviewer/`](reviewer/README.md) is a starter brain you can run on your own repository: it reviews your open PRs on a schedule with token-saving defaults. It sorts each PR into a lane and picks a model for it, reviews only what changed since the last review, lightens huge PRs, and can add a Codex second look under one weekly cap. It uses `gh` and a provider you sign in to, with a `brain.mjs` that feeds the panel. It is a dry run until you set `"post": true`.

1. Follow [reviewer/README.md](reviewer/README.md): copy the example config, set your repos and `trustedAuthors`, and try `node reviewer/tick.mjs --plan`.
2. Schedule `node reviewer/tick.mjs` every 5 minutes.
3. Set `"brain": ["node", "/path/to/pitwall/reviewer/brain.mjs"]` in `config.json` and start the panel with `node server/server.mjs`. Open http://127.0.0.1:47800.

With no brain set, the panel opens on a short page that says so.

To keep the panel and the reviewer running: on Windows run `scripts/install-task.ps1`, on macOS and Linux run `scripts/install-service.sh` (launchd agents or systemd user units; `--remove` takes them away, `--panel-only` installs only the panel, `--dry-run` shows what it would do).

Read the reviewer's [Safety section](reviewer/README.md#safety) before you set `"post": true`: a diff is text that tries to steer a model, so by default it only reviews PRs from the people you list in `trustedAuthors`.

**Provider choices stay local.** Define providers, models, editable tiers, tools, meters and CLI argument lists in the route config. Settings > Who does what can select only a pair already defined there. Auto chooses suitable providers; a fixed pair waits if unavailable unless fallback is on. Existing Claude account configurations still work. See [core/README.md](core/README.md) for examples and compatibility. Quick and Live are available to brains that route those kinds of work; the starter does not launch interactive sessions.

## Config

`config.json` lives in the data folder, `~/.claude/control-panel` by default, or wherever `PITWALL_DATA` points. Runtime files go there too: `port.txt`, `door.json`, `usage-history.jsonl` and `needs-seen.json`. [`config.example.json`](config.example.json) has every key.

| Key | What it does |
| --- | --- |
| `brain` | The brain command as an array, e.g. `["node", "/path/to/pitwall/reviewer/brain.mjs", "--config", "/path/to/reviewer.config.json"]`. Without it the panel shows a short no-brain page. (An older setup with `~/.claude/autopilot/ap.mjs` is still picked up when no brain is set.) |
| `port` | First port to try (default 47800). The next free one is used if it's taken. |
| `ui.title` | The name in the menu, window and tab. |
| `ui.tzOffsetHours`, `ui.tzLabel`, `ui.tzName` | The fixed time zone used for every time on the page, e.g. `6`, `"BD"`, `"Bangladesh time"`. Default UTC. |
| `ui.hour12` | `true` shows times on a 12-hour clock, like `10:47 PM`. Default `false`, a 24-hour clock. |
| `ui.links.pr`, `ui.links.issue` | Link templates with `{repo}` and `{n}`, e.g. `"https://github.com/your-org/{repo}/pull/{n}"`. Without them, numbers show as plain text. |
| `ui.links.defaultRepo`, `ui.links.stripPrefix` | The repo used when an item names none, and a prefix trimmed from repo names before they're shown. |
| `ui.tokenHint` | A command shown when an account's login has expired. `{dir}`, `{email}` and `{key}` are filled in. |
| `setKeys` | More setting keys the `set` verb may change, on top of the built-in ones. |
| `keeperTask` | Name of a Windows scheduled task whose last result shows as a health chip. |
| `phone` | Phone access over Tailscale (see Security model). Leave it out to turn phone access off. |
| `paths` | Log folders, read when the brain doesn't send its own history. `paths.reviewRunPattern` is a regex for review run folder names (group 1 the repo, group 2 the PR number; default `^(.+)-([0-9]+)$`). |

## Phone: add it to the home screen

With phone access on (see Security model), open the panel in Safari on iPhone or Chrome on Android and choose **Add to Home Screen**. It opens full screen with the Hever icon, like an app. There is no App Store app: the phone is a remote control for the server on your computer.

Every page on a phone (demo mode, made-up data):

<p align="center"><img src="docs/phone/overview.png" alt="Overview on a phone: a needs-you card with its buttons and the running reviews" width="180">&nbsp;<img src="docs/phone/reviews.png" alt="Reviews on a phone: the review watcher switch and the waiting PRs" width="180"></p>
<p align="center"><img src="docs/phone/accounts.png" alt="Limits on a phone: each account's 5-hour and weekly use with Auto, Prefer, Avoid and Off" width="180">&nbsp;<img src="docs/phone/activity.png" alt="Activity on a phone: what the agents did, newest first" width="180">&nbsp;<img src="docs/phone/settings.png" alt="Settings on a phone: the summary card and switches that say what On and Off do" width="180"></p>

### Phone over HTTPS (optional)

The phone door is plain HTTP over Tailscale's encrypted tunnel. For `https://<your-pc>.<tailnet>.ts.net` (needed for some home-screen features), a tailnet admin first turns on **HTTPS Certificates** in the Tailscale admin console (DNS page, Enable HTTPS). Then run `node scripts/phone-https.mjs`: it checks the tailnet has a certificate domain and runs `tailscale serve --bg --https=443` to the panel. Without certificates it changes nothing and says what to enable. The server lets a request that comes through `tailscale serve` in only when its `Tailscale-User-Login` header equals `phone.ownerLogin`; anyone else gets 403. `node scripts/phone-https.mjs --off` turns it off.

## Desktop app (Windows, macOS, Linux)

Download the installer for your system from the [latest release](https://github.com/suv0/pitwall/releases/latest). They are built by GitHub Actions on every `v*` tag: Windows `.exe`/`.msi`, macOS `.dmg` (Apple silicon and Intel), Linux `.AppImage` and `.deb`. They are unsigned; [app/README.md](app/README.md) has the one-time step to open them on Windows and macOS. The app needs Node 20.11+ on the machine and starts the bundled panel server if none is running.

### Build it yourself

The page works in any browser. The Tauri 2 shell in `app/` adds a window, a tray icon with a status dot, a tray menu, Windows notifications and start at logon. It needs Rust, Node and the platform build tools (MSVC on Windows, Xcode command line tools on macOS, WebKitGTK and libayatana-appindicator on Linux; see [app/README.md](app/README.md)).

```powershell
cd app; npm install; npx tauri build
```

A release build takes 10 to 25 minutes because of LTO. `cargo build` is quicker for trying changes. Keep the server running with the scheduled task in `scripts/install-task.ps1`.

The Windows installer is per-user (no admin). The app finds a running server through `port.txt` in the data folder (`~/.claude/control-panel`, or `PITWALL_DATA`), and otherwise starts one: `PITWALL_SERVER` if set, else the copy bundled in the app.

## Security model

- **Local only.** The server listens on 127.0.0.1. It refuses any request whose `Host` isn't exactly `127.0.0.1:<port>`, which blocks DNS-rebinding pages. It refuses a POST whose `Origin` doesn't match.
- **No framing.** Every response says `X-Frame-Options: DENY` and `frame-ancestors 'none'`, so another site can't put the panel in a hidden frame and trick a click.
- **Whitelisted commands.** The page can't run anything. `/api/do` accepts only the verbs in the [Verbs table](docs/state-schema.md#verbs), and checks every argument (part names, numbers, known setting keys, short plain values) before it calls the brain. The brain is started without a shell, so arguments are never parsed as shell text.
- **Local provider configuration.** The panel can pick known provider/model pairs, but cannot supply commands, tools, login folders or meter paths. Runners resolve executable settings locally, pass argument arrays without a shell and enforce timeouts.
- **No dangerous buttons.** There's no approve, merge or dismiss. Stop asks first, and a button that would do nothing is disabled.
- **Phone access is opt-in and owner-only.** With `phone` set, the same server also listens on this PC's Tailscale address. It asks `tailscale whois` who each caller is, and lets in only the owner's own untagged devices. Everyone else on the tailnet gets 403. Tailscale's WireGuard encrypts the traffic.
- **Logs are read only from known folders,** by names that are checked first.
- **The reviewer reads other people's text.** A PR's diff and title go into a prompt. Only PRs from `trustedAuthors` are reviewed, and the Claude runner gets read-only tools; see the reviewer's Safety section.
- **Demo mode writes nothing,** starts no phone access and calls no outside tools.

## What is in here

| Path | What it is |
| --- | --- |
| `server/server.mjs` | Plain Node server, no packages: the page, a JSON API, server-sent events and the brain calls. |
| `server/index.html` | The whole interface: Home, Work (Running, Up next, Done), Agents (Reviewer), Usage (Providers, Insights), Settings, How it works, a Cmd or Ctrl K command menu, and a short no-brain page. |
| `server/demo.mjs` | The made-up state for `--demo`. |
| `server/door.mjs` | The phone door on the Tailscale address. |
| `reviewer/` | The starter PR reviewer and its brain: lanes, delta re-reviews, an optional Codex second look ([README](reviewer/README.md)). |
| `brains/` | `both.mjs`, kept so an older config that points at it keeps working; it runs the reviewer brain. |
| `core/` | Shared provider routing, role choices, usage meters and pacing ([README](core/README.md)). |
| `examples/minimal-brain.mjs` | A small working brain (GitHub PRs and CI through `gh`). |
| `docs/state-schema.md` | The brain contract. |
| `docs/how-it-works.md` | What each part does and what each button does. Also shown in the panel. |
| `app/` | The Tauri 2 desktop shell. |
| `scripts/` | The installers for the panel and the reviewer (`install-task.ps1` for Windows, `install-service.sh` for macOS and Linux; see [docs/setup.md](docs/setup.md)), the icon makers and the demo recorder (`record-demo.mjs`, uses playwright-core and ffmpeg). |
| `server/static/` | The home-screen manifest icons. |
| `.github/workflows/` | `check.yml` on every push, `release.yml` builds the desktop installers on a tag. |

## Credit

Hever is a fork of [Pitwall](https://github.com/suv0/pitwall). This fork keeps only the PR reviewer and its panel.

## Contributing

Bug reports, ideas and pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) first: `main` only changes through pull requests that pass Check. Please follow the [Code of Conduct](CODE_OF_CONDUCT.md), and report security problems privately as [SECURITY.md](SECURITY.md) explains. What changed in each version is in [CHANGELOG.md](CHANGELOG.md).

## License

MIT, see [LICENSE](LICENSE).
