#!/bin/sh
# Starts the lab's DevMode private network (creates it on first use). 127.0.0.1:4001 only.
set -eu
LAB=$(cd "$(dirname "$0")/../.." && pwd)
GOAL="$LAB/.tools/algorand/bin/goal"
NET="$LAB/.tools/net"
[ -x "$GOAL" ] || { echo "goal not found: run the setup in README.md first" >&2; exit 2; }
if [ ! -d "$NET" ]; then
  "$GOAL" network create -r "$NET" -n aclab -t "$LAB/scripts/localnet/template.json"
fi
# Loopback only; the developer API serves simulate execution traces, which the
# harness uses to price box deposits (LabApp.quoteStorage). Applied on every start.
python3 - "$NET/Node/config.json" <<'PY'
import json, sys
p = sys.argv[1]
c = json.load(open(p))
c["EndpointAddress"] = "127.0.0.1:4001"
c["EnableDeveloperAPI"] = True
json.dump(c, open(p, "w"), indent=1)
PY
"$GOAL" network start -r "$NET"
"$GOAL" node status -d "$NET/Node" | grep -E "Genesis (ID|hash)|Last committed block"
