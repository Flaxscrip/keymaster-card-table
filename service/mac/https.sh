#!/bin/sh
# Give the Table and the Library door https addresses on this Mac's Tailscale
# name, for the devices on your tailnet only (this is "serve", not "funnel":
# nothing is opened to the internet).
#
#   service/mac/https.sh on | off | status
#
#   https://<this-mac>.<tailnet>.ts.net        the Table   (port 4250)
#   https://<this-mac>.<tailnet>.ts.net:8443   the door    (port 4260)
#
# Why: browsers keep some things for https pages only. The one that matters
# here is their built-in passphrase hashing, which opens the wallet in a blink
# on a device where JavaScript is slow; and the Install button on a desktop.
# An https page may not call http servers, which is why the door gets an
# address too, and why the Table's server passes /node on to a plain-http node.
#
# After "on", add the https address to LIBRARY_ORIGINS in library/server/.env
# and restart the door, or the door will refuse the Table's calls.
T=$(command -v tailscale || echo /Applications/Tailscale.app/Contents/MacOS/Tailscale)
case "$1" in
on)
    "$T" serve --bg --https=443 http://127.0.0.1:${TABLE_PORT:-4250} && "$T" serve --bg --https=8443 http://127.0.0.1:${LIBRARY_PORT:-4260} && "$T" serve status
    ;;
off)
    "$T" serve --https=443 off; "$T" serve --https=8443 off; "$T" serve status
    ;;
status) "$T" serve status ;;
*) echo "usage: $0 on|off|status"; exit 1 ;;
esac
