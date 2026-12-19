# Engineering feedback for puya-sol (draft, not sent)

Versions: puya-sol `8285292d4197c786ec7d5c4c5635bb8f69b29cbc`, Puya `96aa606f`,
solc 0.8.39 `ce47f2c8`, go-algorand v5.1.2-stable DevMode, algosdk 3.9.0, macOS 15
arm64. The contract is a job escrow using OpenZeppelin 5.1.0 `Ownable2Step`,
`Pausable`, `ReentrancyGuard` and `SafeERC20`.

## In short

- The original escrow does **not** compile as is: 7 errors under ARC-4. Four are
  addresses sharing a storage slot, two are low-level call results, one is
  `address.balance`. Every message pointed at the right line and named the fix.
- With storage reordered and four divergences acknowledged by name it compiles,
  and it ran on TestNet: app `781709922`, 15 of 15 checks
  ([PUBLIC_NETWORKS.md](PUBLIC_NETWORKS.md)).
- A second, AVM-only build (C3) holds ASAs through `libs/AVM.sol`. It passes its
  tests on LocalNet and ran on TestNet: app `781713905`, 19 of 19 checks. A token deposit costs
  less than half the fees it does in the `SafeERC20` build.
- Most useful to us next: ASA-backed ERC-20, then a replacement for `SafeERC20`.

## 1. `Ownable2Step` and `Pausable` cannot be combined, in either order

`Ownable2Step, Pausable` puts `_paused` beside `_pendingOwner`. Swapping them puts
it beside `_owner`. ARC-4 refuses both. It compiles only with a whole word between
them, which in our escrow happens to be `ReentrancyGuard`. Both are common bases,
so many contracts will meet this first.

Repros: `contracts/repros/OzPacked.sol` and `OzReordered.sol` (refused),
`OzSeparated.sol` (compiles), and `PackedAddress.sol` for the same rule in a struct.

**Suggestion:** in your OpenZeppelin alternatives, give `_paused` a whole word. That
removes the conflict and was cheaper in our measurement.

## 2. `SafeERC20` is the expensive component

Against a typed `transfer` with its result checked, `safeTransfer` added 541 bytes
and 484 opcodes per call. The other components are small; our hand-written
`Ownable2Step` was larger than OpenZeppelin's. Table and method:
[OPENZEPPELIN_COST.md](OPENZEPPELIN_COST.md).

It also calls the token with EVM calldata, so a token built without
`--evm-calldata-routes` rejects it at run time. The option's documentation covers
this, but the caller's compile log does not mention it.

**Suggestion:** a compiler note when a contract makes raw EVM-calldata calls.

## 3. ASA deposits: `AssetSender` is not readable from `Group`

To accept an ASA deposit, C3 checks the asset transfer in its group with
`Group.txnTypeEnum`, `txnSender`, `txnAssetId`, `txnAssetReceiver`,
`txnAssetAmount`, `txnAssetCloseTo` and `txnRekeyTo`. There is no accessor for
`AssetSender`, so a clawback looks like an ordinary transfer. An asset's clawback
account could move units from the escrow **to the escrow** and be credited with a
new deposit.

We refuse it by comparing the balance with what is owed after each deposit, and
test it (ASA-10). Other contracts may miss it.

**Suggestion:** add `Group.txnAssetSender(idx)`, and mention clawback next to the
asset accessors.

## 4. Where `msg.value` sits decides the group layout

`msg.value` is the payment right before the call. An ASA deposit that also pays
for storage must therefore be `[asset transfer, payment, call]`. Our first design
had the first two swapped, and `msg.value` would have read 0. An example of an ASA
deposit in the documentation would help.

## 5. Box deposits and native value share one balance

Documented ("The application pays for all new storage"), but the consequence for
escrows that hold native value is easy to miss. Under
`--allow-divergence address-balance-units`, `address(this).balance` is the
spendable balance. A contract that holds microAlgos for users can then pay new
box deposits out of that principal, with no error. Our escrow reached a state
where the last creditor's withdrawal was refused until someone topped the
account up (details in THREAT_MODEL F1). A token deal opened by any account has
the same effect, since its boxes come out of the same balance (AVM-07). A
balance guard after storage writes (`address(this).balance >= held`) fixes
solvency, but stops every storage-creating call once the reserve is empty
(THREAT_MODEL F7).

What worked for us (C2.2): `address(this).balance` under
`address-balance-units` falls by exactly the box deposits a call creates, so a
deposit can measure its own storage cost (spendable before the writes minus
after) and require it in `msg.value`. That is 0 on the EVM, so one source keeps
both behaviours. Clients price it in advance from a simulate execution trace
(box state changes), which matched on-chain exactly in every case we measured.

**Question:** would a compiler note on `msg.value`-holding contracts that also
grow storage be in scope? Or a documented pattern for depositor-funded box MBR?

## 6. Re-entrancy: the AVM stops it before `ReentrancyGuard` runs (FYI)

A hostile token application that calls the escrow's `withdraw` from inside the
escrow's payout is refused by algod with `attempt to re-enter <app id>`
(ESC-14). OpenZeppelin's `ReentrancyGuard` is never reached on that path, though
it still costs a storage read and write per guarded call. A Solidity caller
cannot catch the nested failure either, so the outer call always fails with it.
That is stricter than the EVM, and in our case harmless.

**Question:** is keeping `ReentrancyGuard` in ported code the recommended
practice (defence in depth, same source on both VMs), or is it worth a compiler
note?

## 7. Build: AppleClang 17

`puya-sol-runner-tests` fails with AppleClang 17 (`std::jthread` missing in
Apple's libc++, `tests/cpp/PuyaRunnerTests.cpp:101`). The compiler target and
manifest build fine. The docs already recommend Homebrew LLVM; a one-line note
that AppleClang builds the compiler but not that test target would save time.

## 8. Observed DevMode clock semantics (go-algorand, FYI)

`POST /v2/devmode/blocks/offset/{n}` adds `n` seconds to **every** new block, and
`0` freezes the clock. We first read it as an offset from the wall clock. This is
not a puya-sol issue, but it matters for anyone testing deadlines on LocalNet.

## 9. algosdk 3.9.0 (FYI)

`ABIType.decode` mis-decodes dynamic types (e.g. `byte[]`) when given a Node
`Buffer` view with a non-zero `byteOffset` (`input byte not enough to decode`).
A fresh `Uint8Array` decodes correctly.

## Questions for the team

1. Will the ASA-backed ERC-20 keep the `approve` / `transferFrom` flow, or will a
   deposit be a grouped asset transfer?
2. How will it treat a receiver that has not opted in, and an issuer that uses
   freeze or clawback?
3. Is ARC-4 the profile you recommend for contracts whose users are native Algorand
   accounts, with the EVM profile for Ethereum-key users?
4. Is reading `Group` at `Txn.groupIndex() - 2`, as C3 does, the pattern you would
   recommend for an ASA deposit?

## What we can offer

We can rerun the same tests and cost measurements on your OpenZeppelin alternatives
and on the ASA-backed ERC-20. In C3 every asset operation is in one library
(`contracts/escrow/c3/AsaToken.sol`), so that is where the standard would go.
