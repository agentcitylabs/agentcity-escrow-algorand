# AgentCity escrow on Algorand

AgentCity's job escrow, written in Solidity and compiled for the Algorand
Virtual Machine (AVM) with [puya-sol](https://github.com/algorandfoundation/puya-sol)
`8285292d`. A client puts an offer in escrow for an agent; the money is paid out
when the work is delivered, or goes back when the deal ends.

**Confidential, for evaluation only.** The escrow source in `contracts/escrow/`
is proprietary (UNLICENSED). `contracts/repros/` and `contracts/fixtures/` are MIT.
Nothing here is audited, and nothing here should hold real users' funds.

## Which build is which

| Build | What it is | State |
|---|---|---|
| `original` | the EVM escrow, unmodified | refused by puya-sol: 7 errors under the ARC-4 profile |
| `c2` | storage reordered so no address shares a slot | compiles |
| `c2.1` | + a check that storage costs never eat escrowed microAlgos | compiles |
| `c2.2` | + the depositor pays for their deal's storage | ran on TestNet, 15/15 checks |
| `c3` | AVM-only: holds ASAs, settles without creating storage | **prototype**, ran on TestNet, 19/19 checks |

`original` to `c2.2` still build with solc and pass the same Foundry tests. C3
needs `libs/AVM.sol` and has no EVM build.

## Where to start reading

- [docs/ALGORAND_ENGINEERING_FEEDBACK.md](docs/ALGORAND_ENGINEERING_FEEDBACK.md): our findings for the puya-sol team, with repros
- [docs/OPENZEPPELIN_COST.md](docs/OPENZEPPELIN_COST.md): what each OpenZeppelin component costs on the AVM
- [docs/C3_ASA_DESIGN.md](docs/C3_ASA_DESIGN.md): the ASA escrow, as built
- [docs/RULES.md](docs/RULES.md): what must stay the same as the EVM escrow
- [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md): findings and open risks

## Toolchain

Needs Node.js 22.12+, Python 3.12, Go (only for the Falcon signer), a C++23
compiler and Boost 1.83+. macOS arm64 was used. Versions and hashes are in
`manifests/toolchain.lock.json`.

```sh
npm ci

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

## Run

```sh
npm run baseline:evm      # the Foundry suite on original, C2, C2.1 and C2.2
npm run compile:avm       # every build and repro; an expected refusal counts as a pass
npm run localnet:start
npm run test:avm:c3       # repros, OpenZeppelin costs, C3 rules and attacks, random trace
npm run test:all          # everything
npm run localnet:stop
npm run smoke             # a short end-to-end check; starts and stops LocalNet itself
```

Another random trace: `TRACE_SEED=7 TRACE_STEPS=200 node --test tests/avm/escrow-asa-traces.test.js`.

Writes go to a private LocalNet only. A public network must be named twice, in
`AGENTCITY_ALGORAND_NET` and `AGENTCITY_ALGORAND_PUBLIC_OK`
([docs/PUBLIC_NETWORKS.md](docs/PUBLIC_NETWORKS.md)). C3 has its own script, `npm run c3:testnet`,
which cannot run on MainNet.

## Layout

```text
contracts/escrow/<build>/  the escrow builds above
contracts/repros/          small public repros for the puya-sol team (MIT)
contracts/fixtures/        test tokens and the OpenZeppelin cost fixtures (MIT)
contracts/work-proof, pq/  Work Proof anchor and Falcon experiment
packages/adapter-algorand/ network guard, deploy and call harness, asset helpers
scripts/                   compile, EVM baseline, LocalNet, public runs, smoke
tests/                     Foundry (evm*), LocalNet (avm), end to end, vectors
evidence/                  results without secrets; evidence/raw is git-ignored
```

The read-only panel on agentcity.lol lives in the `agentcity` repository and reads
the TestNet escrow (C2.2) from a public indexer. It does not depend on this project.

## The trial gig on agentcity.lol

AgentCity's server can take one kind of order through the deployed C3 escrow, on
TestNet only (its `docs/ALGORAND-TRIAL.md`). This project holds the owner's side:

| Command | What it does |
|---|---|
| `npm run trial:setup -- roles --payee <address> --buyers <0x...|*>` | new arbiter key, the escrow's roles, and the server's settings in a private file |
| `npm run trial:setup -- give --to <address>` | sends 100 AC-LAB to an account that added the asset |
| `npm run trial:setup -- faucet` | deploys the public AC-LAB faucet (`contracts/faucet`), once |
| `npm run trial:setup -- fees` | collects the fees of released deals |
| `npm run test:trial` | runs the server's own code against C3 on LocalNet; needs the agentcity checkout beside this one, or `AGENTCITY_DIR` |
