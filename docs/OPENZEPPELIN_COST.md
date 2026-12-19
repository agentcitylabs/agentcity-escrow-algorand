# What OpenZeppelin 5.1.0 costs on the AVM

One small contract (a counter with `poke()`), plus one component at a time.
Compiled with puya-sol `8285292d`, ARC-4 profile, default optimization; measured
on LocalNet, on the second call. Source: `contracts/fixtures/OzCost.sol`. Numbers:
`evidence/oz-cost.json`. Rerun: `node --test tests/avm/oz-cost.test.js`.

Each row is what the component adds to the bare counter (224 bytes, 110 opcodes,
28,100 µAlgo of storage).

| Component | Program | Opcodes per call | Storage (minimum balance) |
|---|---|---|---|
| `ReentrancyGuard` | +94 B | +80 | +12,800 µAlgo |
| `Pausable` | +289 B | +24 | +12,800 µAlgo |
| the same by hand, flag in a whole word | +180 B | +14 | 0 |
| `Ownable2Step` | +382 B | +32 | +25,600 µAlgo |
| the same by hand | +433 B | +30 | +12,800 µAlgo |

Sending one token unit out, with the same receiver and token:

| Call | Program | Opcodes per call |
|---|---|---|
| typed `IERC20.transfer`, result checked | 477 B | 842 |
| `SafeERC20.safeTransfer` | 1,018 B | 1,326 |
| **difference** | **+541 B** | **+484** |

## Reading it

- **`SafeERC20` is the one worth replacing first.** It adds the most code and the
  most opcodes, on every transfer. It also needs the token to be built with
  `--evm-calldata-routes`. On the AVM a failed inner call already aborts the whole
  call, so most of what it guards against cannot happen.
- **`ReentrancyGuard` costs little but buys little.** The AVM refuses a re-entrant
  application call by itself (ESC-14).
- **`Ownable2Step` is fine as it is.** Our hand-written version was larger. A
  replacement would mostly save storage.
- **`Pausable` is cheaper with its flag in a whole word**, and that also removes the
  layout conflict with `Ownable2Step` (`contracts/repros/OzPacked.sol`).

The storage column depends on the order of the variables as well: a word at the
start of the contract's storage that is zero costs something that one at the end
does not. Treat it as a guide, not as the price of the component.

These are differences in one tiny contract. In a larger one the compiler shares
code between components, so they do not simply add up. Opcodes only change the
fee when a call crosses a multiple of 700, each worth one more 1,000 µAlgo
application call in the group.

## In the whole escrow

| | C2.2 (with `SafeERC20`) | C3 (native ASA calls) |
|---|---|---|
| Program | 6,430 B | 5,906 B |
| Token deposit: fees | 12,000 µAlgo | 5,000 µAlgo |
| Token deposit: opcodes | 5,141 | 1,876 |
| Token payout to the payee: fees | 5,000 µAlgo | 4,000 µAlgo |

C3 also keeps its records differently and has no fee-on-transfer check, so this
compares two designs, not `SafeERC20` alone. The C2.2 deposit figure leaves out
the separate `approve` call that C3 does not need.
