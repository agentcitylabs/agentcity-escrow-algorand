#!/bin/sh
# Stops the lab network. Its ledger stays under .tools/net; delete that folder to reset.
set -eu
LAB=$(cd "$(dirname "$0")/../.." && pwd)
"$LAB/.tools/algorand/bin/goal" network stop -r "$LAB/.tools/net"
