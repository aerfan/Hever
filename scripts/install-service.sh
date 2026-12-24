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

Your data lives in ~/.hever. To use another folder, set HEVER_DATA before you run this script.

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
DATA="${HEVER_DATA:-$HOME/.hever}"
REVIEWER_CONFIG="$DATA/reviewer.config.json"
PANEL_CONFIG="$DATA/config.json"
ROUTE_CONFIG="$DATA/route.config.json"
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
      for label in com.hever.panel com.hever.reviewer; do
        if [ "$DRY" = 1 ]; then echo "would run: launchctl bootout $domain/$label"; else launchctl bootout "$domain/$label" 2>/dev/null || true; fi
        remove_file "$HOME/Library/LaunchAgents/$label.plist"
      done
      echo "Removed com.hever.panel and com.hever.reviewer. Your data in $DATA stays."
      ;;
    Linux)
      command -v systemctl >/dev/null || { echo "systemctl was not found, so there is nothing to remove." >&2; exit 1; }
      local unit_dir="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user" unit
      for unit in hever-reviewer.timer hever-reviewer.service hever.service; do
        if [ "$DRY" = 1 ]; then echo "would run: systemctl --user disable --now $unit"; else systemctl --user disable --now "$unit" 2>/dev/null || true; fi
        remove_file "$unit_dir/$unit"
      done
      run systemctl --user daemon-reload
      echo "Removed hever.service and the hever-reviewer timer. Your data in $DATA stays."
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

create_config() {
  if [ -f "$2" ]; then echo "  kept     $2 (already there, not changed)"
  elif [ "$DRY" = 1 ]; then echo "  would create  $2"
  else
    "$NODE" -e 'const fs=require("fs");const [from,to,root]=process.argv.slice(1);fs.writeFileSync(to,fs.readFileSync(from,"utf8").split("/path/to/hever").join(JSON.stringify(root).slice(1,-1)),{flag:"wx"})' "$ROOT/$1" "$2" "$ROOT"
    echo "  created  $2"
  fi
}

if [ "$PANEL_ONLY" = 0 ]; then
  echo
  echo "Settings files:"
  run mkdir -p "$DATA"
  create_config reviewer/reviewer.config.example.json "$REVIEWER_CONFIG"
  create_config core/route.config.example.json "$ROUTE_CONFIG"
  create_config config.example.json "$PANEL_CONFIG"
fi

PATH_VALUE="$(service_path)"

case "$OS" in
  Darwin)
    DOMAIN="gui/$(id -u)"
    AGENTS="$HOME/Library/LaunchAgents"
    PANEL_PLIST="$AGENTS/com.hever.panel.plist"
    REVIEWER_PLIST="$AGENTS/com.hever.reviewer.plist"
    PANEL_LOG="$HOME/Library/Logs/hever.log"
    PANEL_BODY="$(cat <<PLISTEOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.hever.panel</string>
  <key>ProgramArguments</key>
  <array>
    <string>$(xml "$NODE")</string>
    <string>$(xml "$SERVER")</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>$(xml "$PATH_VALUE")</string>
    <key>HEVER_DATA</key><string>$(xml "$DATA")</string>
  </dict>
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
  <key>Label</key><string>com.hever.reviewer</string>
  <key>ProgramArguments</key>
  <array>
    <string>$(xml "$NODE")</string>
    <string>$(xml "$TICK")</string>
    <string>--config</string>
    <string>$(xml "$REVIEWER_CONFIG")</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>$(xml "$PATH_VALUE")</string>
    <key>HEVER_DATA</key><string>$(xml "$DATA")</string>
  </dict>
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
    if [ "$DRY" = 1 ]; then echo "would run: launchctl bootout $DOMAIN/com.hever.panel"; else launchctl bootout "$DOMAIN/com.hever.panel" 2>/dev/null || true; fi
    write_file "$PANEL_PLIST" "$PANEL_BODY"
    load_agent "$DOMAIN" "$PANEL_PLIST"
    echo "  panel     com.hever.panel runs $NODE $SERVER"
    echo "            file $PANEL_PLIST, log $PANEL_LOG"
    if [ "$PANEL_ONLY" = 0 ]; then
      if [ "$DRY" = 1 ]; then echo "would run: launchctl bootout $DOMAIN/com.hever.reviewer"; else launchctl bootout "$DOMAIN/com.hever.reviewer" 2>/dev/null || true; fi
      write_file "$REVIEWER_PLIST" "$REVIEWER_BODY"
      load_agent "$DOMAIN" "$REVIEWER_PLIST"
      echo "  reviewer  com.hever.reviewer runs $NODE $TICK --config $REVIEWER_CONFIG every 5 minutes"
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
Environment="HEVER_DATA=$DATA"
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
Environment="HEVER_DATA=$DATA"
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
Unit=hever-reviewer.service

[Install]
WantedBy=timers.target
UNITEOF
)"
    echo
    echo "Services:"
    [ "$DRY" = 1 ] || mkdir -p "$UNIT_DIR" "$DATA"
    write_file "$UNIT_DIR/hever.service" "$PANEL_BODY"
    if [ "$PANEL_ONLY" = 0 ]; then
      write_file "$UNIT_DIR/hever-reviewer.service" "$REVIEWER_SERVICE_BODY"
      write_file "$UNIT_DIR/hever-reviewer.timer" "$REVIEWER_TIMER_BODY"
    fi
    run systemctl --user daemon-reload
    run systemctl --user enable --now hever.service
    run systemctl --user restart hever.service
    echo "  panel     hever.service runs $NODE $SERVER"
    echo "            logs: journalctl --user -u hever -f"
    if [ "$PANEL_ONLY" = 0 ]; then
      run systemctl --user enable hever-reviewer.timer
      run systemctl --user restart hever-reviewer.timer
      echo "  reviewer  hever-reviewer.timer runs $NODE $TICK --config $REVIEWER_CONFIG every 5 minutes"
      echo "            log $TICK_LOG"
    fi
    echo "They start at every login. To keep them running when you are logged out:  loginctl enable-linger \"$USER\""
    ;;
  *)
    echo "This script supports macOS and Linux. On Windows run scripts/install-task.ps1." >&2; exit 1 ;;
esac

if [ "$PANEL_ONLY" = 0 ]; then
  echo
  echo "Next:"
  echo "  1. Open $REVIEWER_CONFIG and set \"repos\" and \"trustedAuthors\"."
  echo "  2. See what it would review:  node \"$TICK\" --config \"$REVIEWER_CONFIG\" --plan"
  echo "  3. Open http://127.0.0.1:47800"
  echo "Nothing is posted to GitHub until you turn posting on. The guide is docs/setup.md."
fi
