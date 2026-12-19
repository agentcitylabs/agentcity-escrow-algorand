# Threat model and findings — escrow C2, C2.1, C2.2 and C3 on the AVM

Scope: the C2-adapted escrow, C2.1 (C2 plus one native reserve guard) and C2.2
(C2.1 plus depositor-funded storage) compiled by puya-sol, their fixtures, the
lab adapter. Not audited; LocalNet evidence only. Every AVM escrow suite runs
against all three builds (`npm run test:avm:c2`, `test:avm:c2.1`, `test:avm`).
C3 is a design (C3_ASA_DESIGN.md) and is not covered here.

## Assets and actors

- **Escrowed principal:** app-token balances held by the escrow application, and
  microAlgos held in the escrow's account (native track).
- **Storage reserve:** Algos in the escrow account above what is owed, which pay
  for box minimum balances.
- **Actors:** client, payee, arbiter (hot key), owner, treasury, any third party.

## Invariants checked

| Invariant | Token track | Native track |
|---|---|---|
| A deal cannot be settled twice | holds (ESC-09, ESC-10) | holds |
| Only the roles the source names move a deal | holds (ESC-08, ESC-16, ESC-16b) | holds |
| A failed call leaves no partial state | holds (ESC-12, ESC-13, ESC-14, AVM-02, PQ-09) | holds |
| Independent deals do not leak into each other | holds (ESC-18) | not separately tested |
| Model and chain agree after every step of a random trace | holds (TRACE-01, both tracks mixed) | holds |
| `recoverSurplus` never reaches owed funds | holds (SURPLUS-TOKEN) | owed funds stay covered, but the storage reserve goes (AVM-02b, F4) |
| A payout cannot be re-entered | holds (ESC-14: the AVM refuses the nested call) | no receive hook exists (E9) |
| **What is owed is always withdrawable** | holds: box deposits are Algos, not tokens | **C2: violated** (AVM-05, AVM-07, F1). **C2.1, C2.2: hold** (AVM-05, AVM-05b, AVM-07) |
| The escrow pays nothing for a depositor's storage | C2, C2.1: violated (AVM-06, F2). **C2.2: holds** (AVM-06) | same |

## Findings

### F1 — High (native track): box deposits can be paid from escrowed principal

On the AVM, every box a call creates is paid from the application's own Algo
balance. In the native track, the clients' escrowed microAlgos are held in that
same balance. Nothing in the contract keeps the two apart.

Observed (AVM-05, one LocalNet run; the numbers repeat exactly across runs):

1. The owner calls `recoverSurplus(address(0), owner)`. Spendable balance drops to 0.
2. A client deposits 1,000,000 µAlgo. The new boxes raise the minimum balance by
   108,200, so the spendable balance is 891,800 against `held` = 1,000,000.
3. `release` creates credit boxes; the shortfall grows to 165,200.
4. The treasury withdraws its 25,000. The **payee's withdraw of 975,000 is
   refused** (`balance … below min`). It stays refused until someone pays the
   escrow account.

Impact: the last creditors of native-value deals cannot withdraw until the
account is topped up. No funds move to anyone else; the credit is intact. The
precondition (no reserve) is reached by the owner's own `recoverSurplus`, by F2,
or by deploying with too little funding.

It does not take a native deposit to trigger it. AVM-07: a client deposits
1,000,000 µAlgo, the owner sweeps the surplus (spendable = `held` exactly), and
then a **different account opens a token deal for 10 token units**. On C2 the
token deal succeeds and its boxes are paid from native principal: the shortfall
is 108,199 µAlgo (108,200 of box deposit, less one microAlgo of protocol
rewards). Anyone who can open a token deal can make the native track insolvent.

**Status: fixed in C2.1, re-tested.** C2.1 adds one private check,
`_checkNativeReserve()`, at the end of `deposit`, `release` and `_refund` (every
path that writes new storage): `address(this).balance >= held[address(0)]`, or
revert `InsufficientReserve()`. Under `address-balance-units` this reads the
spendable balance after the call's own boxes are paid. On the EVM it always
holds, so the 40 original Foundry tests still pass unchanged
(`evidence/raw/evm-escrow-c2.1-forge-test.log`). The diff against C2 is 13
added lines, none removed (`diff contracts/escrow/c2 contracts/escrow/c2.1`). On C2.1:
- AVM-05: after the sweep, the native deposit is refused with
  `InsufficientReserve`, `held` stays 0. After a top-up the same deposit
  succeeds and stays covered.
- AVM-05b: with a native deal accepted and the reserve swept to exactly `held`,
  `release` is refused. After a top-up it succeeds, and the payee and the
  treasury each withdraw exactly what they are owed.
- AVM-07: the stranger's token deposit is refused; no shortfall.

The guard turns insolvency into refusal; F7 describes the cost.

Fix options, small first:
- After any storage write on the native path, require
  `address(this).balance >= held[address(0)]` (in puya-sol this reads the
  spendable balance), so a call that would underfund fails instead.
- In `recoverSurplus(address(0), …)`, keep an explicit storage reserve.
- AVM-native (C3): the depositor pays the box deposit in the same group, or
  native value is held as an ASA or in a separate account.

### F2 — Medium: any caller can make the escrow pay for storage, permanently

A deal record is never deleted; only its status changes. Each deal therefore
keeps its box deposit locked. Observed (AVM-06): three 1-unit token deals, each
opened, cancelled and withdrawn by the same attacker, locked 239,100 µAlgo of the
escrow's Algos (79,700 per deal). The attacker paid 54,000 µAlgo in fees and got
every token unit back.

Impact: drains the storage reserve. When it is empty, new token deposits fail
(liveness), and on the native track F1 follows on C2. On C2.1 F1 cannot follow,
but every storage-creating call is refused instead (F7). On the EVM the attacker
pays for the storage they create. F2 is unchanged in C2.1 (AVM-06 records the
same 79,700 µAlgo per deal on both builds).

Fix options: the depositor pays the box deposit in the deposit group; a minimum
deposit; clearing a deal's storage once it is final and fully withdrawn; an
allowlist of depositors where that is acceptable.

**Status: fixed in C2.2, re-tested.** `deposit` reads the spendable balance
before its writes (the payment already in it) and after them; the difference is
the box deposit the call created, `storageUsed`. It then requires
`msg.value == principal + storageUsed` (principal is `amount` for native value,
0 for a token), else `BadAmount`. On the EVM storage never moves the balance, so
`storageUsed` is 0 and the rule is the original one: the 40 Foundry tests pass
unchanged (`evidence/raw/evm-escrow-c2.2-forge-test.log`). The diff against C2.1
adds 13 lines and changes 4 (`diff contracts/escrow/c2.1 contracts/escrow/c2.2`).

A client must know `storageUsed` before sending. The lab harness quotes it with a
simulate run that returns an execution trace of state changes
(`LabApp.quoteStorage`): every box the call writes or deletes, priced from its
final length and its length on the ledger. Quote and on-chain change matched
exactly in every case measured (108,200, 79,300, 108,200 and 79,700 µAlgo for
four consecutive deposits). The trace needs algod's developer API, which the
lab's LocalNet enables on loopback.

AVM-06 on C2.2: three dust deals; the depositor paid 324,600 µAlgo of box
deposits, the escrow's minimum balance rose by 239,100, and the escrow's
spendable balance rose by 85,502 (F8). On C2 and C2.1 the escrow paid 254,400
and 254,398 in the same test.

### F3 — Medium (interoperability): only EVM-calldata token applications work

OpenZeppelin `SafeERC20` (v5.1.0) calls the token through Yul
`call(gas(), token, …)` with raw EVM ABI calldata. An ARC-4 token application
matches no method for that, unless it was compiled with `--evm-calldata-routes`.
The first escrow run failed at the token's method router (`err` in its `match`).
It passed once the token was rebuilt with the routes.

Impact: the escrow cannot hold an Algorand Standard Asset, or any token
application without EVM calldata routes. Native stablecoins on Algorand are
ASAs. Real stablecoin support therefore needs a source change (an ASA path with
`libs/AVM.sol` asset operations, or a wrapper). That is C3 work, not a flag.

### F4 — Low: `recoverSurplus(address(0))` sweeps the storage reserve

Under `--allow-divergence address-balance-units`, `address(this).balance` is the
spendable balance above the minimum balance. `recoverSurplus` therefore treats
the reserve the deployer funded for future boxes as surplus (AVM-02b: 2,413,873
µAlgo recovered, leaving exactly minimum balance plus `held`). Owed funds stay
covered, but the next storage-creating call either fails or, on the native
track, eats into principal (F1).

On C2.1 the swept reserve no longer costs principal: the next storage-creating
call is refused until the account is topped up (AVM-05). The owner's sweep is
then a liveness lever, not a solvency one (F7).

### F5 — Info: unsolicited Algo cannot be refused

A payment to the escrow account runs no code (PLAIN-TRANSFER). It becomes
surplus. On the EVM the same plain ETH transfer reverts.

### F7 — Low (C2.1; deposits fixed in C2.2): an empty reserve stops deposits, releases and refunds

The C2.1 guard refuses every call that would leave native liabilities
uncovered. When the storage reserve is gone, through the owner's sweep (F4) or
through dust deals (F2), `deposit`, `release`, `refund` and `cancel` are refused
whenever they need a new box, **on either track**. `withdraw` is unaffected (it
creates no box), and nothing owed is lost. Anyone restores service by paying the
escrow account (AVM-05, AVM-05b).

Observed in the suite itself: after AVM-02 and AVM-02b swept the shared
escrow's reserve, a later token deposit in the same suite was refused with
`InsufficientReserve`. ESC-14 and EVT-01 now top up the reserve first and record
it (`reserveRestored` in their evidence).

Cost to an attacker on C2.1 (estimate from AVM-06's measured numbers, not
separately run): each dust deal locks 79,700 µAlgo of reserve for about 18,000
µAlgo in fees, so emptying a reserve of R costs about 0.23 R in fees.

On C2.2, deposits no longer touch the reserve: AVM-05 shows a native deposit
succeeding after the owner swept the reserve to zero. What remains is
settlement. `release`, `refund` and `cancel` create `credits[who][token]` boxes
paid by the escrow until `withdraw` zeroes them, which deletes the box and
returns its deposit. With the reserve swept to zero, the same AVM-05 run shows
`release` refused (`InsufficientReserve`) until a top-up. To hold reserve down,
an attacker now has to open a deal, paying its own deal box (about 79,700 µAlgo,
never returned), settle it and never withdraw, which locks one credit box of
escrow reserve per deal: they pay more than they lock. Operational mitigation:
do not sweep native surplus to zero (F4). Removing it needs settlement without
new boxes, which is the C3 design.

Observed again on a fresh deployment (public-run rehearsal,
`scripts/public-net-run.js --net localnet`, first attempt): an escrow funded
with only 300,000 µAlgo took a native deposit, an acceptance and a Work Proof
anchor, then refused the first `release` with `InsufficientReserve`, because the
payee and treasury credit boxes come from the escrow's own balance. Nothing
changed state. The public run therefore gives the escrow a 1 ALGO float (0.5 on
MainNet) and takes the unused part back with `recoverSurplus` at the end.
Deployment note: an operator must fund an escrow with a settlement float, not
only its minimum balance.

### F8 — Info (C2.2): returned box deposits become escrow surplus

`storageUsed` prices every box a deposit creates, including boxes a later call
deletes, such as the `held[token]` page when `held` returns to zero. A deleted
box returns its minimum balance to the escrow account, not to whoever paid for
it, so it becomes surplus the owner can recover (AVM-06: +85,502 µAlgo across
three dust deals). Depositors overpay slightly, the escrow never underpays.
C3's `close(id)` refunds a deal's box to its client.

### F6 — Info: verified safe

- An ARC-4 `uint64` argument standing in for Solidity `uint16` is range-checked
  (ESC-11c). A value of 65,786 is refused, not truncated to 250.
- `__postInit` cannot run twice (AVM-03b). Update, delete, opt-in and close-out
  are refused (AVM-03).
- Insufficient opcode budget aborts the whole group, with no partial effect (PQ-09).
- Deadlines hold at their exact boundary second (ESC-04b).
- Re-entrancy through a token application (ESC-14). A hostile token
  (`contracts/fixtures/LabReentrantToken.sol`) calls `escrow.withdraw` from
  inside the escrow's payout. algod refuses the nested call with `attempt to
  re-enter <escrow app id>`, so `ReentrancyGuard` is never reached on this path.
  The whole group fails: the credit, `held` and the token balances are
  unchanged, and the hostile token's own counter of attempts is not committed.
  Disarmed, the same credit pays exactly once and a second `withdraw` gets
  `NothingToWithdraw`. One difference from the EVM: a token cannot catch the
  nested failure on the AVM, so the outer withdraw always fails with it; on the
  EVM a token that swallows the guard's revert lets the outer withdraw finish.
- The Deposited event carries what the server checks (EVT-01): one ARC-28 log
  whose selector is `sha512_256("Deposited(byte[32],byte[32],address,address,address,uint256,uint64,uint64)")[0..4]`,
  with id = `dealId(client, ref)` and every field as deposited.

## C3 (ASA prototype): what it closes and what it adds

Closed: F3 (it holds ASAs), and the rest of F7 (settlement creates no storage, so it
works with an empty reserve: STO-01, STO-03). F8 is mostly closed: `close` returns the
deal's storage payment to the client; only the deposit for the shared `held` record
stays with the escrow.

| Id | Severity | Finding | State |
|---|---|---|---|
| A1 | High, if missed | An asset's clawback account can move units from the escrow to the escrow; the group check cannot see it (`Group` has no `AssetSender`) and would credit a new deposit | Refused by comparing the balance with what is owed after each deposit (ASA-10) |
| A2 | Accepted risk | An issuer with clawback can take units out of the escrow; with freeze it can stop payouts | Cannot be prevented on-chain. New deposits in that asset stop (ASA-08); other assets are unaffected. List only trusted issuers |
| A3 | Info | A payee who has not opted in cannot collect | Only their own claim fails; they opt in and try again (ASA-06) |
| A4 | Info | After `close`, the same client can open a new deal under the same id | By design; a server must key on id and transaction (RULES.md) |

C3 has not been reviewed by anyone outside this project. It has run on LocalNet and once
on TestNet, with a synthetic asset.

## Residual risks not covered

- Random traces (TRACE-01) cover deposit, accept, release, cancel, refund,
  withdraw and time warps, on both tracks, with valid and invalid actors, deals
  and terms. A JavaScript model of the source's rules predicts every outcome
  (success or exact error name) and every state read. The recorded runs use seed
  20261218 for 80 steps on each build (35 confirmed transactions each); seeds 1,
  7, 99 and 424242 also passed on C2.1 in development runs. That is far fewer
  cases than Foundry's fuzzer runs on the EVM, and owner actions are not in the
  action set.
- The native-path re-entry of the original test (a contract that re-enters from
  its ETH receive hook) has no AVM counterpart: no account runs code on receipt
  (E9).
- A token application that lies in `balanceOf`: trust in the token is the same as
  on the EVM, but `staticcall` is not read-only on the AVM.
- The arbiter is a hot key; the C2 port neither adds nor removes that trust.
- Events: only Deposited is asserted (EVT-01). The server's event indexing
  would need its own adapter: an ARC-28 log has no indexed topics.
