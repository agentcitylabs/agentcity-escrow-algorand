# Work Proof cross-VM anchor

## Schema

No versioned Work Proof schema exists in the AgentCity repository today. The
server seals evidence manifests (`server/evidence.js`) with sorted-key canonical
JSON and SHA-256, without domain separation. That production hashing is
untouched. The lab introduces an isolated envelope, `agentcity.work-proof.lab.v1`:

- canonical JSON per RFC 8785, restricted to objects, strings and booleans
  (integers are decimal strings, so no float rules apply);
- digest = `SHA-256( UTF8("agentcity.work-proof.lab.v1\n") || canonicalBytes )`;
- strict validation: exact field set, lowercase 64-hex hashes, decimal-string chain id and nonce.

Identity fields are synthetic lab fixtures (`LAB-FIXTURE-AGENT-1`), not a claim
about Magus or any registry entry.

## Vectors

`tests/vectors/work-proof-lab-v1.json`: six vectors (base, nonce changed, job
changed, one hex character of the deliverable hash changed, a Unicode job id, a
39-digit nonce). The Node encoder and an independent standard-library Python
verifier, which shares no code with it, agree on **6/6** canonical byte strings
and digests. Base digest:

```
873845551eb7a413d3b7fa85a642a2c04b45086cb3bd493e2ec3b1355390f1b5
```

## Anchor contract

`contracts/work-proof/WorkProofAnchor.sol` compiles **unchanged** with solc
0.8.26 (EVM) and puya-sol (AVM, 1,059 B approval). An entry can be written once
per (identity, job) pair, only by the publisher fixed at construction. There is
no update or delete.

| Check | EVM (Foundry) | AVM (LocalNet) |
|---|---|---|
| store and read back | PASS | PASS (WP-01) |
| duplicate refused | PASS | PASS (WP-02, `AlreadyAnchored`) |
| wrong actor refused | PASS | PASS (WP-03, `NotPublisher`) |
| zero digest refused | PASS | PASS (WP-04) |
| changed byte, other job, other identity do not verify | PASS | PASS (WP-05) |
| 31-byte digest refused by ABI decoding | PASS | PASS (WP-06, ARC-4 length check) |
| zero publisher refused | PASS | not run on the AVM |

## Same digest, two chains

| | EVM | AVM |
|---|---|---|
| Network | Anvil, chain id 31337 (local) | `aclab-v1`, genesis `DXG1OsDNPv6y2+z5hrjuvCaJGCzwdqVz6ir5Rp2fqco=` (local) |
| Contract | `0x5FbDB2315678afecb367f032d93F642f64180aa3` | app 6206 |
| Anchor transaction | `0x80fd7c1115dc3a44cc77018ebfb30083ecc60e2bc03b78b85f8d3a612bce3649`, block 2, 47,607 gas | `JDWXLJVNBKULOE5CF54WO52Z4VYMRJF2XRHFAIV563AN6REQL56Q`, round 1675, 2,000 µAlgo |
| `digestOf(identity, job)` read back | `0x8738…f1b5` | `8738…f1b5` |

**Result: the digests match byte for byte.** Both identifiers are local and resettable.

## What this proves, and what it does not

It shows that one publisher committed the same 32-byte digest for the same pair
on both chains. It does not show that the job was done, that any signature is
valid, that the two accounts belong to the same party, that the chains observed
each other, or that settlement was atomic. Trust rests on the publisher key on
each chain.
