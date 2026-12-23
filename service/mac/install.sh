#!/bin/sh
# Start the card Table and the Library by themselves when you log in to this
# Mac, and bring them back if one stops.
#
#   service/mac/install.sh install | remove | status
#
# Three launchd agents are written to ~/Library/LaunchAgents:
#   technology.archon.card-table.node    the Library's private node (IPFS and
#                                        a gatekeeper), started once at login
#   technology.archon.card-table.door    the Library door, kept running
#   technology.archon.card-table.table   the built Table (service/serve.mjs), kept running.
#                                        After changing the Table's code: npm run build
# Logs go to ~/Library/Logs/card-table. They are agents, not daemons: they
# start at login, not at boot, because they read your own files and drives.
set -e
cd "$(dirname "$0")/../.."
ROOT=$PWD
AGENTS=$HOME/Library/LaunchAgents
LOGS=$HOME/Library/Logs/card-table
ME=gui/$(id -u)
PRE=technology.archon.card-table
NODE=${NODE_BIN:-$(command -v node)}
# What the services can find: this node, Homebrew's tools (ffmpeg, poppler,
# tesseract) and a local ipfs.
SERVICE_PATH=$(dirname "$NODE"):$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin

agent() { # name, keep alive (true|false), working folder, program and arguments…
    name=$1; keep=$2; dir=$3; shift 3
    {
        printf '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n<dict>\n'
        printf '  <key>Label</key><string>%s.%s</string>\n  <key>ProgramArguments</key>\n  <array>\n' "$PRE" "$name"
        for arg in "$@"; do printf '    <string>%s</string>\n' "$arg"; done
        printf '  </array>\n  <key>WorkingDirectory</key><string>%s</string>\n  <key>RunAtLoad</key><true/>\n' "$dir"
        if [ "$keep" = true ]; then printf '  <key>KeepAlive</key><true/>\n  <key>ThrottleInterval</key><integer>15</integer>\n'
        # The node's script starts its two programs and leaves: they must outlive it.
        else printf '  <key>AbandonProcessGroup</key><true/>\n'; fi
        printf '  <key>EnvironmentVariables</key>\n  <dict><key>PATH</key><string>%s</string><key>HOME</key><string>%s</string></dict>\n' "$SERVICE_PATH" "$HOME"
        printf '  <key>StandardOutPath</key><string>%s/%s.log</string>\n  <key>StandardErrorPath</key><string>%s/%s.log</string>\n</dict>\n</plist>\n' "$LOGS" "$name" "$LOGS" "$name"
    } > "$AGENTS/$PRE.$name.plist"
}

# Take an agent out, and wait until launchd has let go of it: putting it back
# sooner fails with "Input/output error".
gone() {
    launchctl bootout "$ME/$PRE.$1" 2>/dev/null || true
    n=0; while launchctl print "$ME/$PRE.$1" >/dev/null 2>&1 && [ $n -lt 30 ]; do sleep 1; n=$((n + 1)); done
}

case "$1" in
install)
    [ -x "$NODE" ] || { echo "node was not found. Set NODE_BIN to its full path."; exit 1; }
    mkdir -p "$AGENTS" "$LOGS"
    agent node false "$ROOT" "$NODE" service/mac/start-node.mjs
    agent door true "$ROOT/library/server" "$NODE" --env-file=.env src/door.mjs
    [ -f "$ROOT/dist/index.html" ] || (cd "$ROOT" && npm run build)
    agent table true "$ROOT" "$NODE" service/serve.mjs
    for name in node door table; do
        gone "$name"
        launchctl bootstrap "$ME" "$AGENTS/$PRE.$name.plist"
    done
    echo "Installed. Logs: $LOGS"
    ;;
remove)
    for name in table door node; do
        gone "$name"
        rm -f "$AGENTS/$PRE.$name.plist"
    done
    (cd "$ROOT/library/private-node" && ./dev-local.sh stop) || true
    echo "Removed. Nothing starts by itself any more."
    ;;
status)
    for name in node door table; do
        launchctl print "$ME/$PRE.$name" 2>/dev/null | awk -v n="$name" '/^\tstate = |^\tpid = |last exit code/ { printf "%s:%s\n", n, $0 }' || true
        launchctl print "$ME/$PRE.$name" >/dev/null 2>&1 || echo "$name: not installed"
    done
    (cd "$ROOT/library/private-node" && ./dev-local.sh status | head -2)
    ;;
*) echo "usage: $0 install|remove|status"; exit 1 ;;
esac
