// Runs the compiler compatibility ladder with puya-sol and records every attempt.
//
// Each attempt writes to its own directory under build/avm/<id>/ so a failure is
// never overwritten by a later success. The verbatim invocation, stdout, stderr,
// exit code, duration and SHA-256 of every artifact go to
// evidence/raw/compile/<id>.json (raw, local) and a sanitized summary to
// evidence/compile-matrix.json (paths made relative to the lab root).
//
// Usage: node scripts/compile-avm.js [attemptId ...]   (default: all attempts)
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const LAB = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PUYA_SOL = join(LAB, "upstream/puya-sol/build/puya-sol");
// The pinned backend in upstream/puya-sol/puya/.venv, through a wrapper that
// does not depend on the venv's .pth files (see scripts/puya-backend.sh).
const PUYA = join(LAB, "scripts/puya-backend.sh");
// One directory per escrow build; docs/COMPATIBILITY_MATRIX.md says what each changes.
const escrowDir = (build) => join(LAB, "contracts/escrow", build);
const ESCROW_ORIGINAL = escrowDir("original");
const ESCROW_C2 = escrowDir("c2");
const ESCROW_C21 = escrowDir("c2.1");
const ESCROW = escrowDir("c2.2");
// OpenZeppelin 5.1.0, pinned by package-lock.json.
const OZ = `@openzeppelin/contracts/=${join(LAB, "node_modules/@openzeppelin/contracts")}/`;

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
const rel = (p) => relative(LAB, p) || ".";

/**
 * The ladder. C0 proves the toolchain; C1 is the unmodified escrow under the
 * compiler's strict default profile; C1-evm-abi is the same unmodified source
 * under the documented `--contract-abi evm` profile (a compiler option, not a
 * source change, recorded as its own attempt). WP is the lab's own anchor.
 */
const ATTEMPTS = {
  "C0-counter": {
    track: "C0",
    description: "Upstream smallest example (examples/counter/Counter.sol), default options",
    args: ["--source", join(LAB, "upstream/puya-sol/examples/counter/Counter.sol")],
  },
  "C1-escrow-arc4-strict": {
    expect: "REJECTED",
    track: "C1",
    description: "Original AgentcityProjectEscrow.sol, exact dependency tree, default ARC-4 profile, legacy codegen (as Foundry builds it)",
    args: [
      "--source", join(ESCROW_ORIGINAL, "AgentcityProjectEscrow.sol"),
      "--import-path", ESCROW_ORIGINAL,
      "--remapping", OZ,
      "--codegen", "legacy",
    ],
  },
  "C1-escrow-evm-abi": {
    expect: "REJECTED",
    track: "C1",
    description: "Original AgentcityProjectEscrow.sol, exact dependency tree, --contract-abi evm profile, legacy codegen, no divergence flags",
    args: [
      "--source", join(ESCROW_ORIGINAL, "AgentcityProjectEscrow.sol"),
      "--import-path", ESCROW_ORIGINAL,
      "--remapping", OZ,
      "--codegen", "legacy",
      "--contract-abi", "evm",
    ],
  },
  "C2-escrow-arc4-adapted": {
    track: "C2",
    description:
      "Escrow with the C2 storage-layout adaptation (contracts/escrow/c2), ARC-4 profile, legacy codegen, four divergences acknowledged by name",
    args: [
      "--source", join(ESCROW_C2, "AgentcityProjectEscrow.sol"),
      "--import-path", ESCROW_C2,
      "--remapping", OZ,
      "--codegen", "legacy",
      "--allow-divergence", "low-level-call-outcome",
      "--allow-divergence", "address-balance-units",
      "--allow-divergence", "msg-value-units",
      "--allow-divergence", "staticcall",
    ],
  },
  "C2.1-escrow-arc4-reserve-guard": {
    track: "C2.1",
    description:
      "C2 plus a native reserve guard after storage writes (contracts/escrow/c2.1), ARC-4 profile, legacy codegen, same four acknowledgements",
    args: [
      "--source", join(ESCROW_C21, "AgentcityProjectEscrow.sol"),
      "--import-path", ESCROW_C21,
      "--remapping", OZ,
      "--codegen", "legacy",
      "--allow-divergence", "low-level-call-outcome",
      "--allow-divergence", "address-balance-units",
      "--allow-divergence", "msg-value-units",
      "--allow-divergence", "staticcall",
    ],
  },
  "C2.2-escrow-arc4-depositor-storage": {
    track: "C2.2",
    description:
      "C2.1 plus depositor-funded storage: deposit measures the minimum balance its writes add and requires it in msg.value (contracts/escrow/c2.2), ARC-4 profile, legacy codegen, same four acknowledgements",
    args: [
      "--source", join(ESCROW, "AgentcityProjectEscrow.sol"),
      "--import-path", ESCROW,
      "--remapping", OZ,
      "--codegen", "legacy",
      "--allow-divergence", "low-level-call-outcome",
      "--allow-divergence", "address-balance-units",
      "--allow-divergence", "msg-value-units",
      "--allow-divergence", "staticcall",
    ],
  },
  "C3-escrow-asa": {
    track: "C3",
    description:
      "AVM-only escrow: ASA and native tracks, amounts owed kept in the deal, depositor-funded storage returned on close (contracts/escrow/c3), ARC-4 profile, legacy codegen, the C2 acknowledgements",
    args: [
      "--source", join(escrowDir("c3"), "AgentcityProjectEscrowAvm.sol"),
      "--import-path", escrowDir("c3"),
      "--remapping", OZ,
      "--codegen", "legacy",
      "--allow-divergence", "low-level-call-outcome",
      "--allow-divergence", "address-balance-units",
      "--allow-divergence", "msg-value-units",
    ],
  },
  "FC-lab-faucet": {
    track: "FAUCET",
    description: "TestNet faucet for the lab asset (contracts/faucet), default ARC-4 profile, no divergence flags",
    args: ["--source", join(LAB, "contracts/faucet/LabAssetFaucet.sol"), "--import-path", join(LAB, "contracts")],
  },
  "FX-lab-tokens-arc4": {
    track: "FIXTURE",
    description: "Lab ERC-20 fixtures (OpenZeppelin v5.1.0 ERC20), default ARC-4 profile",
    args: [
      "--source", join(LAB, "contracts/fixtures/LabTokens.sol"),
      "--import-path", LAB,
      "--remapping", OZ,
    ],
  },
  "FX-lab-tokens-arc4-evm-routes": {
    track: "FIXTURE",
    description:
      "Lab ERC-20 fixtures, ARC-4 profile plus --evm-calldata-routes, so OpenZeppelin SafeERC20's raw EVM-calldata calls reach them",
    args: [
      "--source", join(LAB, "contracts/fixtures/LabTokens.sol"),
      "--import-path", LAB,
      "--remapping", OZ,
      "--evm-calldata-routes",
    ],
  },
  "FX-reentrant-token-arc4-evm-routes": {
    track: "FIXTURE",
    description:
      "Hostile ERC-20 for ESC-14 that calls escrow.withdraw from inside a payout, ARC-4 profile plus --evm-calldata-routes",
    args: [
      "--source", join(LAB, "contracts/fixtures/LabReentrantToken.sol"),
      "--import-path", LAB,
      "--remapping", OZ,
      "--evm-calldata-routes",
    ],
  },
  "PQ-falcon-auth-arc4": {
    track: "PQ",
    description: "Lab FalconAuthLab.sol (AVM-only, libs/AVM.sol Crypto.falconVerify), ARC-4 profile, block.chainid as genesis hash",
    args: [
      "--source", join(LAB, "contracts/pq/FalconAuthLab.sol"),
      "--allow-divergence", "block-chainid",
    ],
  },
  "WP-anchor-arc4": {
    track: "WP",
    description: "Lab WorkProofAnchor.sol, default ARC-4 profile",
    args: ["--source", join(LAB, "contracts/work-proof/WorkProofAnchor.sol")],
  },
  "R-PackedAddress": {
    track: "REPRO",
    expect: "REJECTED",
    description: "Public repro: address packed beside smaller fields",
    args: ["--source", join(LAB, "contracts/repros/PackedAddress.sol"), "--remapping", OZ],
  },
  "R-PackedAddressFixed": {
    track: "REPRO",
    expect: "COMPILED",
    description: "Public repro: the same data, address in its own slot",
    args: ["--source", join(LAB, "contracts/repros/PackedAddressFixed.sol"), "--remapping", OZ],
  },
  "R-OzPacked": {
    track: "REPRO",
    expect: "REJECTED",
    description: "Public repro: OpenZeppelin Ownable2Step then Pausable",
    args: ["--source", join(LAB, "contracts/repros/OzPacked.sol"), "--remapping", OZ],
  },
  "R-OzReordered": {
    track: "REPRO",
    expect: "REJECTED",
    description: "Public repro: OpenZeppelin Pausable then Ownable2Step",
    args: ["--source", join(LAB, "contracts/repros/OzReordered.sol"), "--remapping", OZ],
  },
  "R-OzSeparated": {
    track: "REPRO",
    expect: "COMPILED",
    description: "Public repro: OpenZeppelin Pausable, ReentrancyGuard, Ownable2Step",
    args: ["--source", join(LAB, "contracts/repros/OzSeparated.sol"), "--remapping", OZ],
  },
  "R-ErrorPc": {
    track: "REPRO",
    expect: "COMPILED",
    description: "Public repro: one custom error from several branches, for sourceInfo coverage",
    args: ["--source", join(LAB, "contracts/repros/ErrorPc.sol"), "--remapping", OZ],
  },
  "FX-oz-cost": {
    track: "COST",
    description: "One small contract plus one OpenZeppelin 5.1.0 component at a time, default ARC-4 profile",
    args: [
      "--source", join(LAB, "contracts/fixtures/OzCost.sol"),
      "--remapping", OZ,
      "--codegen", "legacy",
      "--allow-divergence", "low-level-call-outcome",
    ],
  },
};

function listFiles(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? listFiles(p) : [p];
  });
}

function run(id, attempt) {
  const outDir = join(LAB, "build/avm", id);
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  const argv = [...attempt.args, "--output-dir", outDir, "--puya-path", PUYA];
  const started = Date.now();
  const res = spawnSync(PUYA_SOL, argv, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const durationMs = Date.now() - started;
  const artifacts = listFiles(outDir).map((p) => {
    const buf = readFileSync(p);
    return { path: rel(p), bytes: buf.length, sha256: sha256(buf) };
  });
  const record = {
    id,
    track: attempt.track,
    description: attempt.description,
    command: [rel(PUYA_SOL), ...argv.map((a) => (a.startsWith(LAB) ? rel(a) : a.replace(LAB + "/", "")))],
    exitCode: res.status,
    signal: res.signal,
    spawnError: res.error ? String(res.error) : null,
    durationMs,
    stdout: res.stdout,
    stderr: res.stderr,
    artifacts,
    timestamp: new Date(started).toISOString(),
  };
  const rawDir = join(LAB, "evidence/raw/compile");
  mkdirSync(rawDir, { recursive: true });
  writeFileSync(join(rawDir, `${id}.json`), JSON.stringify(record, null, 2) + "\n");
  return record;
}

const ids = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(ATTEMPTS);
if (!existsSync(PUYA_SOL)) {
  console.error(`puya-sol is not built: ${rel(PUYA_SOL)} is missing`);
  process.exit(2);
}
const matrixPath = join(LAB, "evidence/compile-matrix.json");
const matrix = existsSync(matrixPath) ? JSON.parse(readFileSync(matrixPath, "utf8")) : { attempts: {} };
let failed = 0;
for (const id of ids) {
  const attempt = ATTEMPTS[id];
  if (!attempt) {
    console.error(`unknown attempt ${id}`);
    process.exit(2);
  }
  const r = run(id, attempt);
  const ok = r.exitCode === 0;
  const expected = attempt.expect ?? "COMPILED";
  const asExpected = (ok ? "COMPILED" : "REJECTED") === expected;
  failed += !asExpected;
  const programs = r.artifacts.filter((a) => a.path.endsWith(".bin"));
  matrix.attempts[id] = {
    track: r.track,
    description: r.description,
    command: r.command.join(" "),
    status: ok ? "COMPILED" : "REJECTED",
    expected,
    exitCode: r.exitCode,
    durationMs: r.durationMs,
    programs,
    arc56: r.artifacts.filter((a) => a.path.endsWith(".arc56.json")).map((a) => a.path),
    rawEvidence: `evidence/raw/compile/${id}.json`,
    timestamp: r.timestamp,
  };
  console.log(`${id}: exit=${r.exitCode} ${ok ? "COMPILED" : "REJECTED"}${asExpected ? "" : ` (expected ${expected})`} in ${r.durationMs} ms`);
  for (const p of programs) console.log(`  ${p.path} ${p.bytes} B ${p.sha256}`);
  if (!ok) console.log((r.stderr || r.stdout).split("\n").slice(0, 40).join("\n"));
}
writeFileSync(matrixPath, JSON.stringify(matrix, null, 2) + "\n");
process.exit(failed ? 1 : 0);
