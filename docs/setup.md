# Set up Hever

This takes about 10 minutes. Nothing is posted to GitHub until step 5.

## 1. Install the tools

You need these three:

- [Node.js](https://nodejs.org) 20.11 or newer
- [git](https://git-scm.com)
- [GitHub CLI](https://cli.github.com). Sign in with `gh auth login`.

You also need at least one AI tool:

| Tool | Command | How to sign in |
| --- | --- | --- |
| Claude Code (used by default) | `claude` | Run `claude`, then type `/login` |
| Codex | `codex` | `codex login` |
| Antigravity | `agy` | `agy login` |
| opencode, for free NVIDIA models | `opencode` | `opencode auth login` |

## 2. Download and install Hever

```bash
git clone https://github.com/aerfan/Hever.git
cd Hever
scripts/install-service.sh
```

On Windows, run this instead of the last line:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\install-task.ps1
```

The installer checks your tools, creates your settings in `~/.hever`, and starts Hever in the background. Hever also starts by itself when you log in. Keep the `Hever` folder where it is, because Hever runs from it.

To see what the installer would do first, add `--dry-run` (`-DryRun` on Windows).

## 3. Choose your repo

Open `~/.hever/reviewer.config.json` and change these two lines:

```json
"repos": ["your-org/your-repo"],
"trustedAuthors": ["a-teammate"],
```

- `repos` is the repo to watch, written as `owner/name`.
- `trustedAuthors` is the GitHub usernames whose pull requests Hever may review. Hever ignores everyone else.

Hever skips your own pull requests. To review them too, add your username to `trustedAuthors` and set `"ownPrs": true`.

Check it:

```bash
node reviewer/tick.mjs --plan
```

This lists what Hever would review, and why it skips the rest. It starts nothing.

## 4. Open the dashboard

Go to **http://127.0.0.1:47800**. Type `127.0.0.1`, because `localhost` does not work.

The first reviews start within 5 minutes. To start one now, go to **Reviews**, type the number in **Queue a PR** and press **Queue review**.

Each review is saved as `review.md` in its own folder under `~/.hever/reviewer/runs/`. Read a few and see if you like them.

## 5. Turn on posting

When you are happy with the reviews, open **Settings** and turn on **Post reviews to GitHub**. Hever then posts with your GitHub account. **Approve when it looks good** and **Request changes when it finds problems** are separate switches. Both are off at first.

That is all you need.

## Optional extras

### Let the AI read the whole repo

Without this, the AI sees only the changed lines. Make a separate copy of your repo for Hever, never the one you work in:

```bash
git clone https://github.com/your-org/your-repo.git ~/.hever/checkouts/your-repo
```

Then set this in `~/.hever/reviewer.config.json`:

```json
"checkouts": { "your-org/your-repo": "~/.hever/checkouts/your-repo" }
```

### Use more than one AI tool

`~/.hever/route.config.json` lists the tools Hever may use. All four are in it already.

1. Remove the tools you don't have.
2. Check that the model names are ones your account can use.
3. On the dashboard, open **Models › Review order** to choose who reviews first.
4. Turn on **Fall back when Claude is full** in Settings, so another tool takes over when Claude reaches its limit.

Codex can also check each review. Turn on **Codex gives second looks** in Settings. When that works, turn on **Post only when both looks are done**.

More detail: [provider list](../core/README.md).

### Check names against your code

If your pull requests change documents that describe code in another repo, Hever can look up the names they mention.

```bash
git clone --depth 1 --single-branch --branch main https://github.com/your-org/your-code.git ~/.hever/monorepo
```

Set `"code": { "path": "~/.hever/monorepo", "branch": "main" }` in `~/.hever/reviewer.config.json`, then turn on **Settings › Check names against the code**.

### Change the time zone

Open `~/.hever/config.json` and set `tzOffsetHours`, `tzLabel` and `hour12` under `ui`. Then restart the dashboard by running the installer again.

## Update

From the `Hever` folder:

```bash
git pull
scripts/install-service.sh
```

On Windows, run `install-task.ps1` as in step 2. Your settings are kept.

## Remove

```bash
scripts/install-service.sh --remove
```

On Windows, add `-Remove` to the command in step 2. This stops Hever and keeps your data. To remove everything, delete `~/.hever` and the `Hever` folder too.

## If something is wrong

**No reviews start**

- Run `node reviewer/tick.mjs --plan`. It says why each pull request waits.
- Check that the author is in `trustedAuthors`. Drafts, and pull requests with the `no-review` label, are skipped.
- Check that reviews are not paused on the dashboard.
- Read the end of `~/.hever/reviewer/reviewer.log`.

**An AI tool is never used**

- Check that it is signed in and switched on in **Models › Review order**.
- Check that its command in `~/.hever/route.config.json` is right. A full path, such as `/usr/local/bin/codex`, always works.

**The dashboard does not open**

- Use `http://127.0.0.1:47800`, not `localhost`.
- If that port was taken, the right one is in `~/.hever/port.txt`.
- Read the log: `~/Library/Logs/hever.log` on macOS, `journalctl --user -u hever` on Linux.

**On Linux, Hever stops when you log out**

- Run `loginctl enable-linger "$USER"` once.

## Where things are

| What | Where |
| --- | --- |
| Reviewer settings | `~/.hever/reviewer.config.json` ([every setting](../reviewer/README.md#settings)) |
| AI tools | `~/.hever/route.config.json` |
| Dashboard settings | `~/.hever/config.json` |
| Changes you make on the dashboard | `~/.hever/reviewer/settings.json` (these win over the file) |
| Reviews | `~/.hever/reviewer/runs/` |
| Log | `~/.hever/reviewer/reviewer.log` |

To keep all of this in another folder, set `HEVER_DATA` before you run the installer.
