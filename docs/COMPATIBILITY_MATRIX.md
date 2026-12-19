# Compatibility matrix

Compiler `puya-sol 0.1.0` (`8285292d`, solc 0.8.39, Puya `96aa606f`), AVM 13 on
go-algorand v5.1.2 DevMode (`aclab-v1`). Raw output: `evidence/compile-matrix.json`
(public) and `evidence/raw/compile/*.json` (local, verbatim).

## Compile ladder

| Track | Attempt | Input | Options | Result | Approval / clear (B) |
|---|---|---|---|---|---|
| C0 | `C0-counter` | upstream `examples/counter` | defaults | **COMPILED** | 427 / 4 |
| C1 | `C1-escrow-arc4-strict` | original escrow, exact deps | ARC-4 (default), legacy codegen | **REJECTED**, 7 errors | — |
| C1 | `C1-escrow-evm-abi` | original escrow, exact deps | `--contract-abi evm`, legacy codegen | **REJECTED**, 3 errors | — |
| C2 | `C2-escrow-arc4-adapted` | escrow + S1–S3 | ARC-4, legacy, 4 named acknowledgements | **COMPILED** (1 warning) | 6,342 / 4 (3 extra pages) |
| C2.1 | `C2.1-escrow-arc4-reserve-guard` | C2 + native reserve guard (13 added lines) | same as C2 | **COMPILED** (1 warning) | 6,403 / 4 (3 extra pages) |
| C2.2 | `C2.2-escrow-arc4-depositor-storage` | C2.1 + depositor-funded storage (13 added, 4 changed) | same as C2 | **COMPILED** (1 warning) | 6,430 / 4 (3 extra pages) |
| C3 | `C3-escrow-asa` | AVM-only escrow with ASA and native tracks | ARC-4, legacy, 3 named acknowledgements | **COMPILED** | 5,906 / 4 (2 extra pages) |
| R | `R-PackedAddress`, `R-OzPacked`, `R-OzReordered` | public repros | ARC-4 | **REJECTED**, as expected, 1 error each | — |
| R | `R-PackedAddressFixed`, `R-OzSeparated`, `R-ErrorPc` | public repros | ARC-4 | COMPILED | — |
| COST | `FX-oz-cost` | one OpenZeppelin component at a time | ARC-4, legacy | COMPILED (OPENZEPPELIN_COST.md) | — |
| FX | `FX-lab-tokens-arc4` | LabToken, LabTaxedToken | ARC-4 | COMPILED | 2,514 / 2,567 |
| FX | `FX-lab-tokens-arc4-evm-routes` | same | ARC-4 + `--evm-calldata-routes` | COMPILED, **required** by the escrow | 3,028 / 3,080 |
| FX | `FX-reentrant-token-arc4-evm-routes` | LabReentrantToken (ESC-14) | ARC-4 + `--evm-calldata-routes` | COMPILED after moving `target` out of the slot that holds a `bool` (the same packing rule as C1) | 3,440 / 4 |
| WP | `WP-anchor-arc4` | WorkProofAnchor | ARC-4, unchanged source | COMPILED | 1,059 / 4 |
| PQ | `PQ-falcon-auth-arc4` | FalconAuthLab (AVM-only) | ARC-4 + `block-chainid` | COMPILED | 1,656 / 4 |

### C1 diagnostics, classified

| Diagnostic | Location | Class | ARC-4 | EVM ABI |
|---|---|---|---|---|
| `client` packed beside other fields | escrow:48 | address/storage | error | — |
| `payee` packed beside other fields | escrow:52 | address/storage | error | — |
| `treasury` packed beside `feeBps` | escrow:64 | address/storage | error | — |
| `_pendingOwner` packed beside `_paused` | OZ Ownable2Step:26 | address/storage | error | — |
| low-level call result | escrow:293 (`_send`) | unsupported semantics | error | error |
| low-level call result | OZ SafeERC20:164 | unsupported semantics, assembly | error | error |
| `address.balance` units | escrow:276 (`recoverSurplus`) | unsupported semantics | error | error |
| `msg.value` units | escrow:152, 154 | allowed adaptation | warning | warning |
| static call not read-only | escrow:155, 158, 276 | allowed adaptation | warning | warning |
| `address.code.length` | OZ SafeERC20:175 | address/code | warning | warning |

Why the EVM profile was not taken further: there, an Algorand account has no
160-bit identity, so reading `msg.sender` for one reverts. Callers must be
Ethereum keys acting through their xchain LogicSig account `A(E)`. The escrow is
built around `msg.sender` (client, arbiter, payee, owner), and the target users
are native Algorand accounts, so ARC-4 is the profile that fits. The EVM profile
remains an option for an Ethereum-key user base (not tested).

## Feature support (C2)

| Feature | Status |
|---|---|
| OpenZeppelin `Ownable2Step`, `Pausable`, `ReentrancyGuard` | supported after S1: a whole word must sit between `Pausable` and `Ownable2Step`; either order alone is refused |
| OpenZeppelin `SafeERC20` | supported with `low-level-call-outcome`; tokens must expose EVM calldata routes |
| Custom errors | supported; reported as a logged selector + `err` (name recoverable from TEAL) |
| Struct return from storage | supported (S2 keeps the public shape) |
| Native value via `msg.value` / `.call{value}` | supported in microAlgos; see F1 (fixed in C2.1), F4, F7 |
| `address(this).balance` as a storage meter | under `address-balance-units` it falls by exactly the box deposits a call creates; C2.2 prices storage with it (0 on the EVM) |
| Events | emitted as ARC-28 logs; Deposited decoded and checked (EVT-01) |
| Outgoing high-level call from Solidity to an ARC-4 app | encoded with the ARC-4 selector (`withdraw(address)void` → `0x900f3cf8`); used by the ESC-14 fixture |
| `keccak256(abi.encode(...))` | supported |
| Algorand Standard Assets as the escrow token | unsupported in C2.x (an ASA is not an application); supported in C3 through `libs/AVM.sol` |

## Runtime measurements (LocalNet, one run each; LocalNet speed says nothing about MainNet)

"—" means the value was not recorded in that run, not that it is zero.

| Action | AVM fees (µAlgo) | Group size | Inner txns | Opcode budget used | EVM gas (median) |
|---|---|---|---|---|---|
| deploy escrow | create + fund + `__postInit` | — | — | — | 1,816,148 |
| `deposit` (app token) | 11,000 | 8 | 3 | 4,996 | 191,049 |
| `deposit` (native) | 5,000 | — | — | — | — |
| `accept` | 2,000 | — | — | 552 | 30,574 |
| `release` | 3,000 | — | — | — | 85,396 |
| `withdraw` (app token) | 5,000 | — | 1 | — | 55,278 |
| `withdraw` (native) | 3,000 | — | 1 | — | — |
| WorkProofAnchor `anchor` | 2,000 | — | — | 469 | 47,607 (Anvil receipt) |
| FalconAuthLab `authorize` | 4,104 | 4 | — | 2,326 | — |

Box deposits paid by the escrow: the first deposit into a fresh escrow raised its
minimum balance by **108,200 µAlgo** (token: ESC-01; native: AVM-05). Each further
dust deal that was opened, cancelled and withdrawn left **79,700 µAlgo** locked
(AVM-06; the per-box breakdown was not measured). Fees and gas are not
comparable units and no price conversion is made.

## Runtime behaviour

See `evidence/test-matrix.csv` for every record. Summary of the C2 suite against
the original Foundry tests:

| Original Foundry test | AVM result |
|---|---|
| test_depositHoldsTheOfferWithItsTerms | PASS (ESC-01) |
| test_depositEmitsWhatTheServerChecks | PASS (EVT-01, ARC-28 log decoded) |
| test_depositRefusesBadTerms | PASS (ESC-11, ESC-11b boundaries) |
| test_oneDealPerClientAndRef_butNobodyCanTakeAnothersRef | PASS (ESC-20) |
| test_ethDepositNeedsTheExactValue | PASS (NATIVE-DEPOSIT) |
| test_feeOnTransferTokensAreRefused | PASS (ESC-13) |
| test_pauseStopsDepositsOnly | PASS |
| test_acceptThenReleasePaysThePayeeLessTheFee | PASS (ESC-02/03) |
| test_theFeeIsFixedAtDeposit | PASS |
| test_theClientMayReleaseThemselves | PASS |
| test_theClientCancelsBeforeAcceptance | PASS (ESC-04) |
| test_afterAcceptanceTheClientWaitsForTheDeadline | PASS (ESC-05) |
| test_arbiterOrPayeeRefund | PASS |
| test_acceptanceClosesAtAcceptBy | PASS (ESC-04b, exact boundary) |
| test_nobodyElseMovesADeal | PASS (ESC-08) |
| test_releaseNeedsAcceptance | PASS (ESC-15) |
| test_aReleasedDealIsFinal | PASS (ESC-09) |
| test_onlyTheOwnerConfigures | PASS (ESC-16) |
| test_aNewArbiterTakesOverAndTheOldOneIsOut | PASS (ESC-16b) |
| test_disallowingATokenLeavesOpenDealsAlone | PASS |
| test_withdrawPaysOnceAndRefusesNothing | PASS (ESC-07/10) |
| test_aReceiverThatRejectsEthBlocksOnlyItself | NOT APPLICABLE (E9) |
| test_reentrantWithdrawIsStopped | native receive-hook path: NOT APPLICABLE (E9). Token-callback path: PASS (ESC-14, the AVM refuses the nested call) |
| test_recoverSurplusNeverReachesEscrowedMoney | PASS for the token; native: DIVERGENT (AVM-02b) |
| test_plainEthTransfersAreRefused | DIVERGENT (E8) |
| testFuzz_moneyIsConserved | PASS as a seeded trace (TRACE-01: seed 20261218, 80 steps, model vs chain after every step); not a fuzzer |

The table holds for C2, C2.1 and C2.2 alike: each build passes the same 37
escrow tests (`escrow-avm-C2`, `escrow-avm-C2.1`, `escrow-avm-C2.2` in
`evidence/results.json`). On C2.2 every deposit also pays its quoted box deposit.

This is **not full parity**: one original test is not applicable as written
(and the original re-entrancy test only partly), two diverge, and on C2 the
native-value track fails a solvency invariant (F1). C2.1 closes F1 at the cost of
liveness when the storage reserve is empty (F7); C2.2 closes F2 and the deposit
half of F7.

C3 is a different contract and has its own suite: 28 tests for the rules, the asset
group, issuer powers and storage, plus a random trace on both tracks
(`tests/avm/escrow-asa*.test.js`). See C3_ASA_DESIGN.md.
