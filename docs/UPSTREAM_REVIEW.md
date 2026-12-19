# Upstream review

## puya-sol

| Item | Value |
|---|---|
| Repository | https://github.com/algorandfoundation/puya-sol |
| Commit | `8285292d4197c786ec7d5c4c5635bb8f69b29cbc` (2026-12-10, "update SECURITY.md with early access direct maintainer disclosure") |
| Version | `puya-sol 0.1.0`, `solc 0.8.39+commit.ce47f2c8` |
| Solidity submodule | `ce47f2c8e97779e7df8b844648d3c14f6e4af292` |
| Puya submodule | `96aa606f2d2e1cb7cb4a63fbf8ca0ada38f9d70d` (`puya 5.10.1` + 30 commits) |
| Target | AVM 13, consensus v42 or later |
| Status (README) | pre-release, not audited |
| License | GPL-3.0-or-later; compiler output is the user's; `src/libs/AVM.sol` is MIT |
| Binary SHA-256 | `f35293079dbabfaf0310413a63956d6e574a9808f8a243d4e9f0f2de8fc9196b` (Release, AppleClang 17) |

What was read before relying on it: README, LICENSE, NOTICE, the build guide, the
CLI reference, known limitations, every page under "EVM divergences" that bears on
the escrow (address width, address identity, application addresses, costs the
escrow pays, buffers/precompiles/calls, other entries), the deploy guide, the
storage format and the AVM library reference.

The snapshot facts in the handoff hold for this commit: solc 0.8.39 front end,
AVM 13 / consensus v42+, TEAL plus assembled programs plus ARC-56 output, and
unsupported semantics rejected at compile time unless acknowledged by name. The
16 KiB program limit is documented. For this escrow the measured approval program
is 6,342 B, which needs 3 extra pages (8 KiB with both programs).

### Build observations

- The documented macOS route is Homebrew LLVM. With AppleClang 17 the compiler
  binary, its manifest target and the bundled `libs/AVM.sol` build. The
  `puya-sol-runner-tests` target fails: `std::jthread` is not in Apple's libc++
  (`tests/cpp/PuyaRunnerTests.cpp:101`). Upstream C++ tests were therefore not run.
- `-include vector` (documented) was passed.
- The Puya backend was installed with `uv sync --python 3.12`.

### Runtime used

go-algorand `v5.1.2-stable` (`395260b9`), DevMode private network, genesis id
`aclab-v1`. A program with `#pragma version 13` deploys; `#pragma version 14` is
refused (`program version mismatch: 14 != 13`). AlgoKit LocalNet was not used
because Docker is not installed. The same node software runs here without
containers.

### Smoke test (C0)

`examples/counter/Counter.sol` compiled with default options (427 B approval,
4 B clear). The lab's WorkProofAnchor, a contract of similar size, was then
deployed and called on the LocalNet.

## agentcity-escrow

| Item | Value |
|---|---|
| Repository | https://github.com/agentcitylabs/agentcity-escrow |
| Commit | `06d3300b8410ded50f3d0813eb950d47cae22665` (2026-12-16) |
| License | `UNLICENSED`, proprietary |
| Dependencies | OpenZeppelin v5.1.0, forge-std v1.17.0 |

The adaptations live only in this private project, under `contracts/escrow/`. The
original source is compiled from `contracts/escrow/original`, an exact copy at the
same commit, so the C1 evidence always comes from unmodified code.

## Other dependencies

| Item | Version | Provenance |
|---|---|---|
| Foundry | v1.10.1 | GitHub release archive; SHA-256 matched the published `.sha256` |
| go-algorand | v5.1.2-stable | GitHub release archive; SHA-256 recorded (the `.sig` was not checked) |
| algosdk (npm) | 3.9.0 | locked in `package-lock.json` |
| github.com/algorand/falcon | v0.2.0 | the version go-algorand v5.1.2 pins in its `go.mod` |
| cmake, uv | 4.5.1, 0.13.17 | pip, inside `.tools/` only |

No fetched install script (`foundryup`, `algokit` bootstrap) was executed.
