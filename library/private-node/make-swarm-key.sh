#!/bin/sh
# Makes the key that keeps this node's IPFS apart from the public network.
# Every node of the same private network needs the same file. Keep it secret.
set -e
[ -f swarm.key ] && { echo "swarm.key already exists"; exit 0; }
umask 077
printf '/key/swarm/psk/1.0.0/\n/base16/\n%s\n' "$(openssl rand -hex 32)" > swarm.key
echo "wrote swarm.key"
