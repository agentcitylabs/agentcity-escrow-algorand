# EVM baseline — AgentcityProjectEscrow

Source: `agentcitylabs/agentcity-escrow` at `06d3300b8410ded50f3d0813eb950d47cae22665`
(2026-12-16), `src/AgentcityProjectEscrow.sol`, SHA-256
`f74c4c6f37b5a63bf3dde00305f731b17e90f11ed4dd164437fb8071dd49148e`. License
header: `UNLICENSED` (README: proprietary). Nothing from it is copied into this lab.

## Toolchain (from the checkout's own config)

| Item | Value |
|---|---|
| solc | 0.8.26, `evm_version = cancun`, optimizer on, 500 runs, legacy codegen (no `via_ir`) |
| OpenZeppelin | v5.1.0 (`69c8def5`), pinned in `foundry.lock` |
| forge-std | v1.17.0 (`f3dae6e6`) |
| Foundry used here | v1.10.1 |

## Test run

`forge test -vv` on the original source: **40 passed, 0 failed, 0 skipped** across
4 suites (`evidence/raw/evm-escrow-original-forge-test.log`, local). Of those, 26
are in `AgentcityProjectEscrow.t.sol` (25 unit tests and the fuzz test
`testFuzz_moneyIsConserved`, 512 runs); the other 14 cover the ENS off-chain
resolver (11), the deploy script (1) and the testnet token (2).

**Discrepancy with the handoff and the README:** both say "29 Foundry tests".
The checkout has 26 escrow tests and 40 in all. The handoff's other recollections
check out: OpenZeppelin v5, Client/Arbiter/Payee/Owner roles, `acceptBy` up to
30 days ahead, a work window of 1–90 days after `acceptBy`, and pull payments.

## Build facts

| Item | Value |
|---|---|
| Runtime size | 7,660 B (initcode 8,310 B) |
| Deployment gas | 1,816,148 |
| Bytecode SHA-256 (creation, hex text) | `626bab26…f8f14e` |
| Deployed bytecode SHA-256 (hex text) | `7d1d624a…5ce02d` |

Gas medians from `forge test --gas-report`: `deposit` 191,049, `accept` 30,574,
`release` 85,396, `refund` 58,068, `cancel` 56,024, `withdraw` 55,278.

## Adapted sources on the EVM

The same 40 tests, unchanged, on each adaptation (`npm run baseline:evm`):

| Source | Result | Log (local) |
|---|---|---|
| C2 (storage layout) | 40 passed | `evidence/raw/evm-escrow-c2-forge-test.log` |
| C2.1 (C2 + native reserve guard) | 40 passed | `evidence/raw/evm-escrow-c2.1-forge-test.log` |
| C2.2 (C2.1 + depositor-funded storage) | 40 passed | `evidence/raw/evm-escrow-c2.2-forge-test.log` |

Gas per test rises with each step, as expected: C2's `StoredDeal` uses more
storage slots, C2.1 adds a balance read and an SLOAD after storage writes, and
C2.2 adds two more balance reads in `deposit`.
Measured on the deterministic tests (gas as Foundry reports per test):

| Test | Original | C2 | C2.1 | C2.2 |
|---|---|---|---|---|
| test_depositHoldsTheOfferWithItsTerms | 248,669 | 272,666 | 274,835 | 275,093 |
| test_acceptThenReleasePaysThePayeeLessTheFee | 535,137 | 559,115 | 563,453 | 563,711 |
| test_theClientCancelsBeforeAcceptance | 353,318 | 381,365 | 385,703 | 385,961 |
| test_arbiterOrPayeeRefund | 525,530 | 573,573 | 582,249 | 582,765 |

## Behaviour manifest (from the source, not from memory)

State: `Status { None, Funded, Accepted, Released, Refunded }`. One deal per
`dealId = keccak256(abi.encode(client, ref))`.

| Entry point | Who | Preconditions | Effect |
|---|---|---|---|
| `deposit(ref, payee, token, amount, acceptBy, deliverBy)` | anyone (becomes client) | not paused; `payee` ≠ 0 and ≠ sender; token allowed; `0 < amount ≤ cap` (cap 0 = none); `now < acceptBy ≤ now + 30d`; `acceptBy + 1d ≤ deliverBy ≤ acceptBy + 90d`; id unused; ETH: `msg.value == amount`; token: `msg.value == 0` and exactly `amount` arrives | deal Funded with the current fee fixed; `held[token] += amount`; `Deposited` |
| `cancel(id)` | client | Funded; or Accepted and `now > deliverBy` | Refunded; client credited |
| `accept(id)` | arbiter | Funded and `now ≤ acceptBy` | Accepted |
| `release(id)` | arbiter (until `deliverBy`) or client (any time) | Accepted | Released; payee credited `amount − fee`, treasury `fee` |
| `refund(id)` | arbiter or payee | Funded or Accepted | Refunded; client credited |
| `withdraw(token)` | any creditor | credit > 0 | credit zeroed, `held` reduced, then paid (pull) |
| `setArbiter`, `setFee`, `setToken`, `pause`, `unpause` | owner | fee ≤ 10%, addresses ≠ 0 | configuration; fee applies to new deposits only |
| `recoverSurplus(token, to)` | owner | `balance − held > 0` | pays only the surplus |
| `transferOwnership` / `acceptOwnership` / `renounceOwnership` | OpenZeppelin `Ownable2Step` | | |

Errors: `BadAddress`, `BadAmount`, `BadDeadline`, `BadFee`, `TokenNotAllowed`,
`DealExists`, `WrongStatus(Status)`, `NotAllowed`, `TooLate`, `TooEarly`,
`NothingToWithdraw`, `TransferFailed`, `FeeOnTransferToken`, plus OpenZeppelin's.

There is **no dispute or split path**: the arbiter can only accept, release to the
payee fixed at deposit, or refund the client in full. Handoff case ESC-06 is
therefore not applicable.

EVM-only details that are not part of the business behaviour: gas, ABI encoding,
log topics, `dealId`'s concrete value (it hashes a 20-byte address on the EVM and
a 32-byte account on the AVM).
