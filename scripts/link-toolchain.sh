#!/bin/sh
# Links an already built toolchain into this project, so it is not built twice.
#   AGENTCITY_ALGORAND_TOOLCHAIN=/path/to/dir sh scripts/link-toolchain.sh
# The directory must hold upstream/puya-sol (built) and .tools (algorand, foundry, net).
# To build from scratch instead, follow "Toolchain" in README.md.
set -eu
ROOT=$(cd "$(dirname "$0")/.." && pwd)
SRC=${AGENTCITY_ALGORAND_TOOLCHAIN:?set AGENTCITY_ALGORAND_TOOLCHAIN to the toolchain directory}
SRC=$(cd "$SRC" && pwd)
for p in upstream/puya-sol/build/puya-sol .tools/algorand/bin/goal .tools/foundry/forge; do
  [ -e "$SRC/$p" ] || { echo "missing $SRC/$p" >&2; exit 2; }
done
FORGE_STD=${AGENTCITY_FORGE_STD:-$SRC/upstream/forge-std}
[ -e "$FORGE_STD/src/Test.sol" ] || { echo "missing forge-std at $FORGE_STD (set AGENTCITY_FORGE_STD)" >&2; exit 2; }
mkdir -p "$ROOT/upstream"
link() {
  if [ -e "$2" ] && [ ! -L "$2" ]; then echo "$2 exists and is not a link: left as is" >&2; return; fi
  ln -sfn "$1" "$2"
}
link "$SRC/upstream/puya-sol" "$ROOT/upstream/puya-sol"
link "$FORGE_STD" "$ROOT/upstream/forge-std"
link "$SRC/.tools" "$ROOT/.tools"
echo "toolchain linked from $SRC"
