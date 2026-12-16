# Set up the reviewer

This guide takes you from a fresh clone to a reviewer that checks your open pull requests every 5 minutes and shows its work on the Hever panel.

Two parts run on your computer:

- **The panel** (`server/server.mjs`) serves the page at http://127.0.0.1:47800.
- **The reviewer** (`reviewer/tick.mjs`) runs every 5 minutes. It lists open PRs, starts reviews with your AI CLIs and posts them through `gh`.

## 1. What you need

Required:

- **Node.js 20.11 or newer.** No `npm install` is needed.
- **git.**
- **The GitHub CLI, `gh`.** The reviewer reads PRs and posts reviews with it.

At least one AI CLI:

| Tool | What it is | Sign in with |
| --- | --- | --- |
| `claude` | Claude Code. The main reviewer by default. | run `claude`, then type `/login` |
| `codex` | OpenAI Codex CLI. | `codex login` |
| `agy` | Antigravity (Gemini models). | `agy login` |
| `opencode` | opencode, for the free NVIDIA models. | `opencode auth login` |

## 2. Clone the repo

```bash
git clone <repo URL> pitwall
cd pitwall
```

Keep the clone where it is. The services point at this folder. If you move it, run the install script again.

## 3. Run the install script

macOS or Linux:

```bash
scripts/install-service.sh
```

Windows (PowerShell):

```powershell
powershell -ExecutionPolicy Bypass -File scripts\install-task.ps1
```

The script does four things:

1. **Checks your tools.** It prints which of node, git, gh, claude, codex, agy and opencode it found, and whether gh, claude and codex are signed in. It never signs in for you and never reads key files. It stops only when node, git or gh is missing.
2. **Creates the config files that are missing.** It never overwrites a file that is already there.
   - `~/.claude/control-panel/` (the data folder)
   - `~/.claude/control-panel/reviewer.config.json`, copied from `reviewer/reviewer.config.example.json`, with `dataDir` set to `~/.claude/control-panel/reviewer`
   - `core/route.config.json`, copied from `core/route.config.example.json`
   - `~/.claude/control-panel/config.json`, with the panel's brain set to `reviewer/brain.mjs --config ~/.claude/control-panel/reviewer.config.json`
3. **Installs two services.**
   - macOS: the LaunchAgents `com.pitwall.panel` (always running) and `com.pitwall.reviewer` (every 300 seconds, and once at login).
   - Linux: `pitwall.service` (always running), and `pitwall-reviewer.service` with `pitwall-reviewer.timer` (every 5 minutes), all as systemd user units.
   - Windows: the scheduled tasks `Pitwall panel` and `Pitwall reviewer` (at logon and every 5 minutes).
4. **Prints what you still need to do.**

Options:

| macOS and Linux | Windows | What it does |
| --- | --- | --- |
| `--dry-run` | `-DryRun` | Prints the checks, the service files and the commands. Writes nothing and loads nothing. |
| `--panel-only` | `-PanelOnly` | Installs only the panel. Skips the reviewer service and the config files. |
| `--remove` | `-Remove` | Removes both services. Your data and config files stay. |

You can run the script again at any time. It rewrites the service files and reloads them.

On Linux, run `loginctl enable-linger "$USER"` once if the services should keep running while you are logged out.

## 4. Edit the reviewer config

Open `~/.claude/control-panel/reviewer.config.json`. A small working example:

```json
{
  "repos": ["your-org/your-repo"],
  "trustedAuthors": ["your-github-login", "a-teammate"],
  "checkouts": { "your-org/your-repo": "~/work/your-repo-review" },
  "post": false,
  "approve": false,
  "requestChanges": false,
  "maxParallel": 2,
  "dataDir": "~/.claude/control-panel/reviewer",
  "models": { "words": "sonnet", "light": "sonnet", "screens": "opus", "critical": "opus" }
}
```

What each key does:

- **`repos`**: the repos to watch, as `owner/name`.
- **`trustedAuthors`**: only PRs opened by these GitHub logins are reviewed. **If this list is empty, nothing is reviewed.**
- **`checkouts`**: optional. A throwaway clone for each repo, so the model can read the whole code, not only the diff. Make it with `git clone` first, and never point it at a clone you work in. The reviewer fetches each PR into it and switches to it.
- **`post`**: `false` is a dry run. Each review is saved as `review.md` in its run folder and nothing goes to GitHub. Set it to `true` once you like the reviews.
- **`approve`**: with `true`, a posted review whose verdict is `LOOKS_GOOD` is sent as an approval instead of a comment.
- **`requestChanges`**: with `true`, a posted review with blockers is sent as "changes requested". Set `"requestChangesOn": "concerns"` to send concerns that way too; by default a review with concerns is a comment, so small points never block merging.
- **`withdrawOnPush`**: `true` by default. When a PR gets new commits, the reviewer dismisses its own older approvals and change requests at once, and each new review dismisses every older one it replaces, so only the current review stands.
- **`maxParallel`**: how many reviews run at once.
- **`models`**: the Claude model for each lane (`words` for docs, `light` for small code, `screens` for UI files, `critical` for risky or very large changes).

Every key is described in [reviewer/README.md](../reviewer/README.md#config-keys). Settings you change on the panel are saved in `~/.claude/control-panel/reviewer/settings.json`, and they win over this file.

Check your config without starting anything:

```bash
node reviewer/tick.mjs --config ~/.claude/control-panel/reviewer.config.json --plan
```

It prints which PRs it would review, with which model, and why it skips the others.

## 5. Choose your providers

`core/route.config.json` lists the AI tools the reviewer may use. It stays on your computer and is not tracked by git. The panel can choose only from the providers listed here.

- **Claude** works with the example as it is. It uses your normal Claude Code sign-in (`configDir` `~/.claude`).
- **Codex, Antigravity and NVIDIA** each need a provider entry with the right `command`. The Codex command in the example is a placeholder. Fix it or remove it.

A Codex entry that reviews read-only:

```json
{
  "id": "codex",
  "label": "Codex",
  "kind": "cli",
  "models": [{ "id": "<a Codex model>", "tier": 4, "kinds": ["review"] }],
  "tools": ["read"],
  "command": ["codex", "exec", "--json", "-m", "{model}", "-s", "read-only", "-C", "{cwd}", "--skip-git-repo-check", "-o", "{outFile}", "-"],
  "input": "stdin",
  "timeoutSeconds": 2700
}
```

For Antigravity and NVIDIA, the repo has two small wrappers: `reviewer/quiet-run.mjs` runs `agy`, and `reviewer/opencode-run.mjs` runs `opencode`. Use the provider ids `agy` and `nvidia`, so the panel shows their usage and logos. The shape:

```json
{
  "id": "agy",
  "label": "Antigravity",
  "kind": "cli",
  "models": [{ "id": "<an Antigravity model>", "tier": 4, "kinds": ["review"] }],
  "tools": ["read"],
  "command": ["node", "/path/to/pitwall/reviewer/quiet-run.mjs", "agy", "--model", "{model}", "--mode", "plan", "--sandbox", "--add-dir", "{cwd}", "--print-timeout", "25m", "-p", "{prompt}"],
  "input": "file",
  "timeoutSeconds": 2700
},
{
  "id": "nvidia",
  "label": "NVIDIA (free)",
  "kind": "cli",
  "daily": true,
  "models": [{ "id": "nvidia/nvidia/nemotron-3-ultra-550b-a55b", "tier": 3, "kinds": ["review"] }],
  "tools": ["read"],
  "command": ["node", "/path/to/pitwall/reviewer/opencode-run.mjs", "opencode", "run", "--agent", "plan", "--archived", "-m", "{model}", "-f", "{promptFile}", "Follow the attached review instructions. Reply with the review only, starting with VERDICT:."],
  "input": "file",
  "timeoutSeconds": 2700
}
```

Use full paths when a command is not on the service's PATH. The services add the node folder, `/opt/homebrew/bin`, `~/.local/bin`, `/usr/local/bin`, `/usr/bin` and `/bin`.

A provider other than Claude reviews only when the reviewer can read its usage:

- For Codex, the command must run `codex`. For Antigravity, it must run `agy` (directly or through `quiet-run.mjs`).
- Any other provider needs `"daily": true`. It may then do up to 10 reviews a day, a number you can change on the panel.
- A provider with no usage reading is skipped.

On the panel, **Models › Review order** sets who reviews first:

- Drag the rows, or use the arrows, then save. The switch on each row turns a provider off, and a provider that is off is never used.
- A provider above Claude reviews first. When it has no room, the next providers and then Claude take over only if **Fall back when Claude is full** is on (Settings). With that switch off, the review waits.
- A provider below Claude reviews only when Claude is full, and only when **Fall back when Claude is full** is on.
- With Claude switched off, only the providers in the order review. More on providers, tiers and tools: [core/README.md](../core/README.md) and [reviewer/README.md](../reviewer/README.md#provider-routing).

## 6. Sign in to the tools

Run each sign-in yourself, in a normal terminal:

```bash
gh auth login
claude
codex login
agy login
opencode auth login
```

Inside `claude`, type `/login`. Sign in only to the tools you use. Run the install script again to see the checks.

## 7. Open the panel

Open **http://127.0.0.1:47800**. Use `127.0.0.1`: the server turns away `localhost` on purpose.

## 8. Start the first review

- If reviews are paused, press **Resume**.
- To review one PR now, go to **Reviews**, use **Queue a PR**, and press **Queue review**. It goes first on the next tick.
- To review only the PRs you pick, turn on **Review only PRs I queue** in **Settings › Reviews**. Automatic reviews stop, a PR added with **Queue a PR** still starts at once, and Up next says why the others wait. Pause and Stop still stop everything.
- On macOS, **Resume** wakes the reviewer within a second, and a settings change wakes it after about 10 seconds. A queued PR starts on the next tick, within 5 minutes.

To run a tick by hand:

```bash
node reviewer/tick.mjs --config ~/.claude/control-panel/reviewer.config.json
```

The reviewer service runs a tick as soon as it is installed. Until you edit the config, `reviewer-tick.out` may show errors about the example repo. That is expected.

## Check names against the code (optional)

When your PRs change documents that a separate code repository follows, the reviewer can look up the names a PR mentions (routes, tables, columns, fields, events, settings, error codes, job names) in a read-only copy of that code. It does its own review first. Any mismatch goes under a last heading, **Code differs**, as information: the documents lead and the code follows, so a mismatch never blocks the merge or changes the verdict.

1. Clone the code once, shallow, on the branch to follow:

   ```bash
   git clone --depth 1 --single-branch --branch development <url of the code repo> ~/.hever/monorepo
   ```

2. Optional: set another folder or branch in the reviewer config, `"code": { "path": "~/.hever/monorepo", "branch": "development" }`. The panel shows both but can't change them.
3. Turn on **Settings › Reviews › Check names against the code**.

Before a review, the reviewer updates the copy from `origin` at most every 10 minutes (`git fetch --depth 1`, then a detached checkout) and names the commit in the prompt. If the copy is missing or the update fails, the review runs without the code check and the log says why. Claude reads the copy through `--add-dir` with its read-only tools, and Codex through its read-only sandbox. Antigravity and NVIDIA (opencode) reviews and second looks skip the check.

## Where things live

| What | Where |
| --- | --- |
| Panel config | `~/.claude/control-panel/config.json` |
| Reviewer config | `~/.claude/control-panel/reviewer.config.json` |
| Provider list | `core/route.config.json` in the repo |
| Reviewer state, panel settings | `~/.claude/control-panel/reviewer/` (`state.json`, `settings.json`) |
| Reviewer log | `~/.claude/control-panel/reviewer/reviewer.log` |
| Each review run | `~/.claude/control-panel/reviewer/runs/<run>/` (`review.md` is the review) |
| Output of each scheduled tick | macOS and Linux: `~/.claude/control-panel/reviewer-tick.out` |
| Panel log | macOS: `~/Library/Logs/pitwall.log`. Linux: `journalctl --user -u pitwall -f` |

## Update

```bash
git pull
```

- **Reviewer code** is used on the next tick.
- **The panel page** changes when you reload it.
- **`server/server.mjs`** needs a restart. Run the install script again, or restart the panel service:
  - macOS: `launchctl kickstart -k gui/$(id -u)/com.pitwall.panel`
  - Linux: `systemctl --user restart pitwall.service`
  - Windows: `Stop-ScheduledTask -TaskName "Pitwall panel"`, then `Start-ScheduledTask -TaskName "Pitwall panel"`

## Uninstall

```bash
scripts/install-service.sh --remove
```

On Windows: `scripts\install-task.ps1 -Remove`.

This removes the services only. To delete everything, also delete `~/.claude/control-panel/` and the clone.

## Troubleshooting

**Reviews do not start.**

- Check that `trustedAuthors` lists the PR's author. Drafts and PRs with a `skipLabels` label are skipped.
- Reviews may be paused. Press **Resume**.
- A cap may be reached, such as `caps.startsPer24h` (40 starts in 24 hours by default), or a provider's usage limit.
- Every checkout may be busy. One review runs in each checkout at a time.
- Read the end of `~/.claude/control-panel/reviewer-tick.out` and `~/.claude/control-panel/reviewer/reviewer.log`. A GitHub error or a used-up GitHub limit shows there. A used-up limit pauses checks until it refills.
- Run the tick by hand with `--plan` to see why each PR waits.

**A provider is never used.**

- It may be switched off in **Models › Review order**.
- It may be below Claude in the order while **Fall back when Claude is full** is off.
- Its usage may not be readable (see section 5), so it is skipped.
- It may be signed out. Run its sign-in again (section 6).
- Its entry in `core/route.config.json` may be missing, or its command may not be found on the service's PATH. Use a full path.

**The panel does not open.**

- Use `http://127.0.0.1:47800`, not `localhost`.
- If port 47800 was taken, the panel uses the next free port. It writes the port to `~/.claude/control-panel/port.txt`.
- Read the panel log (see Where things live).

**The panel shows "No brain is set".**

- `~/.claude/control-panel/config.json` has no `brain`. Set it to `["node", "/path/to/pitwall/reviewer/brain.mjs", "--config", "/path/to/reviewer.config.json"]`, with the same config path the reviewer service uses.
