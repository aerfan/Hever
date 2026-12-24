# Hever

[![Check](https://github.com/aerfan/Hever/actions/workflows/check.yml/badge.svg?branch=main)](https://github.com/aerfan/Hever/actions/workflows/check.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Hever reviews your GitHub pull requests with the AI tools you already use, and shows the work on a dashboard on your own computer.

- Every 5 minutes it looks for new pull requests from the people you trust.
- It reviews them with Claude Code, Codex, Antigravity or a free NVIDIA model, using your own accounts.
- It saves each review on your computer. It posts to GitHub only after you turn posting on.
- You can pause it, choose what goes next, and approve a pull request from the dashboard.

<p align="center"><img src="docs/loop.svg" alt="A pull request is pushed, Hever picks it up, reviews it on your computer and posts the result, then you merge" width="900"></p>

<p align="center"><img src="docs/dashboard.png" alt="The Hever dashboard with made-up data: numbers for today, one card that needs you, and the reviews running now" width="900"></p>

## Try the demo

You need [Node.js](https://nodejs.org) 20.11 or newer. There is nothing else to install.

```bash
git clone https://github.com/aerfan/Hever.git
cd Hever
node server/server.mjs --demo
```

Open **http://127.0.0.1:47810**. The demo uses made-up data and changes nothing.

## Set it up for your repo

You also need `git`, the [GitHub CLI](https://cli.github.com) and at least one AI tool, signed in. Then run the installer from the `Hever` folder:

```bash
scripts/install-service.sh
```

On Windows:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\install-task.ps1
```

Add your repo and your teammates to `~/.hever/reviewer.config.json`, then open **http://127.0.0.1:47800**.

The [setup guide](docs/setup.md) has every step, plus updating, removing and fixing problems.

## Safety

- The dashboard is only reachable from your own computer.
- Only pull requests from the people in `trustedAuthors` are reviewed.
- The AI tools get read-only access. Hever itself does the posting.
- Your settings, logs and reviews stay in `~/.hever`, outside this repo. Hever never stores your passwords or keys.

## What is in this repo

| Folder | What it holds |
| --- | --- |
| `server/` | The dashboard: a small Node server and one page |
| `reviewer/` | The reviewer that runs every 5 minutes ([all settings](reviewer/README.md)) |
| `core/` | Choosing an AI tool and reading its usage ([provider list](core/README.md)) |
| `scripts/` | The installers and small checks |
| `docs/` | The setup guide and how each page works |
| `app/` | An optional desktop app with a tray icon ([how to build it](app/README.md)) |

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md). Report security problems as [SECURITY.md](SECURITY.md) explains.

## Credit and license

Hever started as a fork of [Pitwall](https://github.com/suv0/pitwall). Both use the [MIT License](LICENSE).
