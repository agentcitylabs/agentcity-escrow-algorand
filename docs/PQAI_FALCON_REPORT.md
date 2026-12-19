# PQAI Lab — native Falcon verification on the AVM

Separate, optional track. It does not change AgentCity's application-layer
Ed25519 + ML-DSA-44 signatures. **Falcon is not ML-DSA**: the AVM has no native
ML-DSA verifier here, and nothing in this track verifies ML-DSA.

## What is exposed

puya-sol exposes the AVM's `falcon_verify` as `Crypto.falconVerify(data,
signature, pubKey)` in `libs/AVM.sol`: deterministic Falcon-1024, compressed
signature, 1,793-byte public key, 1,700 opcodes. The contract
`contracts/pq/FalconAuthLab.sol` imports that library, so it is **AVM-only
Solidity**: it compiles with puya-sol and not with solc. It is still compiled
from Solidity (1,656 B approval).

Signatures come from `github.com/algorand/falcon` v0.2.0, the version
go-algorand v5.1.2 pins (`tools/falcon-signer`). Keys are test keys derived from
fixed seeds. They sign nothing but lab messages.

## Authorization message

```
DOMAIN ("agentcity.pqai.falcon.lab.v1", 32 B) || genesis hash (32 B) || app id (8)
|| key version (8) || action (8) || nonce (8) || expiry (8) || digest (32)   = 136 bytes
```

The genesis hash is read on-chain as `block.chainid` (puya-sol, under
`--allow-divergence block-chainid`), and the test checks it against algod's
genesis hash (PQ-00). The nonce must equal `nextNonce` and is consumed in the
same call that verifies. Enrolment and rotation are owner-only; rotation bumps
the key version, so every older signature stops matching.

## Results (LocalNet, `aclab-v1`)

| Test | Result |
|---|---|
| PQ-00 message binds genesis hash and app id | PASS |
| PQ-01 valid signature accepted | PASS |
| PQ-02 replayed nonce | PASS (`BadNonce`) |
| PQ-03 other digest / other action / flipped signature bit | PASS (`BadSignature` ×3) |
| PQ-03 non-enrolled key / 1,792-byte key | PASS (`WrongKey`, `BadKeyLength`) |
| PQ-04 signature made for another app | PASS (`BadSignature`) |
| PQ-05 signature made for TestNet's genesis hash | PASS (`BadSignature`) |
| PQ-06 expired | PASS (`Expired`) |
| PQ-07 enrolment by a non-owner | PASS (`NotOwner`) |
| PQ-08 old key after rotation / new key | PASS (`WrongKey` / accepted) |
| PQ-09 insufficient opcode budget | PASS: `dynamic cost budget exceeded, executing falcon_verify (1700)`; nonce not consumed |

No failed attempt consumed a nonce.

## Measurements (PQ-01)

| Item | Value |
|---|---|
| Public key | 1,793 B |
| Compressed signature | 1,227 B in the reported run; 1,227–1,233 B across runs (variable length) |
| Opcode budget used | 2,326 (`falcon_verify` 1,700) |
| Group | 4 transactions: the call plus padding for budget and resources |
| Fees | 4,104 µAlgo (4,104–4,105 across runs). algod charged by size: about 4.1 × the minimum for a 4-transaction group |
| Signed main transaction | 3,345 B (3,345–3,351 across runs) |

## Limits

- This authorizes a digest inside one application. It is not wallet authorization
  and does not make accounts, admin controls or the rest of the system
  post-quantum. Accounts and the app's admin remain Ed25519.
- No claim of an audited or quantum-resistant end-to-end system.
- A LogicSig path was not tried.
