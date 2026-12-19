# Public networks: the C2.2 and C3 escrows

The lab is LocalNet by default. This document covers its one exception: a single
scripted lab job, run against the real Algorand networks, with the C2.2 escrow
(depositor-funded storage) compiled by puya-sol.

Status: C2.2 passes on LocalNet and TestNet, 15/15 checks each. C3 passes on both, 19/19
(its own section below). MainNet has not run. The
sections below are filled in only from runs that actually happened. Each records its own
evidence file; nothing in them is projected.

## What the run does

`scripts/public-net-run.js --net localnet|testnet|mainnet`

1. Funds four role accounts from the deployer: arbiter, treasury, client, payee.
2. Deploys the budget app, the escrow C2.2 (owner = deployer, fee 250 bps) and
   WorkProofAnchor, then allows native ALGO.
3. **Job A, native ALGO, released.** The client deposits, paying its own deal
   box in the same group (quoted by simulate), and the arbiter accepts. A Work
   Proof digest is anchored and verified. The arbiter releases, then the payee
   and the treasury withdraw.
4. **Job B, native ALGO, refunded.** The client deposits, the arbiter refunds,
   and the client withdraws the full principal.
5. **Job C, lab token, released.** Same as Job A, using the lab ERC-20-style
   token app. Runs on TestNet and LocalNet only, never on MainNet.
6. Checks read back from application state (deal status, `held`, payouts, and
   that the reserve is covered), plus the `recoverSurplus` of the escrow's
   unused float.
7. Every role account is closed back to the deployer.

Writes go through the same non-production adapter as the E2E test. The adapter
checks policy and fee caps, uses idempotency keys and verifies receipts from
state.

| Job | LocalNet / TestNet | MainNet |
|---|---|---|
| A, native, released | 1 ALGO | 0.2 ALGO |
| B, native, refunded | 0.5 ALGO | 0.1 ALGO |
| C, lab token | 5 tokens | not run |
| Escrow float | 1 ALGO | 0.5 ALGO |
| Deployer must hold at least | 5.9 ALGO | 3.7 ALGO |

The deployer only needs to hold the amount in the last row. Most of it comes
back when the role accounts are closed. The application minimum balances stay
locked with the apps, because the apps cannot be deleted.

## Safety rails

- **Opt-in twice.** The network guard (`packages/adapter-algorand/localnet.js`)
  accepts a public network only when two variables name it:
  - `AGENTCITY_ALGORAND_NET`;
  - a matching `AGENTCITY_ALGORAND_PUBLIC_OK` (`testnet`, or
    `mainnet-real-funds`).

  It then checks that network's genesis id **and** hash. Pointing `ALGOD_URL`
  at another network fails.
- **MainNet** additionally needs `AGENTCITY_MAINNET_CONFIRM=I-accept-real-funds`
  (set by `npm run public:mainnet`).
- **No faucet and no clock control** on public networks. `goal`, the faucet and
  the DevMode block offset throw outside LocalNet.
- **Keys** live in `~/.agentcity-algorand-lab/` (mode 600), outside the
  repository. The four role accounts are created by the script, per network.
  The deployer is the owner's own account, the same on both networks: the owner
  enters its phrase once with `npm run set-deployer` (hidden input, saved only
  if it matches the expected address). Only addresses appear in output,
  evidence and screenshots.
- **The script refuses to start** if the deployer holds less than the planned
  total. It never asks for or moves more than the plan.
- **No fake value on MainNet.** The lab token is never deployed there.
- `--sweep` returns every role account's balance to the deployer if a run
  stops halfway.

## Publication note

Deploying publishes the compiled approval program (TEAL bytecode) of the
adapted escrow on a public ledger permanently. The Solidity source stays
unpublished. The owner approved TestNet and MainNet deployment for this lab
on 2026-12-18.

## LocalNet rehearsal

`evidence/public-net/localnet.json`, log `evidence/raw/logs/public-net-localnet.log`.

- **Result:** PASS, 15/15 checks. The deployer spent 1.340183 ALGO, including
  the token job and the minimum balances of four applications.
- **Job A deposit:** the storage quote was 108,200 µAlgo, paid by the client.
  Group fees were 5,000 µAlgo for each native deposit and 12,000 µAlgo for the
  token deposit.
- **First attempt:** refused at the first `release` with `InsufficientReserve`.
  The escrow had been funded with only 300,000 µAlgo, and the payee and
  treasury credit boxes are paid by the escrow (THREAT_MODEL F7). Nothing
  changed state. The run now gives the escrow a float and recovers it at the
  end.
- **Operational lesson:** fund an escrow with a settlement float, not only its
  minimum balance.

## TestNet

`evidence/public-net/testnet.json`, run completed 2026-12-19T08:57:19.404Z.

- **Result:** PASS, 15/15 checks, on the first attempt.
- **Cost:** the deployer went from 10 to 8.6598 ALGO, 1.3402 spent. Of that,
  0.5522 ALGO is the escrow account's minimum balance and stays there.
- **Deployer:** an HD account (ARC-52, `m/44'/283'/0'/0/0`). It has no 25-word
  form, so it signs through `packages/adapter-algorand/signer.js`. The LocalNet
  rehearsal was repeated with a random key of the same kind first.

| Application | Id |
|---|---|
| Budget app | [781709921](https://lora.algokit.io/testnet/application/781709921) |
| Escrow C2.2 | [781709922](https://lora.algokit.io/testnet/application/781709922) |
| WorkProofAnchor | [781709935](https://lora.algokit.io/testnet/application/781709935) |
| Lab token | [781709995](https://lora.algokit.io/testnet/application/781709995) |

| Step | Transaction |
|---|---|
| jobA-algo-deposit | [E3BDCGBOZQQ6JACL7FYC2I5UVDYQRTNRHLOTNFMN5KAU3V3KYA4Q](https://lora.algokit.io/testnet/transaction/E3BDCGBOZQQ6JACL7FYC2I5UVDYQRTNRHLOTNFMN5KAU3V3KYA4Q) |
| jobA-algo-accept | [LYX2K2K7B7P7EQVKDJTIKI7F6Z2GCQBKM6BTVA2YMQS7QR2QX7NA](https://lora.algokit.io/testnet/transaction/LYX2K2K7B7P7EQVKDJTIKI7F6Z2GCQBKM6BTVA2YMQS7QR2QX7NA) |
| jobA-algo-anchor-work-proof | [DY67OCT3XGT4NHF2X634UQKKJBDMY5WGESGDJBWNGMQR2JAUV7SA](https://lora.algokit.io/testnet/transaction/DY67OCT3XGT4NHF2X634UQKKJBDMY5WGESGDJBWNGMQR2JAUV7SA) |
| jobA-algo-release | [F5XCA5SNABPQHNUGDZPAXQNE6HNHFK3KGV53PHNCPHWMAUZYNTRA](https://lora.algokit.io/testnet/transaction/F5XCA5SNABPQHNUGDZPAXQNE6HNHFK3KGV53PHNCPHWMAUZYNTRA) |
| jobA-algo-payee-withdraw | [TX2J6UOSGL77JAVZTE4YTJLIVNLQVJ2BHXCF4QLCLVOJDWKEDGMQ](https://lora.algokit.io/testnet/transaction/TX2J6UOSGL77JAVZTE4YTJLIVNLQVJ2BHXCF4QLCLVOJDWKEDGMQ) |
| jobA-algo-treasury-withdraw | [RNWEK7P6PO24JHAWNA22NS5ITCLYIYXYQHN5ING3VS2VHG2MIQ2A](https://lora.algokit.io/testnet/transaction/RNWEK7P6PO24JHAWNA22NS5ITCLYIYXYQHN5ING3VS2VHG2MIQ2A) |
| jobB-algo-deposit | [L4PSXRJ2WX6PDWPB7HGXSYRDHTGADE3FQRQVAYZDBZZXWBHPI3KQ](https://lora.algokit.io/testnet/transaction/L4PSXRJ2WX6PDWPB7HGXSYRDHTGADE3FQRQVAYZDBZZXWBHPI3KQ) |
| jobB-algo-refund | [GQCECGPSUP6VXO6375XRB3JE5LKAZXVXTBRVTUL3RVAP3TEKLEBQ](https://lora.algokit.io/testnet/transaction/GQCECGPSUP6VXO6375XRB3JE5LKAZXVXTBRVTUL3RVAP3TEKLEBQ) |
| jobB-algo-client-withdraw | [IFSNZNEQ3BQCNQMPJZ7YNEOZXI6SXZSE6JVYU2KIAWOUG3BSIU3A](https://lora.algokit.io/testnet/transaction/IFSNZNEQ3BQCNQMPJZ7YNEOZXI6SXZSE6JVYU2KIAWOUG3BSIU3A) |
| jobC-token-approve | [7ZYHKR3RA2I3YZXMSBYOQJ6EK65FYZY4DU3AKEP6TAMPMOYRL6BA](https://lora.algokit.io/testnet/transaction/7ZYHKR3RA2I3YZXMSBYOQJ6EK65FYZY4DU3AKEP6TAMPMOYRL6BA) |
| jobC-token-deposit | [F3LDETOVEHST3L3X46L3TGG5UOZSFTKJGKJPENODZHMSSLKSGVOA](https://lora.algokit.io/testnet/transaction/F3LDETOVEHST3L3X46L3TGG5UOZSFTKJGKJPENODZHMSSLKSGVOA) |
| jobC-token-accept | [P2DZOLN6I7ROWADES2STIBWZJ7MOYZC2WULI7HBTIPATFMUDJOPA](https://lora.algokit.io/testnet/transaction/P2DZOLN6I7ROWADES2STIBWZJ7MOYZC2WULI7HBTIPATFMUDJOPA) |
| jobC-token-anchor-work-proof | [EYCCOWDOQ5SM6OYXNRFWLDNZIOQPR7WYCOPV23OVG5BTWWTLM7AA](https://lora.algokit.io/testnet/transaction/EYCCOWDOQ5SM6OYXNRFWLDNZIOQPR7WYCOPV23OVG5BTWWTLM7AA) |
| jobC-token-release | [SZAEGKRNOE3OCPXZ7TRBCUK5F6KHVM6W7TIKM53WVNYSMGQCSZFQ](https://lora.algokit.io/testnet/transaction/SZAEGKRNOE3OCPXZ7TRBCUK5F6KHVM6W7TIKM53WVNYSMGQCSZFQ) |
| jobC-token-payee-withdraw | [DPPDPAOQYV2FE2IPLBYNETOXRDFOGBQTCSYNBZLJF3YPMTFMFGVQ](https://lora.algokit.io/testnet/transaction/DPPDPAOQYV2FE2IPLBYNETOXRDFOGBQTCSYNBZLJF3YPMTFMFGVQ) |
| jobC-token-treasury-withdraw | [VNDVPJKAIMBVRAL37PRRID4RLGEFVJRJWROUSMOKJTUCGBMWVAIQ](https://lora.algokit.io/testnet/transaction/VNDVPJKAIMBVRAL37PRRID4RLGEFVJRJWROUSMOKJTUCGBMWVAIQ) |

## TestNet: the C3 escrow with an ASA

`scripts/c3-public-run.js`, `evidence/public-net/c3-testnet.json`, run completed
2026-12-19T11:16:32.234Z. The owner approved this run on 2026-12-19.

- **Result:** PASS, 19/19 checks, on the first attempt. Cost: 0.4908 TestNet ALGO.
- **Escrow C3:** [781713905](https://lora.algokit.io/testnet/application/781713905). The program on chain is byte for byte
  the one this project builds (5,906 bytes).
- **Asset:** [781713918](https://lora.algokit.io/testnet/asset/781713918), a synthetic AC-LAB with 6 decimals and no freeze
  or clawback account. It stands in for a stablecoin; no real one was used.
- **No float:** the escrow's reserve was emptied before the first job, and every
  settlement still worked. C2.2 needed 1 ALGO of float for the same.

| Step | Transaction |
|---|---|
| Client deposits 100 AC-LAB | [HX5NSP5TKBI2…](https://lora.algokit.io/testnet/transaction/HX5NSP5TKBI2CHIOQFTT42ZGG6IAWJZXDNGCYMCQIH74JL256J5Q) |
| Arbiter accepts | [WUKZA73ZCT6H…](https://lora.algokit.io/testnet/transaction/WUKZA73ZCT6H5PKCTNOC55YJOLEPTXKARARSMNEI5QYTE4OB6H5Q) |
| Arbiter releases | [3JUDX57IYX3U…](https://lora.algokit.io/testnet/transaction/3JUDX57IYX3UPRHA6ZEQUCVJLIDPGHMFMWWH5QOQZ6YYHLG2HZDQ) |
| Payee collects 97.5 | [CNFZ6PSFVL2K…](https://lora.algokit.io/testnet/transaction/CNFZ6PSFVL2KWYQAML4EDP5QU5SBO5YWTV5URO5WDJRPZ5B3ZUYQ) |
| Treasury collects 2.5 | [GP3IB5PCLDYJ…](https://lora.algokit.io/testnet/transaction/GP3IB5PCLDYJ3FZJOMKTOWFRFVD7436SREVHLLUU3BPDKDOV6RBQ) |
| Client closes the deal, storage returned | [RDXWORTCWYNN…](https://lora.algokit.io/testnet/transaction/RDXWORTCWYNN6C6A62IG7HTS5MB5PV6II3NJNG34GL5DEI4LLMFQ) |
| Client deposits 40 AC-LAB | [YP5XLBN7CLZW…](https://lora.algokit.io/testnet/transaction/YP5XLBN7CLZW76X7VCIDRNGHQHOLHRU6BRBICCFOO672DXVCFMUQ) |
| Arbiter refunds | [WSYWTZHHHFCP…](https://lora.algokit.io/testnet/transaction/WSYWTZHHHFCPRVLDZNCS3YY3LHKEHU5RRGGTFLO6MJTMRLEZEWUA) |
| Client collects 40 | [7OMXML2AT6LB…](https://lora.algokit.io/testnet/transaction/7OMXML2AT6LB4UMCPYY54LEKQS7XT55ASMIICBXG7UIBZLNBV6KQ) |
| Client closes the deal, storage returned | [ZNDCJ2SXYKDT…](https://lora.algokit.io/testnet/transaction/ZNDCJ2SXYKDTHK2A7ZPZOQ6QMS3FOXGIKVW6HKKA6N3YCBMQ7T6A) |

Attempts to cheat. A refused call never reaches a block, so the evidence is the error:

| Attempt | Refused with |
|---|---|
| the payee collects before the release | `NothingToWithdraw` |
| the payee releases the money to itself | `NotAllowed` |
| somebody else collects the payee's money | `NotAllowed` |
| the payee collects twice | `NothingToWithdraw` |
| a deposit without the asset transfer | `BadAssetTransfer` |
| a deposit one unit short | `BadAssetTransfer` |

The client, payee, arbiter and treasury are all accounts of the script. It shows that the contract
works on a public network. It does not show that it is safe for real funds: C3 has
not been audited. `c3-public-run.js` has no MainNet mode.

## MainNet

Not run yet. TestNet has passed; it runs once the deployer
`2JTTO7FMBII2KUCD7SFG7OMB6GQDXEWV4MX72DSGFESYLGA7SCPGN54OCI` is funded by
the owner.

## Screenshots

`npm run screenshots` writes `evidence/screenshots/<net>/` and an `INDEX.md`
for each network. It also writes
`~/Downloads/agentcity-algorand-screenshots.zip` with all of them.

- **TestNet and MainNet:** Lora explorer pages for every application, the
  escrow's boxes and account, the deployer, and each key transaction.
- **LocalNet:** no public explorer can read it, so the run's evidence page and
  the terminal logs of the rehearsal, `test:all` and `smoke` are captured
  instead.
