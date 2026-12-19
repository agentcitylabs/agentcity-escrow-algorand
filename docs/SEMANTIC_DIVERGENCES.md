# Semantic divergences — escrow on the AVM (track C2)

Each entry gives the cause, what a user or integrator sees, and the test that
pins it. "Acknowledged" means a named `--allow-divergence` flag; puya-sol
refuses all of them by default.

## Source adaptation (C2)

`contracts/escrow/c2`, against `contracts/escrow/original`: 1 file, +43 / −14
(`diff contracts/escrow/original contracts/escrow/c2`). The original 40 Foundry tests pass unchanged on it.

| # | Change | Why | Effect |
|---|---|---|---|
| S1 | Bases reordered from `Ownable2Step, Pausable, ReentrancyGuard` to `Pausable, ReentrancyGuard, Ownable2Step` | OpenZeppelin's `_pendingOwner` was packed beside Pausable's `_paused` bool; under ARC-4 an address is a 32-byte account and cannot share a slot | Storage layout and constructor order change. The three bases do not depend on each other; behaviour, modifiers and the external interface are unchanged |
| S2 | Storage struct `StoredDeal` (addresses first, one slot each); `deals()` still returns the original `Deal` | `client` and `payee` were packed beside `status`, `feeBps`, `acceptBy` and `deliverBy` | Same public return shape and field order; storage layout only |
| S3 | `feeBps` declared after the mappings | it was packed beside `treasury` | storage layout only |

The contract is not upgradeable, so no deployed storage depends on the old layout.

## Compiler acknowledgements (C2)

| Flag | Where it bites | EVM | AVM | Test |
|---|---|---|---|---|
| `low-level-call-outcome` | `_send` (native `.call{value}`), OpenZeppelin `SafeERC20._callOptionalReturn` | a failed call returns `false`, then the code reverts (`TransferFailed`, `SafeERC20FailedOperation`) | a failed inner transaction aborts the whole call at once | ESC-12 (insufficient allowance: atomic, no state change). Revert data differs: algod reports the inner failure, not the custom error |
| `address-balance-units` | `recoverSurplus(address(0), to)` | `address(this).balance` in wei, all of it | microAlgos, and only what is **spendable** above the minimum balance | AVM-02b: the sweep took the storage reserve. See finding F4 |
| `msg-value-units` | `deposit` with `token == address(0)` | wei sent with the call | microAlgos of a payment placed immediately before the call in its group | NATIVE-DEPOSIT (exact payment required; a payment beside a token deposit is refused) |
| `staticcall` | `IERC20.balanceOf` in `deposit` and `recoverSurplus` | read-only enforced | ordinary inner application call, not enforced read-only | trusted only as far as the token application is trusted |

The remaining warning: `address.code.length` in `SafeERC20` returns the allocated
program capacity, not the exact code size. A token call that returns no data
reverts only if the target has no code; for an existing application that holds.

## Environment differences (no flag)

| # | Item | EVM | AVM (observed) | Test |
|---|---|---|---|---|
| E1 | Addresses | 20 bytes | 32-byte Algorand accounts; a contract is `bzero24 ++ appId`; its Algo is held by `sha512_256("appID" ++ appId)` | all |
| E2 | `dealId` | `keccak256(abi.encode(address20, ref))` | same formula over the 32-byte account | ESC-20 |
| E3 | Constructor | runs at deploy | `__postInit(...)` after create and funding; runs once | DEPLOY, AVM-03b |
| E4 | ABI | Solidity ABI, keccak selectors | ARC-4 methods (ARC-56 spec); `setFee(uint16,…)` is published as `setFee(uint64,…)`; out-of-range values are refused by an assert, not truncated | ESC-11c |
| E5 | Events | log topics | ARC-28 events in logs: a 4-byte selector then every field ARC-4 encoded, no indexed topics | EVT-01 |
| E6 | `block.timestamp` | current block | `LatestTimestamp`, the previous block's timestamp | ESC-04b (boundary accepted at exactly `acceptBy`), ESC-05 |
| E7 | Re-entrancy | `ReentrancyGuard` | algod refuses a re-entrant application call (`attempt to re-enter`) before the guard runs; a token cannot catch the failure, so the outer call always fails with it | ESC-14 |
| E8 | Plain native transfers | `receive` is absent, so a plain ETH send reverts | a payment to the escrow account runs no code and cannot be refused; it becomes surplus | PLAIN-TRANSFER (DIVERGENT) |
| E9 | Refusing receivers | a contract can revert on receive (`RejectsEth`) | no account can refuse a payment; `withdraw` pays its own funded sender | ESC-17 NOT_APPLICABLE |
| E10 | Storage cost | the caller pays gas for new slots | the **application's Algo balance** pays every box deposit, whoever calls, on either track; C2.2 makes `deposit` charge the depositor the measured amount in `msg.value` | AVM-05, AVM-05b, AVM-06, AVM-07: findings F1 (fixed in C2.1), F2 (fixed in C2.2), F7, F8 |
| E11 | Token interface | any ERC-20 contract | only token **applications** that accept EVM calldata (`--evm-calldata-routes`): `SafeERC20` sends raw EVM ABI bytes through Yul `call` | finding F3 |
| E12 | Lifecycle calls | n/a | update, delete, opt-in and close-out are refused | AVM-03 |
| E13 | Fees | gas paid by the sender | the caller pays its own fee plus every inner transaction (fee 0 each) and any budget padding; large transactions pay by size | measured in COMPATIBILITY_MATRIX |
| E14 | Deposit value | `msg.value == amount` (native) or `0` (token) | C2.2: `msg.value == principal + storageUsed`; the client quotes `storageUsed` before sending (simulate with an execution trace). Identical on the EVM, where `storageUsed` is 0 | AVM-06, every C2.2 deposit |
