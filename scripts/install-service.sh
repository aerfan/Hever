#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat <<'USAGEEOF'
Usage: scripts/install-service.sh [--dry-run] [--panel-only] [--remove]

Installs the Hever panel and the reviewer as user services on macOS (launchd) and Linux (systemd --user).
On the first run it also creates the config files that are missing. It never overwrites a file.

  --dry-run     Print the checks, the files and the commands. Write nothing and load nothing.
  --panel-only  Install only the panel service. Skip the reviewer service and the config files.
  --remove      Remove both services. Your data and config files stay.
  --help        Show this text.

Safe to run again: it rewrites the service files and reloads them.
USAGEEOF
}

DRY=0
REMOVE=0
PANEL_ONLY=0
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY=1 ;;
    --remove) REMOVE=1 ;;
    --panel-only) PANEL_ONLY=1 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $arg" >&2; usage >&2; exit 2 ;;
  esac
done

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SERVER="$ROOT/server/server.mjs"
TICK="$ROOT/reviewer/tick.mjs"
BRAIN="$ROOT/reviewer/brain.mjs"
DATA="$HOME/.claude/control-panel"
REVIEWER_CONFIG="$DATA/reviewer.config.json"
PANEL_CONFIG="$DATA/config.json"
ROUTE_CONFIG="$ROOT/core/route.config.json"
TICK_LOG="$DATA/reviewer-tick.out"
NODE="$(command -v node || true)"
OS="$(uname -s)"

[ "$DRY" = 1 ] && echo "Dry run: nothing is written and no service is loaded."

run() {
  if [ "$DRY" = 1 ]; then echo "would run: $*"; else "$@"; fi
}

write_file() {
  local path="$1" body="$2"
  if [ "$DRY" = 1 ]; then
    echo "would write: $path"
    echo "----- $path -----"
    printf '%s\n' "$body"
    echo "----- end -----"
  else
    mkdir -p "$(dirname "$path")"
    printf '%s\n' "$body" > "$path"
  fi
}

load_agent() {
  if [ "$DRY" = 1 ]; then echo "would run: launchctl bootstrap $1 $2"; return 0; fi
  if launchctl bootstrap "$1" "$2" 2>/dev/null; then return 0; fi
  sleep 2
  if launchctl bootstrap "$1" "$2"; then return 0; fi
  echo "  warning  launchctl could not load $2. Log out and back in, or run:  launchctl bootstrap $1 \"$2\"" >&2
}

remove_file() {
  if [ "$DRY" = 1 ]; then echo "would remove: $1"; else rm -f "$1"; fi
}

with_timeout() {
  if command -v perl >/dev/null 2>&1; then perl -e 'alarm shift; exec @ARGV or exit 127' "$@"; else "$@"; fi
}

xml() {
  printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'
}

service_path() {
  local out="" dir
  for dir in "$(dirname "${NODE:-/usr/bin/node}")" /opt/homebrew/bin "$HOME/.local/bin" /usr/local/bin /usr/bin /bin /usr/sbin /sbin; do
    case ":$out:" in *":$dir:"*) ;; *) out="${out:+$out:}$dir" ;; esac
  done
  printf '%s' "$out"
}

remove_services() {
  case "$OS" in
    Darwin)
      local domain label
      domain="gui/$(id -u)"
      for label in com.pitwall.panel com.pitwall.reviewer; do
        if [ "$DRY" = 1 ]; then echo "would run: launchctl bootout $domain/$label"; else launchctl bootout "$domain/$label" 2>/dev/null || true; fi
        remove_file "$HOME/Library/LaunchAgents/$label.plist"
      done
      echo "Removed com.pitwall.panel and com.pitwall.reviewer. Your data in $DATA stays."
      ;;
    Linux)
      command -v systemctl >/dev/null || { echo "systemctl was not found, so there is nothing to remove." >&2; exit 1; }
      local unit_dir="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user" unit
      for unit in pitwall-reviewer.timer pitwall-reviewer.service pitwall.service; do
        if [ "$DRY" = 1 ]; then echo "would run: systemctl --user disable --now $unit"; else systemctl --user disable --now "$unit" 2>/dev/null || true; fi
        remove_file "$unit_dir/$unit"
      done
      run systemctl --user daemon-reload
      echo "Removed pitwall.service and the pitwall-reviewer timer. Your data in $DATA stays."
      ;;
    *)
      echo "This script supports macOS and Linux. On Windows run scripts/install-task.ps1 -Remove." >&2; exit 1 ;;
  esac
}

if [ "$REMOVE" = 1 ]; then remove_services; exit 0; fi

echo
echo "Checking tools:"
MISSING=0
AI_FOUND=0
if [ -z "$NODE" ]; then
  echo "  missing  node: install Node.js 20.11 or newer"; MISSING=1
elif "$NODE" -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>20||(a===20&&b>=11)?0:1)'; then
  echo "  ok       node $("$NODE" -v) ($NODE)"
else
  echo "  too old  node $("$NODE" -v): install Node.js 20.11 or newer"; MISSING=1
fi
if command -v git >/dev/null 2>&1; then echo "  ok       git ($(git --version | sed 's/^git version //'))"; else echo "  missing  git: install git"; MISSING=1; fi
if command -v gh >/dev/null 2>&1; then
  if with_timeout 20 gh auth status >/dev/null 2>&1; then echo "  ok       gh, signed in"; else echo "  sign in  gh found but not signed in: run  gh auth login"; fi
else
  echo "  missing  gh: install the GitHub CLI from https://cli.github.com"; MISSING=1
fi
if command -v claude >/dev/null 2>&1; then
  AI_FOUND=1
  if with_timeout 20 claude auth status >/dev/null 2>&1; then echo "  ok       claude, signed in"; else echo "  sign in  claude found but not signed in: run  claude  and type /login"; fi
else
  echo "  absent   claude (optional): Claude Code, sign in with  claude  then /login"
fi
if command -v codex >/dev/null 2>&1; then
  AI_FOUND=1
  if with_timeout 20 codex login status >/dev/null 2>&1; then echo "  ok       codex, signed in"; else echo "  sign in  codex found but not signed in: run  codex login"; fi
else
  echo "  absent   codex (optional): sign in with  codex login"
fi
if command -v agy >/dev/null 2>&1; then
  AI_FOUND=1; echo "  found    agy (sign-in not checked): if needed run  agy login"
else
  echo "  absent   agy (optional): Antigravity, sign in with  agy login"
fi
if command -v opencode >/dev/null 2>&1; then
  AI_FOUND=1; echo "  found    opencode (sign-in not checked): if needed run  opencode auth login"
else
  echo "  absent   opencode (optional): for NVIDIA models, sign in with  opencode auth login"
fi
[ "$AI_FOUND" = 1 ] || echo "  warning  no AI CLI was found. Reviews cannot run until you install and sign in to one of claude, codex, agy or opencode."
if [ "$MISSING" = 1 ]; then echo; echo "Install the missing tools above, then run this script again." >&2; exit 1; fi
[ -f "$SERVER" ] || { echo "Cannot find $SERVER" >&2; exit 1; }
[ -f "$TICK" ] || { echo "Cannot find $TICK" >&2; exit 1; }

CREATED=()
KEPT=()
BRAIN_NOTE="ok"
if [ "$PANEL_ONLY" = 0 ]; then
  echo
  echo "Config files:"
  if [ -d "$DATA" ]; then KEPT+=("$DATA"); else run mkdir -p "$DATA"; CREATED+=("$DATA"); fi
  if [ -f "$REVIEWER_CONFIG" ]; then
    KEPT+=("$REVIEWER_CONFIG")
  elif [ "$DRY" = 1 ]; then
    echo "would create: $REVIEWER_CONFIG from reviewer/reviewer.config.example.json, with dataDir ~/.claude/control-panel/reviewer"
    CREATED+=("$REVIEWER_CONFIG")
  else
    "$NODE" -e 'const fs=require("fs");const c=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));c.dataDir="~/.claude/control-panel/reviewer";fs.writeFileSync(process.argv[2],JSON.stringify(c,null,2)+"\n",{flag:"wx"})' "$ROOT/reviewer/reviewer.config.example.json" "$REVIEWER_CONFIG"
    CREATED+=("$REVIEWER_CONFIG")
  fi
  if [ -f "$ROUTE_CONFIG" ]; then
    KEPT+=("$ROUTE_CONFIG")
  else
    run cp -n "$ROOT/core/route.config.example.json" "$ROUTE_CONFIG"
    CREATED+=("$ROUTE_CONFIG")
  fi
  if [ -f "$PANEL_CONFIG" ]; then
    KEPT+=("$PANEL_CONFIG")
    BRAIN_NOTE="$("$NODE" -e 'try{const b=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).brain;const s=Array.isArray(b)?b.join(" "):"";process.stdout.write(/reviewer\/brain\.mjs|brains\/both\.mjs/.test(s.split("\\").join("/"))?"ok":"other")}catch{process.stdout.write("bad")}' "$PANEL_CONFIG")"
  elif [ "$DRY" = 1 ]; then
    echo "would create: $PANEL_CONFIG with the brain set to reviewer/brain.mjs --config $REVIEWER_CONFIG"
    CREATED+=("$PANEL_CONFIG")
  else
    "$NODE" -e 'const [file,node,brain,cfg]=process.argv.slice(1);const c={brain:[node,brain,"--config",cfg],port:47800,ui:{title:"Hever",links:{pr:"https://github.com/{repo}/pull/{n}",issue:"https://github.com/{repo}/issues/{n}"}}};require("fs").writeFileSync(file,JSON.stringify(c,null,2)+"\n",{flag:"wx"})' "$PANEL_CONFIG" "$NODE" "$BRAIN" "$REVIEWER_CONFIG"
    CREATED+=("$PANEL_CONFIG")
  fi
  NEW_WORD="created"; [ "$DRY" = 1 ] && NEW_WORD="to create"
  for f in ${CREATED[@]+"${CREATED[@]}"}; do echo "  $NEW_WORD  $f"; done
  for f in ${KEPT[@]+"${KEPT[@]}"}; do echo "  kept     $f (already there, not changed)"; done
  if [ "$BRAIN_NOTE" != "ok" ]; then
    echo "  note     $PANEL_CONFIG does not point at the reviewer brain. To show the reviewer, set:"
    echo "           \"brain\": [\"$NODE\", \"$BRAIN\", \"--config\", \"$REVIEWER_CONFIG\"]"
  fi
fi

PATH_VALUE="$(service_path)"

case "$OS" in
  Darwin)
    DOMAIN="gui/$(id -u)"
    AGENTS="$HOME/Library/LaunchAgents"
    PANEL_PLIST="$AGENTS/com.pitwall.panel.plist"
    REVIEWER_PLIST="$AGENTS/com.pitwall.reviewer.plist"
    PANEL_LOG="$HOME/Library/Logs/pitwall.log"
    PANEL_BODY="$(cat <<PLISTEOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.pitwall.panel</string>
  <key>ProgramArguments</key>
  <array>
    <string>$(xml "$NODE")</string>
    <string>$(xml "$SERVER")</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key><string>$(xml "$PATH_VALUE")</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>StandardOutPath</key><string>$(xml "$PANEL_LOG")</string>
  <key>StandardErrorPath</key><string>$(xml "$PANEL_LOG")</string>
</dict>
</plist>
PLISTEOF
)"
    REVIEWER_BODY="$(cat <<PLISTEOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.pitwall.reviewer</string>
  <key>ProgramArguments</key>
  <array>
    <string>$(xml "$NODE")</string>
    <string>$(xml "$TICK")</string>
    <string>--config</string>
    <string>$(xml "$REVIEWER_CONFIG")</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key><string>$(xml "$PATH_VALUE")</string></dict>
  <key>StartInterval</key><integer>300</integer>
  <key>RunAtLoad</key><true/>
  <key>StandardOutPath</key><string>$(xml "$TICK_LOG")</string>
  <key>StandardErrorPath</key><string>$(xml "$TICK_LOG")</string>
</dict>
</plist>
PLISTEOF
)"
    echo
    echo "Services:"
    [ "$DRY" = 1 ] || mkdir -p "$AGENTS" "$(dirname "$PANEL_LOG")" "$DATA"
    if [ "$DRY" = 1 ]; then echo "would run: launchctl bootout $DOMAIN/com.pitwall.panel"; else launchctl bootout "$DOMAIN/com.pitwall.panel" 2>/dev/null || true; fi
    write_file "$PANEL_PLIST" "$PANEL_BODY"
    load_agent "$DOMAIN" "$PANEL_PLIST"
    echo "  panel     com.pitwall.panel runs $NODE $SERVER"
    echo "            file $PANEL_PLIST, log $PANEL_LOG"
    if [ "$PANEL_ONLY" = 0 ]; then
      if [ "$DRY" = 1 ]; then echo "would run: launchctl bootout $DOMAIN/com.pitwall.reviewer"; else launchctl bootout "$DOMAIN/com.pitwall.reviewer" 2>/dev/null || true; fi
      write_file "$REVIEWER_PLIST" "$REVIEWER_BODY"
      load_agent "$DOMAIN" "$REVIEWER_PLIST"
      echo "  reviewer  com.pitwall.reviewer runs $NODE $TICK --config $REVIEWER_CONFIG every 5 minutes"
      echo "            file $REVIEWER_PLIST, log $TICK_LOG"
    fi
    echo "They start at every login. The panel restarts if it stops."
    ;;
  Linux)
    command -v systemctl >/dev/null || { echo "systemctl was not found: this script needs systemd. Start the panel with  node $SERVER  and schedule  node $TICK --config $REVIEWER_CONFIG  every 5 minutes yourself." >&2; exit 1; }
    UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
    PANEL_BODY="$(cat <<UNITEOF
[Unit]
Description=Hever panel server

[Service]
ExecStart="$NODE" "$SERVER"
Environment="PATH=$PATH_VALUE"
Restart=always
RestartSec=10

[Install]
WantedBy=default.target
UNITEOF
)"
    REVIEWER_SERVICE_BODY="$(cat <<UNITEOF
[Unit]
Description=Hever reviewer tick

[Service]
Type=oneshot
KillMode=process
ExecStart="$NODE" "$TICK" --config "$REVIEWER_CONFIG"
Environment="PATH=$PATH_VALUE"
StandardOutput=append:$TICK_LOG
StandardError=append:$TICK_LOG
UNITEOF
)"
    REVIEWER_TIMER_BODY="$(cat <<UNITEOF
[Unit]
Description=Run the Hever reviewer tick every 5 minutes

[Timer]
OnActiveSec=10s
OnUnitActiveSec=5min
Unit=pitwall-reviewer.service

[Install]
WantedBy=timers.target
UNITEOF
)"
    echo
    echo "Services:"
    [ "$DRY" = 1 ] || mkdir -p "$UNIT_DIR" "$DATA"
    write_file "$UNIT_DIR/pitwall.service" "$PANEL_BODY"
    if [ "$PANEL_ONLY" = 0 ]; then
      write_file "$UNIT_DIR/pitwall-reviewer.service" "$REVIEWER_SERVICE_BODY"
      write_file "$UNIT_DIR/pitwall-reviewer.timer" "$REVIEWER_TIMER_BODY"
    fi
    run systemctl --user daemon-reload
    run systemctl --user enable --now pitwall.service
    run systemctl --user restart pitwall.service
    echo "  panel     pitwall.service runs $NODE $SERVER"
    echo "            logs: journalctl --user -u pitwall -f"
    if [ "$PANEL_ONLY" = 0 ]; then
      run systemctl --user enable pitwall-reviewer.timer
      run systemctl --user restart pitwall-reviewer.timer
      echo "  reviewer  pitwall-reviewer.timer runs $NODE $TICK --config $REVIEWER_CONFIG every 5 minutes"
      echo "            log $TICK_LOG"
    fi
    echo "They start at every login. To keep them running when you are logged out:  loginctl enable-linger \"$USER\""
    ;;
  *)
    echo "This script supports macOS and Linux. On Windows run scripts/install-task.ps1." >&2; exit 1 ;;
esac

if [ "$PANEL_ONLY" = 0 ]; then
  echo
  echo "What you still need to do:"
  echo "  1. Edit $REVIEWER_CONFIG: set repos, trustedAuthors and checkouts (a throwaway clone for each repo). Keep \"post\": false until you like the reviews."
  echo "  2. Edit $ROUTE_CONFIG if you use Codex, Antigravity or NVIDIA models: set each provider's command and models. The Codex command in the example is a placeholder."
  echo "  3. Sign in to gh and to each AI CLI you want to use (see the checks above)."
  echo "  4. Try  node $TICK --config $REVIEWER_CONFIG --plan  to see what it would review."
  echo "  5. Open http://127.0.0.1:47800"
  echo "The full guide is docs/setup.md."
fi
