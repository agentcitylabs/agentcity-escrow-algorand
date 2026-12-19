#!/bin/sh
# EVM reference runs: the same Foundry suite on every escrow build that still
# targets the EVM (original, C2, C2.1, C2.2), then WorkProofAnchor.
# C3 is AVM-only (it needs libs/AVM.sol) and has no EVM build.
set -eu
LAB=$(cd "$(dirname "$0")/.." && pwd)
cd "$LAB"
export PATH="$LAB/.tools/foundry:$PATH"
mkdir -p evidence/raw
for v in original c2 c2.1 c2.2; do
  log="evidence/raw/evm-escrow-$v-forge-test.log"
  echo "== escrow $v"
  FOUNDRY_SRC="contracts/escrow/$v" FOUNDRY_TEST=tests/evm-escrow \
    FOUNDRY_OUT="build/forge-$v/out" FOUNDRY_CACHE_PATH="build/forge-$v/cache" \
    forge test -vv --remappings "escrow-under-test/=contracts/escrow/$v/" >"$log" 2>&1 || { tail -40 "$log"; exit 1; }
  tail -1 "$log"
done
echo "== WorkProofAnchor"
log=evidence/raw/evm-work-proof-forge-test.log
forge test -vv >"$log" 2>&1 || { tail -40 "$log"; exit 1; }
tail -1 "$log"
