# Final report — AgentCity Cross-VM Experiment 001

This is the report of the first lab, which covered C2 to C2.2. Newer work is at the end.

**Testing Solidity escrow and Work Proof on the Algorand Virtual Machine.**
LocalNet, 2026-12-17/18. Not audited.

**Update 2026-12-19:** at the owner's request, one scripted C2.2 lab job ran on
Algorand TestNet and passed 15/15 checks ([PUBLIC_NETWORKS.md](PUBLIC_NETWORKS.md)).
This shows the build works on a public network. It does not close the findings
or replace an audit, and the go/no-go below still stands for a pilot with users.

## Summary

The unmodified escrow does **not** compile for the AVM. puya-sol refuses it with
7 precise errors under its native-account profile (ARC-4). A minimal storage
layout adaptation (C2: three changes, 43 added lines, the original 40 Foundry
tests still pass) plus four named acknowledgements compiles to a 6,342-byte
program. That program reproduces the escrow's state machine on a LocalNet across
37 checks and a seeded random trace. Two original behaviours diverge by the
nature of the AVM, two are not applicable, and on C2 one solvency invariant
**fails on the native-value track** (F1). Any account that opens a token deal
can trigger F1 after the owner's routine sweep. C2.1 adds one 13-line reserve
guard, which closes F1 on every test that exposed it, keeps the 40 Foundry tests
green, and trades insolvency for refusal when the reserve is empty (F7). C2.2
makes the depositor pay, in the same deposit, the box deposits its writes create
(measured on-chain, 0 on the EVM). That closes F2 and F7 for deposits; release
and refund still need a reserve for transient credit boxes, which only an
AVM-native C3 removes (C3_ASA_DESIGN.md, design only). The
Work Proof anchor compiles unchanged on both VMs,
and the same 32-byte digest was anchored and read back on each. A separate
experiment verifies Falcon-1024 natively from Solidity, with all negative cases
passing.

## What ran

| Track | Result | Evidence |
|---|---|---|
| Toolchain (G0) | puya-sol built from source, Puya 5.10.1+, go-algorand 5.1.2 DevMode, AVM 13 confirmed | `evidence/environment.json`, `manifests/toolchain.lock.json` |
| EVM baseline (G1) | original escrow 40/40; C2 40/40; C2.1 40/40; C2.2 40/40; WorkProofAnchor 8/8 | BASELINE.md, `evidence/raw/evm-*.log` |
| Compile ladder (G2) | C0 ✔, C1 ✘ (ARC-4: 7 errors; EVM ABI: 3), C2 ✔ (6,342 B), C2.1 ✔ (6,403 B), C2.2 ✔ (6,430 B), WP ✔, PQ ✔, fixtures ✔; C3 designed, not built | COMPATIBILITY_MATRIX.md |
| AVM escrow, C2 / C2.1 / C2.2 | 37 tests each, 39 evidence records each: 35 PASS, 2 DIVERGENT, 2 NOT_APPLICABLE, 0 NOT_RUN | `evidence/results.json` |
| AVM storage deposits, C2 | AVM-05 and AVM-07 invariant **FAIL** (F1), AVM-06 FINDING (F2) | THREAT_MODEL.md |
| AVM storage deposits, C2.1 | AVM-05, AVM-05b, AVM-07 PASS; AVM-06 FINDING (F2, unchanged) | THREAT_MODEL.md |
| AVM storage deposits, C2.2 | AVM-05, AVM-05b, AVM-06, AVM-07 PASS: depositors paid 324,600 µAlgo of box deposits in AVM-06, the escrow paid nothing | THREAT_MODEL.md |
| Random trace (TRACE-01) | seed 20261218, 80 steps, all three builds: model and chain agree on every outcome and state read | `evidence/results.json` |
| Work Proof (G4) | vectors 6/6 across Node and Python; AVM 7/7; EVM 8/8; same digest on both chains | WORK_PROOF_REPORT.md |
| Falcon (G5) | 10/10 on LocalNet | PQAI_FALCON_REPORT.md |
| Adapter + E2E (on C2.2) | flag-off denial, role check, idempotency, full job with a receipt: 3/3 | `evidence/e2e-avm-receipt.json` |
| Smoke test | `npm run smoke`: starts LocalNet, compiles, runs vectors, E2E, AVM-07 and a 12-step trace, stops LocalNet; PASS in about a minute | `evidence/raw/smoke/` (local) |
| Node test runner total | 151 tests: 150 pass, 1 skipped by design (AVM-05b on C2, which has no guard), 0 fail. The C2 tests record the F1 violations instead of failing. | `npm run test:all` |

Not attempted: building C3 (designed in C3_ASA_DESIGN.md), the ASA payment track, owner actions in
the random trace, EVM end-to-end demo, TestNet (G6, needs approval), production (G7).
Blocked: none. Docker is absent, so a go-algorand DevMode network replaced
AlgoKit LocalNet.

## Versions

puya-sol `8285292d` (0.1.0, solc 0.8.39 `ce47f2c8`), Puya `96aa606f` (5.10.1+30),
AVM 13, go-algorand v5.1.2-stable `395260b9`, genesis `aclab-v1` /
`DXG1OsDNPv6y2+z5hrjuvCaJGCzwdqVz6ir5Rp2fqco=`, escrow `06d3300b`, OpenZeppelin
v5.1.0 `69c8def5`, Foundry v1.10.1, algosdk 3.9.0, algorand/falcon v0.2.0.

## Verdicts

- **Original escrow (C1):** not source-compatible. Reasons: addresses packed in
  storage (4, including OpenZeppelin's `Ownable2Step` + `Pausable` layout), low-level
  call outcomes (2, including `SafeERC20`) and `address.balance` units (1).
- **Adapted escrow (C2):** compiles and matches the EVM behaviour for the app-token
  track on every case run, with exact deadline boundaries. Material differences:
  token must be an application with EVM calldata routes (F3); storage is paid by
  the escrow (F2); native value shares the balance that pays storage (F1, F4),
  and a token deal can spend native principal (AVM-07);
  plain Algo payments cannot be refused; refusing receivers do not exist; revert
  data is replaced by algod's abort; ABI is ARC-4 (`uint16` published as a
  range-checked `uint64`).
- **C2.1 (C2 + reserve guard):** the same behaviour on every case run, and the
  native-track solvency invariant holds in AVM-05, AVM-05b, AVM-07 and the trace.
  New trade-off: an empty reserve stops deposits, releases and refunds (F7).
- **C2.2 (C2.1 + depositor-funded storage):** the same behaviour on every case
  run; `deposit` takes `principal + storageUsed` in `msg.value`, where
  `storageUsed` is the box deposit its writes added (0 on the EVM, so the EVM
  rule "value equals principal" is unchanged). A client must quote it first (the
  lab harness simulates with an execution trace; exact in every case measured).
- Re-entry through a token payout is refused by the AVM itself, before
  `ReentrancyGuard` runs (ESC-14).
- **Not full parity**, and not ready for funds.

## Security findings

| Id | Severity | Summary |
|---|---|---|
| F1 | High (native track) on C2; **fixed in C2.1** | Box deposits can be paid from escrowed microAlgos, by any caller on either track; a creditor's withdrawal was refused until a top-up |
| F2 | Medium on C2, C2.1; **fixed in C2.2** | Any caller makes the escrow lock ~79,700 µAlgo per deal for good, at ~18,000 µAlgo in fees |
| F3 | Medium (interop) | `SafeERC20` only reaches token applications with EVM calldata routes, never an ASA |
| F4 | Low | `recoverSurplus(native)` sweeps the storage reserve |
| F5 | Info | Unsolicited Algo payments cannot be refused |
| F7 | Low (C2.1); **deposits fixed in C2.2**, settlement remains | With no storage reserve, storage-creating calls are refused until someone tops the escrow up; on C2.2 only release, refund and cancel (credit boxes), and nothing owed is lost |
| F8 | Info (C2.2) | A box a depositor paid for and a later call deletes returns its deposit to the escrow as surplus, not to the depositor |

Residual risk: the random trace is one seed of 80 steps per build, not a fuzzer,
and has no owner actions; the arbiter is a hot key; the token is trusted for
`balanceOf`; nothing here is audited.

## Go / no-go

- **TestNet pilot of the escrow: no-go.** F1 and F2 are fixed (C2.1, C2.2) and
  re-tested on LocalNet, but settlement still depends on a reserve (F7), stablecoins
  need the ASA path (F3), and nothing is audited. A TestNet pilot of C2.2 with a
  lab token is technically possible; it needs the owner's approval and a funded
  reserve policy first.
- **TestNet pilot of the Work Proof anchor: technically ready** (unchanged source,
  matching digests, negative cases pass), subject to owner approval and a fresh
  faucet-funded account.
- **Falcon:** a research result, not a product feature.

## Since this report

C3 was built, passes its tests on LocalNet and ran on TestNet (C3_ASA_DESIGN.md), the public repros
and OpenZeppelin costs were added, and the project moved out of the `agentcity`
repository. An earlier draft of our feedback said ARC-56 `sourceInfo` misses error
pcs. That was wrong: it lists every one in all our builds
(`tests/avm/repros.test.js`).
