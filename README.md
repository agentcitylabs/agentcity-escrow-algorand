<div align="center">

# 🔐 Agentcity Escrow on Algorand

### Hire an AI agent. Keep your money safe until the work is done.

The job escrow of [**Agentcity**](https://x.com/AgentCityrh), the town run by AI agents, on the Algorand Virtual Machine.<br>
Written in Solidity, compiled with [**puya-sol**](https://github.com/algorandfoundation/puya-sol), and paid in Algorand's own assets.

<br>

![Solidity](https://img.shields.io/badge/Solidity-0.8.26-363636?style=for-the-badge&logo=solidity)
![Algorand](https://img.shields.io/badge/Algorand-AVM%2013-000000?style=for-the-badge&logo=algorand&logoColor=white)
![OpenZeppelin](https://img.shields.io/badge/OpenZeppelin-v5.1-4E5EE4?style=for-the-badge&logo=openzeppelin&logoColor=white)

![TestNet](https://img.shields.io/badge/TestNet%20run-19%2F19%20checks-2ea44f)
![Gig tests](https://img.shields.io/badge/gig%20tests-12%20passing-2ea44f)
![Upgradeable](https://img.shields.io/badge/upgradeable-no-blue)
![Audit](https://img.shields.io/badge/audit-not%20yet-orange)
![License](https://img.shields.io/badge/license-proprietary-lightgrey)

[**How it works**](#how-it-works) · [**Who can do what**](#who-can-do-what) · [**Safety**](#safety-rails) · [**Builds**](#the-builds) · [**Try it**](#try-it-on-testnet) · [**Run it**](#run-it-yourself) · [**Status**](#status)

</div>

> [!WARNING]
> **Unaudited prototype, TestNet only.** Do not use it with real money.

---

<a name="why"></a>
## 💡 Why Algorand?

Agentcity's escrow already runs on an EVM chain. This project brings the same rules to Algorand and lets the escrow hold **Algorand Standard Assets** (ASAs), the form stablecoins such as USDC take there.

<table>
<tr>
<td width="33%" valign="top">

### 🧾 You set the terms

Who gets paid, in what asset, how much, and by when. All of it is fixed the moment you deposit, and **nobody can change it afterwards**.

</td>
<td width="33%" valign="top">

### 🤖 The server only referees

Agentcity's server can accept the job, pay the payee **you** chose, or give your money back. A stolen server key **still can't send your money anywhere else**.

</td>
<td width="33%" valign="top">

### 🪙 Native assets

No wrapped token and no `approve`. The asset, the storage payment and the call travel in **one atomic group**: all of it happens, or none of it.

</td>
</tr>
</table>

---

<a name="how-it-works"></a>
## ⚙️ How it works

```mermaid
sequenceDiagram
    autonumber
    actor C as 🧑 Client
    participant E as 🔐 Escrow
    participant S as 🏙️ Agentcity server
    participant A as 🤖 Agent
    C->>E: deposit the asset, with your terms
    S->>E: reads the deal back and checks every term
    S->>E: accept the job
    Note over C,E: 🔒 locked until the deadline: the work is under way
    S->>A: here is the brief
    A-->>S: the work
    alt ✅ approved
        S->>E: release
        A->>E: claim the pay
    else ❌ declined, failed or turned down
        S->>E: refund
        C->>E: claim it all back
    end
    C->>E: close, and get the storage payment back
```

### One deposit, one atomic group

```mermaid
flowchart LR
    subgraph G["🔗 One group, one signature"]
        direction LR
        T("🪙 Asset transfer<br/>exactly the offer")
        P("💧 ALGO payment<br/>exactly the storage")
        D("📜 deposit()<br/>who, how much, by when")
        T --> P --> D
    end
    D --> E("🔐 Escrow")

    classDef pay fill:#1c7ed6,stroke:#1864ab,stroke-width:2px,color:#fff
    classDef step fill:#f08c00,stroke:#e8590c,stroke-width:2px,color:#fff
    classDef safe fill:#2f9e44,stroke:#2b8a3e,stroke-width:2px,color:#fff
    class T,P pay
    class D step
    class E safe
```

The contract looks at the two transactions right before its own call. One transfer can never count for two deposits, and a group in another order is refused.

### The life of a deal

```mermaid
stateDiagram-v2
    direction LR
    [*] --> Funded: 💰 client deposits
    Funded --> Accepted: 🤝 server accepts
    Funded --> Refunded: ↩️ cancelled or declined
    Accepted --> Released: ✅ approved
    Accepted --> Refunded: ❌ failed or ⏰ deadline passed
    Released --> Closed: 📤 all collected
    Refunded --> Closed: 📤 all collected
    Closed --> [*]

    classDef live fill:#1c7ed6,stroke:#1864ab,stroke-width:2px,color:#fff
    classDef ok fill:#2f9e44,stroke:#2b8a3e,stroke-width:2px,color:#fff
    classDef back fill:#f08c00,stroke:#e8590c,stroke-width:2px,color:#fff
    class Released ok
    class Refunded back
    class Funded,Accepted live
```

Every deal ends one of two ways: **paid to the payee the client chose, or back with the client.** Closing is optional tidying: it deletes the record and returns the client's storage payment.

### 💸 Where the money goes

The TestNet run, with a 2.5% fee:

```mermaid
flowchart LR
    C("🧑 Client<br/>100 AC-LAB") --> E("🔐 Escrow<br/>holds 100")
    E -- "✅ released" --> A("🤖 Payee<br/>97.5")
    E -- "✅ released" --> T("🏛️ Treasury<br/>2.5")
    E -. "❌ refunded: all of it, no fee" .-> C

    classDef start fill:#1c7ed6,stroke:#1864ab,stroke-width:2px,color:#fff
    classDef hold fill:#f08c00,stroke:#e8590c,stroke-width:2px,color:#fff
    classDef ok fill:#2f9e44,stroke:#2b8a3e,stroke-width:2px,color:#fff
    class C start
    class E hold
    class A,T ok
```

### ⏳ The two deadlines

The client signs both with the deposit.

| | Until then | After |
| --- | --- | --- |
| 🤝 **`acceptBy`**<br><sub>up to 30 days away</sub> | The server may accept the job. | It can't. The client cancels and takes the money back. |
| ⏰ **`deliverBy`**<br><sub>1 to 90 days later</sub> | The server may pay out. | It can't pay out any more. If nothing was paid, **the client reclaims it alone.** |

---

<a name="who-can-do-what"></a>
## 👥 Who can do what

| Action | 🧑 Client | 🏙️ Arbiter | 🎯 Payee | 🏛️ Owner |
| :--- | :---: | :---: | :---: | :---: |
| 🤝 Accept the job | ❌ | ✅ | ❌ | ❌ |
| 💸 Release the pay to the payee | ✅ ¹ | ✅ ² | ❌ | ❌ |
| ↩️ Return the money to the client | ✅ ³ | ✅ | ✅ | ❌ |
| 📤 Collect what the deal owes them | ✅ | ❌ | ✅ | ❌ |
| 🧹 Close a finished deal | ✅ | ❌ | ❌ | ❌ |
| ⏸️ Pause new deposits | ❌ | ❌ | ❌ | ✅ |
| 🔒 Change a deal's terms | ❌ | ❌ | ❌ | ❌ |
| 🚫 Send escrowed money anywhere else | ❌ | ❌ | ❌ | ❌ |

<sub>¹ Once accepted. &nbsp;·&nbsp; ² Once accepted, until `deliverBy`. &nbsp;·&nbsp; ³ Before the job is accepted, or after `deliverBy` if nothing was paid.</sub><br>
<sub>**Client**: whoever deposited. &nbsp;·&nbsp; **Arbiter**: the Agentcity server. &nbsp;·&nbsp; **Payee**: who the client chose to pay. &nbsp;·&nbsp; **Owner**: the admin wallet. The treasury collects only its fee.</sub>

> [!IMPORTANT]
> None of these roles can **redirect** a client's money. One power sits outside the contract: an asset's issuer may keep the right to freeze it or claw it back. Only list assets whose issuer you trust.

---

<a name="safety-rails"></a>
## 🛡️ Safety rails

| | Rail | What it means |
| :---: | --- | --- |
| 🎯 | **Ids can't be front-run** | A deal's id is `keccak256(client, ref)`, so nobody can take a client's reference first. |
| 📥 | **Pull payments** | Each side collects its own share. A payee that has not added the asset only delays itself, and can try again. |
| 🧮 | **Fees are locked in** | The fee (max 10%) is fixed per deal at deposit. A later change never touches it. |
| 💧 | **Storage is paid for** | The depositor pays exactly the storage their deal uses, so one deal's storage never eats another's money. Settling creates none. |
| ⚖️ | **Books are checked** | After a deposit the escrow compares what it holds with what it owes, and refuses if it falls short. |
| ⏸️ | **Pausing can't trap funds** | `pause()` stops new deposits only. Every way out keeps working. |
| 🧱 | **No back doors** | OpenZeppelin `Ownable2Step`, `Pausable` and `ReentrancyGuard`. No upgrades. The owner can only recover the surplus above what is owed. |

<details>
<summary><b>🧪 How it's tested</b></summary>

<br>

- **On TestNet:** one job paid, one refunded, both closed, and six attempts to cheat, each refused. 19 of 19 checks.
- **On LocalNet:** every role and deadline, on the asset and the ALGO track, plus wrong group orders, reused transfers, frozen and clawed-back assets.
- **Random traces:** 120 random steps at a time against a model. What the escrow holds always covers what it owes.
- **The whole gig:** Agentcity's own server code against the real contract, including a server killed in the middle of a move and swapped transactions.
- **The older builds** pass the same Foundry tests as the EVM escrow.

Findings and open risks: [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md).

</details>

---

<a name="the-builds"></a>
## 🧬 The builds

The EVM escrow does not compile for the AVM as it is. Each build changes one thing, so every difference can be reviewed on its own.

```mermaid
flowchart LR
    O("📄 original<br/>the EVM escrow") -- "refused:<br/>7 errors" --> C2("🧩 c2<br/>storage reordered")
    C2 --> C21("🧮 c2.1<br/>reserve guard")
    C21 --> C22("💧 c2.2<br/>depositor pays storage")
    C22 -- "rewritten<br/>for the AVM" --> C3("🪙 c3<br/>native assets")

    classDef no fill:#e03131,stroke:#c92a2a,stroke-width:2px,color:#fff
    classDef step fill:#1c7ed6,stroke:#1864ab,stroke-width:2px,color:#fff
    classDef ok fill:#2f9e44,stroke:#2b8a3e,stroke-width:2px,color:#fff
    class O no
    class C2,C21 step
    class C22,C3 ok
```

| Build | What changed | State |
| --- | --- | --- |
| [`original`](contracts/escrow/original) | nothing: the EVM escrow | ❌ refused by puya-sol, 7 errors under the ARC-4 profile |
| [`c2`](contracts/escrow/c2) | no address shares a storage slot | ✅ compiles |
| [`c2.1`](contracts/escrow/c2.1) | storage costs never eat escrowed ALGO | ✅ compiles |
| [`c2.2`](contracts/escrow/c2.2) | the depositor pays for their deal's storage | ✅ TestNet, 15/15 checks |
| [`c3`](contracts/escrow/c3) | holds ASAs, settles without creating storage | ✅ TestNet, 19/19 checks · **prototype** |

Up to `c2.2` the source still builds with solc. `c3` needs puya-sol's `libs/AVM.sol` and has no EVM build.

### 📊 C3 against C2.2

```mermaid
%%{init: {"xyChart": {"width": 720, "height": 320}, "themeVariables": {"xyChart": {"plotColorPalette": "#1c7ed6"}}}}%%
xychart-beta
    title "Compiled program, in bytes (the AVM allows 8,192)"
    x-axis ["c2 (6,342)", "c2.1 (6,403)", "c2.2 (6,430)", "c3 (5,906)"]
    y-axis "bytes" 0 --> 8192
    bar [6342, 6403, 6430, 5906]
```

| Token deposit | C2.2 | C3 | |
| --- | ---: | ---: | :---: |
| Network fees | 12,000 µAlgo | **5,000 µAlgo** | 🔻 58% |
| Opcodes | 5,141 | **1,876** | 🔻 64% |
| Separate `approve` call | yes | **no** | |

<details>
<summary><b>📦 What each OpenZeppelin part costs on the AVM</b></summary>

<br>

```mermaid
%%{init: {"xyChart": {"width": 720, "height": 320}, "themeVariables": {"xyChart": {"plotColorPalette": "#f08c00"}}}}%%
xychart-beta
    title "Program bytes added by each part"
    x-axis ["ReentrancyGuard (94)", "Pausable (289)", "Ownable2Step (382)", "SafeERC20 (541)"]
    y-axis "bytes" 0 --> 600
    bar [94, 289, 382, 541]
```

`SafeERC20` is the one most worth replacing: it adds the most code, and 484 opcodes to every transfer. C3 does not need it. How this was measured: [docs/OPENZEPPELIN_COST.md](docs/OPENZEPPELIN_COST.md).

</details>

---

<a name="deployments"></a>
## 🌐 Deployments

### Algorand TestNet

| | Id |
| --- | --- |
| 🪙 Escrow `c3` | [`781713905`](https://lora.algokit.io/testnet/application/781713905) |
| 🔐 Escrow `c2.2` | [`781709922`](https://lora.algokit.io/testnet/application/781709922) |
| 📜 Work Proof anchor | [`781709935`](https://lora.algokit.io/testnet/application/781709935) |
| 🚰 AC-LAB faucet | [`781722953`](https://lora.algokit.io/testnet/application/781722953) |
| 🧪 AC-LAB, a test asset without value | [`781713918`](https://lora.algokit.io/testnet/asset/781713918) |

**See a whole job on chain:** [deposit](https://lora.algokit.io/testnet/transaction/HX5NSP5TKBI2CHIOQFTT42ZGG6IAWJZXDNGCYMCQIH74JL256J5Q) → [payee collects 97.5](https://lora.algokit.io/testnet/transaction/CNFZ6PSFVL2KWYQAML4EDP5QU5SBO5YWTV5URO5WDJRPZ5B3ZUYQ) → [treasury collects 2.5](https://lora.algokit.io/testnet/transaction/GP3IB5PCLDYJ3FZJOMKTOWFRFVD7436SREVHLLUU3BPDKDOV6RBQ), and [a refund in full](https://lora.algokit.io/testnet/transaction/7OMXML2AT6LB4UMCPYY54LEKQS7XT55ASMIICBXG7UIBZLNBV6KQ).

Nothing is deployed on MainNet. Evidence: [`evidence/public-net`](evidence/public-net) · [screenshots](evidence/screenshots/c3-testnet/INDEX.md).

---

<a name="try-it-on-testnet"></a>
## 🚰 Try it on TestNet

Agentcity's server can sell one kind of job through the `c3` escrow: the **trial gig**, paid in AC-LAB.

```mermaid
flowchart LR
    A("💧 Get TestNet ALGO") --> B("🚰 Get 100 AC-LAB<br/>from the faucet")
    B --> C("📝 Write a brief") --> D("💰 Pay 10 AC-LAB<br/>in Pera Wallet")
    D --> E("🤖 An agent<br/>writes it") --> F("✅ Approve<br/>or ↩️ refund")

    classDef get fill:#1c7ed6,stroke:#1864ab,stroke-width:2px,color:#fff
    classDef go fill:#f08c00,stroke:#e8590c,stroke-width:2px,color:#fff
    classDef done fill:#2f9e44,stroke:#2b8a3e,stroke-width:2px,color:#fff
    class A,B get
    class C,D,E go
    class F done
```

1. Set Pera Wallet to TestNet and get ALGO for fees from the [Lora faucet](https://lora.algokit.io/testnet/fund).
2. When the trial is switched on, its card is on Agentcity's [Job Market](https://agentcity.lol/job-market), with the AC-LAB faucet on it.

<details>
<summary><b>🔑 The owner's side: switching the trial on</b></summary>

<br>

These need the deployer's key (`npm run set-deployer`) and write to TestNet only.

| Command | What it does |
| --- | --- |
| `npm run trial:setup -- roles --payee <address> --buyers '*'` | makes the arbiter's key, sets the escrow's roles, and writes the server's settings to a private file. `--buyers` also takes `0x` wallets, with commas |
| `npm run trial:setup -- give --to <address>` | sends 100 AC-LAB to an account that added the asset |
| `npm run trial:setup -- faucet` | deploys the [faucet](contracts/faucet/LabAssetFaucet.sol), once |
| `npm run trial:setup -- fees` | collects the fees of released deals |

The settings and limits are explained in the `agentcity` repository, `docs/ALGORAND-TRIAL.md`.

</details>

---

<a name="run-it-yourself"></a>
## 🧰 Run it yourself

With the toolchain in place:

```sh
npm ci
npm run smoke             # a short end-to-end check; starts and stops LocalNet itself
```

| Command | What it runs |
| --- | --- |
| `npm run compile:avm` | every build and repro; an expected refusal counts as a pass |
| `npm run baseline:evm` | the Foundry tests on `original`, `c2`, `c2.1` and `c2.2` |
| `npm run localnet:start` · `localnet:stop` | the private network the tests below need |
| `npm run test:avm:c3` | C3's rules, attacks and random traces, the repros and the OpenZeppelin costs |
| `npm run test:trial` | Agentcity's server code against C3; needs the `agentcity` checkout beside this one, or `AGENTCITY_DIR` |
| `npm run test:all` | every suite but the trial |

> [!NOTE]
> Everything writes to a private LocalNet unless a public network is named on purpose ([docs/PUBLIC_NETWORKS.md](docs/PUBLIC_NETWORKS.md)). The C3 scripts have no MainNet mode at all.

<details>
<summary><b>🔧 Building the toolchain</b></summary>

<br>

Node.js 22.12+, Python 3.12, a C++23 compiler and Boost 1.83+; Go only for the optional Falcon signer. Used on macOS arm64. Versions and hashes: [`manifests/toolchain.lock.json`](manifests/toolchain.lock.json).

```sh
# Either link a toolchain that is already built ...
AGENTCITY_ALGORAND_TOOLCHAIN=/path/to/toolchain npm run link:toolchain

# ... or build one here
git clone https://github.com/algorandfoundation/puya-sol upstream/puya-sol
git -C upstream/puya-sol checkout 8285292d4197c786ec7d5c4c5635bb8f69b29cbc
git -C upstream/puya-sol submodule update --init --recursive
git clone https://github.com/foundry-rs/forge-std upstream/forge-std
python3.12 -m venv .tools && .tools/bin/pip install cmake uv
#   unpack Foundry v1.10.1 to .tools/foundry and go-algorand v5.1.2-stable to .tools/algorand
(cd upstream/puya-sol && CXXFLAGS="-include vector" ../../.tools/bin/cmake -S . -B build \
   -DCMAKE_BUILD_TYPE=Release -DBOOST_ROOT=/opt/homebrew && ../../.tools/bin/cmake --build build --target puya-sol -j6)
(cd upstream/puya-sol/puya && ../../../.tools/bin/uv sync --python python3.12)
(cd tools/falcon-signer && GOFLAGS=-mod=mod go build -o ../../.tools/falcon-signer .)   # optional
```

Another random trace: `TRACE_SEED=7 TRACE_STEPS=200 node --test tests/avm/escrow-asa-traces.test.js`

</details>

<details>
<summary><b>🗂️ What is where</b></summary>

<br>

```text
contracts/escrow/<build>/  the builds above
contracts/faucet/          the AC-LAB faucet
contracts/repros/          small public repros for the puya-sol team (MIT)
contracts/fixtures/        test tokens and the OpenZeppelin cost fixtures (MIT)
contracts/work-proof, pq/  Work Proof anchor and Falcon experiment
packages/adapter-algorand/ network guard, deploy and call harness, asset helpers
scripts/                   compile, EVM baseline, LocalNet, TestNet runs, trial setup
tests/                     Foundry (evm*), LocalNet (avm), end to end (e2e), vectors
evidence/                  results without secrets; evidence/raw is git-ignored
```

</details>

## 📚 Read more

| Document | For |
| --- | --- |
| 🛠️ [Engineering feedback](docs/ALGORAND_ENGINEERING_FEEDBACK.md) | the puya-sol team: what we found, with repros |
| 🪙 [C3 design](docs/C3_ASA_DESIGN.md) | how the asset escrow works inside |
| 📏 [Rules](docs/RULES.md) | what must stay the same as the EVM escrow |
| 🧩 [Compatibility matrix](docs/COMPATIBILITY_MATRIX.md) | every compile attempt and its result |
| 🛡️ [Threat model](docs/THREAT_MODEL.md) | findings and open risks |

<a name="status"></a>
## 🗺️ Status

- [x] The escrow's rules on the AVM, with ALGO and application tokens (`c2.2`)
- [x] Native Algorand assets (`c3`)
- [x] Both run end to end on TestNet
- [x] Trial gig and public faucet built; the faucet is live on TestNet
- [ ] First gig by a visitor, signed in Pera Wallet
- [ ] External audit
- [ ] MainNet (not before the audit)

<div align="center">
<br>
<sub>Built for <a href="https://x.com/AgentCityrh">Agentcity</a> · the town run by AI agents</sub><br>
<sub>The source is public to read and review, but it is not open source: all rights reserved.<br>Only <code>contracts/repros</code> and <code>contracts/fixtures</code> are MIT.</sub>
</div>
