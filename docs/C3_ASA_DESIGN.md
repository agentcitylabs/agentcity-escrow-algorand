# C3 design — an AVM-native escrow with an ASA payment track

Status: **prototype, not audited.** Ran on TestNet on 2026-12-19, 19/19 checks
([PUBLIC_NETWORKS.md](PUBLIC_NETWORKS.md)). Built in `contracts/escrow/c3/`
and tested by `tests/avm/escrow-asa.test.js` and `escrow-asa-traces.test.js`.

What changed from the first design while building it:

- **Group order.** It is `[asset transfer, payment, call]`. The design had the payment
  first, but `msg.value` is only ever the payment right before the call.
- **Two tracks, not three.** ASAs and microAlgos. Token applications stay on C2.2, so
  C3 needs no `SafeERC20`.
- **Balance check after a deposit** (ASA-10). An asset's clawback account could
  otherwise "deposit" units the escrow already holds for someone else.
- **`feeTo` in each deal.** It fixes the treasury at release, as the EVM escrow does.
- **`close` is for the client only**, because it frees the deal's reference for reuse.
- **Asset roles are not read.** `libs/AVM.sol` does not expose an asset's freeze and
  clawback addresses, so the owner must check them before listing an asset.

## Why C3

C2.2 keeps one Solidity source for both VMs and closes the findings that a
source-level change can close. Three remain, and none of them can be fixed while
the EVM build stays identical:

| Open item | Cause | Why C2.x cannot close it |
|---|---|---|
| F3: no Algorand Standard Asset (ASA) | `SafeERC20` only reaches token *applications* with EVM calldata routes | an ASA is not an application; moving one needs an asset transfer, which `libs/AVM.sol` provides but only under puya-sol (on solc its functions revert with "requires puya-sol") |
| F7 residual: an empty reserve stops `release`, `refund`, `cancel` | each creates `credits[who][token]` boxes, paid by the escrow until `withdraw` deletes them | the `credits` mapping is the EVM source's pull-payment design |
| Surplus from returned boxes (C2.2, AVM-06) | a box the depositor paid for and a later call deletes (`held[token]` back to 0) refunds the escrow, not the depositor | the same: `held` is a shared aggregate |

C3 is therefore a **separate source file** for the AVM, sharing rules, roles,
`dealId` and events with the EVM escrow, not its storage layout or transfer code.

## Goals and non-goals

Goals:
1. Hold and settle ASAs (a lab-created ASA in tests; a real stablecoin only after
   review) and native microAlgos.
2. The escrow never pays for storage: every box is paid by the depositor, and
   settlement creates no box.
3. Same state machine as the EVM escrow: statuses, roles, deadlines, fee fixed at
   deposit, pull payments, `dealId = keccak256(abi.encode(client, ref))`, the same
   event names and fields.

Non-goals: one source for both VMs; changing the EVM escrow; an upgrade path;
cross-chain settlement; any production deployment.

## Design

### 1. Token identity and rules

`token` stays a 32-byte account value. An ASA is named the way puya-sol already
names an application (`bzero24 ++ itob(id)`). Algorand assigns application and
asset ids from one counter, so an id names one or the other, never both:

```solidity
struct TokenRule { bool allowed; bool optedIn; uint256 maxAmount; }
```

The first `setToken` that allows an asset opts the escrow into the asset (`Asset.optIn`). The
opt-in raises the escrow's minimum balance by 100,000 µAlgo (protocol value);
the owner pays it in `msg.value`, measured as in `deposit`,
following the C2.2 rule that the escrow pays for nothing. Owner policy, checked
off-chain before listing: the asset's clawback and freeze addresses. They
cannot be refused for real stablecoins (their issuers keep both), so they are a disclosed trust assumption, not a reason to block.

### 2. Deposit groups

| Track | Group (in order) | Checked by the escrow |
|---|---|---|
| Native | `pay` (principal + storage) → app call | as C2.2: `msg.value == amount + storageUsed` |
| ASA | `axfer` (principal) → `pay` (storage) → app call | see below |

For the ASA track, the escrow reads the transaction two places before it
(`Txn.groupIndex() - 2`) with `Group.txnTypeEnum/txnSender/txnAssetId/
txnAssetReceiver/txnAssetAmount/txnAssetCloseTo/txnRekeyTo` and requires:
type `axfer`, sender = `msg.sender`, asset = the rule's `asaId`, receiver = the
escrow's own account, amount = `amount`, no close-to, no rekey. An ASA has no
transfer fee, so the C2 fee-on-transfer check is not needed; the exact-amount
check replaces it.

Storage is priced as C2.2 does it: the spendable balance before and after the
writes. The harness quotes it with `LabApp.quoteStorage` (simulate with an
execution trace; exact on LocalNet, see the C2.2 results).

### 3. Settlement without new boxes

The deal record carries what each party is owed. Its box is sized once, at
deposit, and paid by the depositor:

```solidity
struct StoredDeal {
    address client; address payee; address token; address feeTo;
    uint256 amount; uint256 payeeOwed; uint256 clientOwed; uint256 feeOwed;
    Status status; uint16 feeBps; uint64 acceptBy; uint64 deliverBy;
}
```

The box size is fixed because the first word (`client`) and the last (`status` and
the deadlines) are never zero, and zero words inside a stored span stay stored
(storage-format.md, "A span is stored whole"). STO-01 and STO-03 check it.
`release` and `refund` only move amounts between fields of that box. Payments
are pulled per deal:

- `claim(bytes32 id)`: pays the caller what the deal owes them, on its track.
- `claimFees(bytes32[] ids)`: the treasury collects fees over several deals.

`held[token]` stays as an aggregate for `recoverSurplus` and the balance checks. When
it returns to zero its box is deleted and the deposit for it stays with the escrow as
surplus; the next depositor pays for it again (28,500 µAlgo on LocalNet).

When every field of a final deal has been claimed, `close(bytes32 id)` deletes
the record and refunds its box deposit **to the client who paid it** (an inner
payment). After that, `deals(id)` reads as `None`; history lives in events. This
is the one behaviour the EVM escrow has no counterpart for, and the server's
indexer must read events rather than final records.

### 4. Payout transfers

| Track | Payout |
|---|---|
| Native | inner payment |
| ASA | `Asset.transfer(asaId, address(this), to, amount)` |

An ASA payout fails if the receiver has not opted in, or if the issuer froze the
receiver or the escrow. The whole call fails and nothing moves, so only that
claim is blocked: the AVM analogue of the EVM test
`test_aReceiverThatRejectsEthBlocksOnlyItself` (E9). A receiver opts in and
claims again.

### 5. What stays from C2.2

The reserve guard (`_checkNativeReserve`) stays, as a backstop: with
depositor-funded storage and settlement without boxes it should never fire, and
a trace that sees it fire is a bug. Re-entrancy: the AVM refuses re-entrant
application calls (ESC-14); `ReentrancyGuard` stays for the same reason as in
C2.x (defence in depth, the same review checklist).

## Tests (LocalNet)

All of these pass. Added to the plan: ASA-09 (one asset transfer cannot pay for two
deposits), ASA-10 (a clawback cannot pass as a deposit) and TOK-01 (listing).

Lab-created ASA only (`AC-LAB-ASA`, the lab account as every role, then a
variant with clawback and freeze held by a separate lab account).

| Id | Case | Expected |
|---|---|---|
| ASA-01 | deposit with the right `axfer` | Funded, `held` and the escrow's ASA balance rise by `amount` |
| ASA-02 | wrong asset id, wrong receiver, wrong amount, wrong sender | each refused, nothing moves |
| ASA-03 | `axfer` with close-to or rekey set | refused |
| ASA-04 | no `axfer` before the call, or it is not the preceding transaction | refused |
| ASA-05 | release then `claim` by payee and treasury | exact amounts, deal fields zeroed |
| ASA-06 | claim to a receiver not opted in | refused, credit intact; claim after opt-in succeeds |
| ASA-07 | issuer freezes the escrow's holding | claims refused; deposits refused; unfreeze restores both |
| ASA-08 | issuer claws back from the escrow | recorded: `held` exceeds the balance; `recoverSurplus` refuses; disclosed trust assumption |
| STO-01 | release, refund and cancel with the reserve swept to zero | all succeed (no new boxes) |
| STO-02 | `close` after full claim | box deleted, its deposit paid back to the client, escrow balance unchanged |
| STO-03 | every action in a seeded trace on all three tracks | escrow spendable never drops; guard never fires |
| EVT-02 | every event on every track | decoded fields equal the call's inputs |

The escrow rules (ESC-xx) run on both tracks. Fee-on-transfer, allowance and token
re-entrancy cases do not apply: an ASA has none of the three.

## Risks and open questions

1. **Asset roles.** A real stablecoin's issuer can freeze or claw back the
   escrow's holding. This cannot be engineered away on-chain; it must be stated
   to users.
2. **A short balance is shared.** After a clawback, whoever claims first is paid and the
   last claimant of that asset is not. Other assets and microAlgos are not affected.
3. **Group layout coupling.** The escrow reads the preceding transaction; any
   wallet or agent building the group must follow the layout exactly. The plain
   HTTP API (no SDK, AGENTS.md) would need to document the group shape.
4. **Server impact.** `claim(id)` instead of `withdraw(token)`, and closed deals
   read from events. Both change what the server checks.
5. **Reused references.** After `close`, the client can open a new deal under the same
   id. A server must not treat an id as used once and for all ([RULES.md](RULES.md)).

## Before real users

An audit, and a decision on the server changes in [RULES.md](RULES.md).
