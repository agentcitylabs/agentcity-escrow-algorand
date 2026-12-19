# Architecture — EVM path and the independent AVM lab adapter

```mermaid
flowchart LR
  subgraph existing["Existing AgentCity (unchanged)"]
    srv["AgentCity server"] --> evm["Escrow on Robinhood Chain (EVM)"]
  end
  subgraph lab["This lab (LocalNet only)"]
    core["settlement-core\nchain-neutral types"] --> adp["adapter-algorand\nflag + genesis guard + policy"]
    adp --> harness["ARC-56 harness\nsimulate → resources → padding"]
    harness --> esc["Escrow C2 / C2.1 / C2.2 (puya-sol)\nAVM application"]
    harness --> tok["LabToken app\n(EVM calldata routes)"]
    harness --> wp["WorkProofAnchor app"]
    wpcore["work-proof v1 encoder\nNode + Python"] --> wp
  end
  wpcore -.same digest.-> evmwp["WorkProofAnchor on Anvil"]
```

The lab adds nothing to the AgentCity server, its EVM routing, UI or production
configuration. The AVM path is reachable only through code in this project.

## Trust boundaries

| Boundary | Rule in code |
|---|---|
| Network | `assertLabNetwork` allows genesis id `aclab-v1` only and refuses MainNet, TestNet and BetaNet by id and hash, before every write |
| Feature flag | `AGENTCITY_ALGORAND_LAB_ENABLED` must be exactly `"true"`, or `submit` throws |
| Application | an intent names its app id; `submit` refuses another one |
| Actor | `prepare` checks the role against the source's role table; `submit` checks that the signer is the intent's actor |
| Fees | simulated before sending; refused above `feeCapMicroAlgos` |
| Replay | an idempotency key returns its first result and never resubmits (in memory in the lab: a durable journal is a next step) |
| Success | `verifyReceipt` confirms the round, the app id and the network, then re-reads the order from application state; a transaction id alone is never trusted |
| Keys | lab accounts are generated in memory and funded from the LocalNet faucet through `goal`; no mnemonic or key is written anywhere |

## Reference types

`NetworkRef`, `AccountRef`, `AssetRef` and `TxRef` carry a VM tag
(`packages/settlement-core`). AVM references use the genesis id and hash and
application ids, never an invented chain id. A 20-byte EVM address is never used
as an Algorand address. On-chain integers are bigints or decimal strings.

## Payment variants

| Variant | Status |
|---|---|
| App-level ERC-20-style token (`LabToken`, OpenZeppelin ERC20, compiled by puya-sol) | tested; requires `--evm-calldata-routes` on the token (F3) |
| Native microAlgos (`token == address(0)`) | tested; solvency finding F1 on C2, fixed in C2.1 (trade-off F7); depositor-funded storage in C2.2 |
| Algorand Standard Asset (`AC-LAB`) | not attempted: the escrow source cannot call an ASA (F3). Needs C3 |

## Calling a puya-sol application

1. Simulate the call in a full group with unnamed resources allowed.
2. Read the boxes, applications and accounts it touched, and the opcode budget it used.
3. Send a group that names those resources on padding calls to a trivial budget
   application. There are enough calls to cover the budget at 700 per application
   call, and the main call's fee covers its inner transactions.
4. If algod refuses for fee (large transactions pay by size), add the difference
   it names and send again. A refusal commits nothing.
5. Map a rejection's `pc` to the error name: from ARC-56 `sourceInfo`, plus the
   TEAL `err // Name` lines through `goal clerk compile -m`, because the ARC-56
   map does not list every error path.
