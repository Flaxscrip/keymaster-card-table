#!/bin/sh
# A private node without Docker, for trying the Library on one machine.
# Needs a local `ipfs` (Kubo) and a clone of archetech/archon with its
# packages installed. Data is kept in ./data/dev.
#
#   ./dev-local.sh start | stop | status
set -e
cd "$(dirname "$0")"
ARCHON=${ARCHON_REPO:-$HOME/archon}
D=$PWD/data/dev
GK_PORT=${LIBRARY_GATEKEEPER_PORT:-4324}
IPFS_PORT=${LIBRARY_IPFS_PORT:-5311}
export IPFS_PATH=$D/ipfs

alive() { [ -f "$D/$1.pid" ] && kill -0 "$(cat "$D/$1.pid")" 2>/dev/null; }

case "$1" in
start)
    mkdir -p "$D/gk"
    if [ ! -d "$IPFS_PATH" ]; then
        ipfs init --profile server >/dev/null
        (umask 077; printf '/key/swarm/psk/1.0.0/\n/base16/\n%s\n' "$(openssl rand -hex 32)" > "$IPFS_PATH/swarm.key")
        ipfs bootstrap rm --all >/dev/null
        ipfs config Addresses.API "/ip4/127.0.0.1/tcp/$IPFS_PORT"
        ipfs config Addresses.Gateway "/ip4/127.0.0.1/tcp/$((IPFS_PORT + 1))"
        ipfs config --json Addresses.Swarm "[\"/ip4/127.0.0.1/tcp/$((IPFS_PORT + 2))\"]"
        ipfs config Routing.Type none
        ipfs config --json Discovery.MDNS.Enabled false
    fi
    [ -f "$D/admin.key" ] || (umask 077; openssl rand -hex 32 > "$D/admin.key")
    alive ipfs || { LIBP2P_FORCE_PNET=1 nohup ipfs daemon > "$D/ipfs.log" 2>&1 & echo $! > "$D/ipfs.pid"; sleep 5; }
    if ! alive gk; then
        [ -f "$ARCHON/services/gatekeeper/server/dist/gatekeeper-api.js" ] || (cd "$ARCHON/services/gatekeeper/server" && npx tsc -p tsconfig.json >/dev/null 2>&1 || true)
        (cd "$D/gk" && ARCHON_GATEKEEPER_PORT=$GK_PORT ARCHON_BIND_ADDRESS=127.0.0.1 ARCHON_GATEKEEPER_DB=json \
            ARCHON_IPFS_URL="http://127.0.0.1:$IPFS_PORT/api/v0" ARCHON_GATEKEEPER_REGISTRIES=local \
            ARCHON_GATEKEEPER_FALLBACK_URL=http://127.0.0.1:9 ARCHON_ADMIN_API_KEY="$(cat "$D/admin.key")" \
            nohup node "$ARCHON/services/gatekeeper/server/dist/gatekeeper-api.js" > "$D/gk.log" 2>&1 & echo $! > "$D/gk.pid")
        sleep 6
    fi
    "$0" status
    ;;
stop)
    for p in gk ipfs; do alive $p && kill "$(cat "$D/$p.pid")"; rm -f "$D/$p.pid"; done
    echo stopped
    ;;
status)
    alive ipfs && echo "ipfs: running, API on 127.0.0.1:$IPFS_PORT" || echo "ipfs: stopped"
    alive gk && echo "gatekeeper: running on 127.0.0.1:$GK_PORT" || echo "gatekeeper: stopped"
    echo "admin key: $D/admin.key"
    ;;
*) echo "usage: $0 start|stop|status"; exit 1 ;;
esac
