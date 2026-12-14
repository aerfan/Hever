#!/usr/bin/env bash
# Keeps the Hever server running on macOS and Linux (the Windows version is scripts/install-task.ps1).
#   macOS: a launchd LaunchAgent (starts at login, restarts if it stops)
#   Linux: a systemd --user service (starts at login, restarts if it stops)
# Safe to run again: it rewrites the same file and reloads the service. Remove it with:  scripts/install-service.sh --remove
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SERVER="$ROOT/server/server.mjs"
NODE="$(command -v node || true)"
[ -n "$NODE" ] || { echo "node was not found on PATH. Install Node.js 20.11 or newer first." >&2; exit 1; }
[ -f "$SERVER" ] || { echo "Cannot find $SERVER" >&2; exit 1; }
REMOVE=0; [ "${1:-}" = "--remove" ] && REMOVE=1

case "$(uname -s)" in
  Darwin)
    LABEL="com.pitwall.panel"
    PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
    LOG="$HOME/Library/Logs/pitwall.log"
    DOMAIN="gui/$(id -u)"
    launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true   # stop an older copy, if there is one
    if [ "$REMOVE" = 1 ]; then rm -f "$PLIST"; echo "Removed $LABEL (the panel keeps running until you quit it, but will not come back)."; exit 0; fi
    mkdir -p "$(dirname "$PLIST")" "$(dirname "$LOG")"
    cat > "$PLIST" <<PLISTEOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>$NODE</string><string>$SERVER</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>StandardOutPath</key><string>$LOG</string>
  <key>StandardErrorPath</key><string>$LOG</string>
</dict></plist>
PLISTEOF
    launchctl bootstrap "$DOMAIN" "$PLIST"
    echo "Installed the LaunchAgent $LABEL"
    echo "  runs:  $NODE $SERVER"
    echo "  file:  $PLIST"
    echo "  log:   $LOG"
    echo "It starts now and at every login, and restarts if it stops."
    ;;
  Linux)
    command -v systemctl >/dev/null || { echo "systemctl was not found: this script needs systemd. Start the server with your init system instead: node $SERVER" >&2; exit 1; }
    UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
    UNIT="$UNIT_DIR/pitwall.service"
    if [ "$REMOVE" = 1 ]; then
      systemctl --user disable --now pitwall.service 2>/dev/null || true
      rm -f "$UNIT"; systemctl --user daemon-reload
      echo "Removed pitwall.service."; exit 0
    fi
    mkdir -p "$UNIT_DIR"
    cat > "$UNIT" <<UNITEOF
[Unit]
Description=Hever server (dashboard for background AI coding agents)

[Service]
ExecStart=$NODE $SERVER
Restart=always
RestartSec=10
# A second copy exits on its own; the first one keeps the port.

[Install]
WantedBy=default.target
UNITEOF
    systemctl --user daemon-reload
    systemctl --user enable --now pitwall.service
    systemctl --user restart pitwall.service   # picks up a changed file when this script runs again
    echo "Installed the user service pitwall.service"
    echo "  runs:   $NODE $SERVER"
    echo "  file:   $UNIT"
    echo "  logs:   journalctl --user -u pitwall -f"
    echo "It starts now and at every login, and restarts if it stops."
    echo "To keep it running when you are logged out:  loginctl enable-linger \"$USER\""
    ;;
  *)
    echo "This script supports macOS and Linux. On Windows run scripts/install-task.ps1." >&2; exit 1 ;;
esac
