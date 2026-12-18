#!/bin/sh
# Run once by the Kubo container before the daemon starts.
set -e
ipfs bootstrap rm --all
ipfs config Routing.Type none
ipfs config --json AutoConf.Enabled false 2>/dev/null || true
ipfs config --json Swarm.Transports.Network.QUIC false 2>/dev/null || true
ipfs config --json Discovery.MDNS.Enabled false
