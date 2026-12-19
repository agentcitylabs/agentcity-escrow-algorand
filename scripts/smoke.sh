#!/bin/sh
# Smoke test: a fast end-to-end check of the lab on LocalNet, in a few minutes.
#   1. starts LocalNet (and stops it again at the end, unless it was already running)
#   2. compiles what the smoke run deploys: escrow C2.2 and C3, the lab token, WorkProofAnchor
#   3. runs the Work Proof vectors, the adapter end to end (deposit to receipt),
#      the cross-track storage case (AVM-07) a short seeded trace,
#      and the C3 asset attacks with a short C3 trace
# Evidence goes to evidence/raw/smoke/<time>/, never to what `npm run report` reads.
# Exits non-zero on the first failure.
set -eu
LAB=$(cd "$(dirname "$0")/.." && pwd)
cd "$LAB"
GOAL="$LAB/.tools/algorand/bin/goal"
STAMP=$(date -u +%Y-%m-%dT%H-%M-%SZ)
export LAB_EVIDENCE_DIR="evidence/raw/smoke/$STAMP"
export ESCROW_ATTEMPT="${ESCROW_ATTEMPT:-C2.2-escrow-arc4-depositor-storage}"

STARTED=0
if "$GOAL" node status -d "$LAB/.tools/net/Node" >/dev/null 2>&1; then
  echo "== LocalNet already running: left running afterwards"
else
  echo "== 1. start LocalNet"
  sh scripts/localnet/start.sh
  STARTED=1
fi
cleanup() {
  if [ "$STARTED" = 1 ]; then
    echo "== stop LocalNet"
    sh scripts/localnet/stop.sh >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT INT TERM

echo "== 2. compile"
node scripts/compile-avm.js "$ESCROW_ATTEMPT" C3-escrow-asa FX-lab-tokens-arc4-evm-routes WP-anchor-arc4 | grep -E "exit="

echo "== 3. tests ($ESCROW_ATTEMPT)"
node --test tests/vectors/work-proof.test.js
node --test --test-concurrency=1 tests/e2e/e2e-avm.test.js
node --test --test-concurrency=1 --test-name-pattern="AVM-07" tests/avm/escrow-mbr.test.js
TRACE_STEPS="${TRACE_STEPS:-12}" node --test --test-concurrency=1 tests/avm/escrow-traces.test.js
node --test --test-concurrency=1 --test-name-pattern="ASA-" tests/avm/escrow-asa.test.js
TRACE_STEPS="${TRACE_STEPS:-12}" node --test tests/avm/escrow-asa-traces.test.js

echo "== SMOKE PASS ($ESCROW_ATTEMPT), evidence in $LAB_EVIDENCE_DIR"
