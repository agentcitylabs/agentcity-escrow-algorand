// Records the environment and toolchain the lab ran with. Exits non-zero when a
// required piece is missing. Writes evidence/environment.json and
// manifests/toolchain.lock.json. Reads no secrets (algod.token is never printed).
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { arch, platform, release } from "node:os";
import { join } from "node:path";
import { LAB, algodClient } from "../packages/adapter-algorand/localnet.js";

const sh = (cmd, args, opts = {}) => {
  try {
    return execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...opts }).trim();
  } catch (e) {
    return null;
  }
};
const sha = (p) => (existsSync(p) ? createHash("sha256").update(readFileSync(p)).digest("hex") : null);
const git = (dir, ...args) => sh("git", ["-C", join(LAB, dir), ...args]);

const tools = {
  node: process.version,
  npm: sh("npm", ["--version"]),
  python: sh("python3", ["--version"]),
  puyaSol: sh(join(LAB, "upstream/puya-sol/build/puya-sol"), ["--version"]),
  puya: sh(join(LAB, "scripts/puya-backend.sh"), ["--version"]),
  forge: sh(join(LAB, ".tools/foundry/forge"), ["--version"])?.split("\n")[0] ?? null,
  algod: sh(join(LAB, ".tools/algorand/bin/algod"), ["-v"])?.split("\n")[1] ?? null,
  cmake: sh(join(LAB, ".tools/bin/cmake"), ["--version"])?.split("\n")[0] ?? null,
  uv: sh(join(LAB, ".tools/bin/uv"), ["--version"]),
  go: sh("go", ["version"]),
  cxx: sh("c++", ["--version"])?.split("\n")[0] ?? null,
  algosdk: JSON.parse(readFileSync(join(LAB, "node_modules/algosdk/package.json"), "utf8")).version,
};

const upstream = {
  "puya-sol": { url: "https://github.com/algorandfoundation/puya-sol", commit: git("upstream/puya-sol", "rev-parse", "HEAD"), dirty: Boolean(git("upstream/puya-sol", "status", "--short")) },
  "puya-sol/puya": { commit: git("upstream/puya-sol/puya", "rev-parse", "HEAD") },
  "puya-sol/solidity": { commit: git("upstream/puya-sol/solidity", "rev-parse", "HEAD") },
  "agentcity-escrow (EVM source)": { url: "https://github.com/agentcitylabs/agentcity-escrow", commit: "06d3300b8410ded50f3d0813eb950d47cae22665" },
  "openzeppelin-contracts": { version: JSON.parse(readFileSync(join(LAB, "node_modules/@openzeppelin/contracts/package.json"), "utf8")).version },
};

let network = null;
try {
  const algod = algodClient();
  const v = await algod.versionsCheck().do();
  const st = await algod.status().do();
  network = {
    genesisId: v.genesisId,
    genesisHash: Buffer.from(v.genesisHashB64).toString("base64"),
    build: `${v.build.major}.${v.build.minor}.${v.build.buildNumber} ${v.build.channel} ${v.build.commitHash}`,
    lastRound: String(st.lastRound),
    consensus: st.lastVersion,
    maxApprovalProgramVersion: 13, // probed: a v13 program deploys, v14 is refused ("program version mismatch: 14 != 13")
    devMode: true,
  };
} catch (e) {
  network = { error: `LocalNet not reachable: ${e.message}` };
}

const escrowSources = Object.fromEntries(
  readdirSync(join(LAB, "contracts/escrow")).sort().flatMap((build) =>
    readdirSync(join(LAB, "contracts/escrow", build)).filter((f) => f.endsWith(".sol")).map((f) => [`${build}/${f}`, sha(join(LAB, "contracts/escrow", build, f))]),
  ),
);

const env = {
  generatedAt: new Date().toISOString(),
  os: `${platform()} ${release()} ${arch()}`,
  tools,
  upstream,
  escrowSources,
  network,
  buildManifest: existsSync(join(LAB, "upstream/puya-sol/build/puya-sol-build-manifest.txt"))
    ? readFileSync(join(LAB, "upstream/puya-sol/build/puya-sol-build-manifest.txt"), "utf8").split("\n").filter((l) => /=/.test(l) && !l.includes("/Users/"))
    : null,
  lockfiles: { "package-lock.json": sha(join(LAB, "package-lock.json")), "puya/uv.lock": sha(join(LAB, "upstream/puya-sol/puya/uv.lock")) },
};
writeFileSync(join(LAB, "evidence/environment.json"), JSON.stringify(env, null, 2) + "\n");

const lock = {
  note: "Exact versions this lab was run with. Upstream checkouts are referenced by commit, never vendored.",
  upstream,
  binaries: {
    foundry: { version: "v1.10.1", asset: "foundry_v1.10.1_darwin_arm64.tar.gz", sha256: "c9b7a341c64bc707d61b020f22370060640a904c6e84324881b3f9fb434b9f88" },
    goAlgorand: { version: "v5.1.2-stable", asset: "node_stable_darwin-arm64_5.1.2.tar.gz", sha256: "f1a97e360323b0d68415370546a397a7772cafb243398469673722b8040e8420" },
    puyaSol: { sha256: sha(join(LAB, "upstream/puya-sol/build/puya-sol")) },
  },
  packages: { algosdk: tools.algosdk, "github.com/algorand/falcon": "v0.2.0 (the version go-algorand v5.1.2 pins)", cmake: tools.cmake, uv: tools.uv },
};
writeFileSync(join(LAB, "manifests/toolchain.lock.json"), JSON.stringify(lock, null, 2) + "\n");

const missing = Object.entries({ puyaSol: tools.puyaSol, puya: tools.puya, forge: tools.forge, algod: tools.algod }).filter(([, v]) => !v).map(([k]) => k);
console.log(JSON.stringify({ tools, network }, null, 2));
if (missing.length || network.error) {
  console.error(`missing: ${[...missing, network.error ? "localnet" : ""].filter(Boolean).join(", ")}`);
  process.exit(1);
}
