#!/usr/bin/env node
// Deploys the C3 escrow on Algorand MainNet for AgentCity's gigs paid in ALGO
// (agentcity: docs/ALGORAND-MAINNET.md). Real funds: it needs
// AGENTCITY_MAINNET_CONFIRM=I-accept-real-funds, which `npm run mainnet:setup` sets.
//
//   node scripts/c3-mainnet-setup.js deploy
//       once: makes the server's arbiter key, deploys the budget app and the
//       C3 escrow (owner and treasury: the deployer, fee 2.5%), allows native
//       ALGO up to MAX_ALGO a deal, and gives the arbiter ALGO for fees.
//       A second run finds what the first made and only finishes what is missing.
//   node scripts/c3-mainnet-setup.js fees
//       collects the fees of released deals for the treasury.
//
// Writes evidence/public-net/c3-mainnet.json (public: ids, addresses and
// transactions) and ~/.agentcity-algorand-lab/mainnet.env (secret, mode 600:
// the server's settings, the arbiter's key among them). Only addresses are printed.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import algosdk from "algosdk";

const command = process.argv[2];
if (!["deploy", "fees"].includes(command)) {
  console.error("usage: node scripts/c3-mainnet-setup.js deploy|fees");
  process.exit(64);
}
if (process.env.AGENTCITY_MAINNET_CONFIRM !== "I-accept-real-funds") {
  console.error("MainNet moves real ALGO. Run it with npm run mainnet:setup (or mainnet:fees).");
  process.exit(64);
}
// The guard in localnet.js reads these at import time.
Object.assign(process.env, { AGENTCITY_ALGORAND_NET: "mainnet", AGENTCITY_ALGORAND_PUBLIC_OK: "mainnet-real-funds" });
const { algodClient, assertLabNetwork, LAB } = await import("../packages/adapter-algorand/localnet.js");
const { LabApp, deployBudgetApp } = await import("../packages/adapter-algorand/app.js");
const { DEPLOYER_ADDRESS, loadDeployer } = await import("../packages/adapter-algorand/deployer.js");
const { collectFees, releasedDeals, sendAlgo } = await import("../packages/adapter-algorand/trial.js");

const ALGO = 1_000_000;
const NATIVE = algosdk.encodeAddress(new Uint8Array(32));
const FEE_BPS = 250n;
const MAX_ALGO = 100n; // the most one deal may hold
const ESCROW_FUND = 500_000; // its own minimum balance and a little to spare
const ARBITER_FUND = 1 * ALGO; // about 200 orders of fees
const DIR = join(homedir(), ".agentcity-algorand-lab");
const ARBITER_FILE = join(DIR, "mainnet-arbiter.json");
const ENV_FILE = join(DIR, "mainnet.env");
const EVIDENCE = join(LAB, "evidence/public-net/c3-mainnet.json");
const link = (kind, id) => `https://lora.algokit.io/mainnet/${kind}/${id}`;

const algod = algodClient();
await assertLabNetwork(algod);
const owner = loadDeployer();
if (!owner) {
  console.error(`The key of ${DEPLOYER_ADDRESS} is not set. Run: npm run set-deployer`);
  process.exit(2);
}
const record = existsSync(EVIDENCE) ? JSON.parse(readFileSync(EVIDENCE, "utf8")) : { network: "mainnet-v1.0", steps: [] };
const save = () => writeFileSync(EVIDENCE, JSON.stringify({ ...record, updatedAt: new Date().toISOString() }, null, 2) + "\n");
const note = (step, data) => {
  record.steps.push({ step, ...data, ...(data.txId ? { explorer: link("transaction", data.txId) } : {}) });
  save();
  console.log(`  ${step.padEnd(22)} ${data.txId || data.appId || ""}`);
};

/** The server's arbiter key: made once, kept outside the repository. */
function arbiterKey() {
  mkdirSync(DIR, { recursive: true, mode: 0o700 });
  if (!existsSync(ARBITER_FILE)) {
    writeFileSync(ARBITER_FILE, JSON.stringify({ seed: randomBytes(32).toString("hex") }) + "\n", { mode: 0o600 });
    chmodSync(ARBITER_FILE, 0o600);
  }
  const { seed } = JSON.parse(readFileSync(ARBITER_FILE, "utf8"));
  return { seed, account: algosdk.mnemonicToSecretKey(algosdk.mnemonicFromSeed(new Uint8Array(Buffer.from(seed, "hex")))) };
}

const spendable = async (address) => {
  const i = await algod.accountInformation(address).do();
  return Number(i.amount) - Number(i.minBalance);
};

if (command === "deploy") {
  const { seed, account: arbiter } = arbiterKey();
  const A = arbiter.addr.toString();
  console.log(`deployer ${DEPLOYER_ADDRESS}  spendable ${(await spendable(DEPLOYER_ADDRESS)) / ALGO} ALGO`);
  console.log(`arbiter  ${A}`);
  if (!record.budgetAppId) {
    record.budgetAppId = await deployBudgetApp(algod, owner);
    note("deploy-budget-app", { appId: record.budgetAppId });
  }
  let escrow;
  const dir = join(LAB, "build/avm/C3-escrow-asa");
  if (!record.escrowAppId) {
    escrow = await LabApp.deploy({
      algod, dir, name: "AgentcityProjectEscrowAvm", creator: owner, budgetAppId: record.budgetAppId, fundMicroAlgos: ESCROW_FUND,
      autoStorage: ["deposit", "setToken"], postInitArgs: [DEPLOYER_ADDRESS, A, DEPLOYER_ADDRESS, FEE_BPS],
    });
    Object.assign(record, { escrowAppId: escrow.appId, escrowAddress: escrow.escrowAddress, approvalBytes: escrow.deployment.approvalBytes });
    note("deploy-escrow-c3", { appId: escrow.appId, txId: escrow.deployment.createTxId });
  } else {
    escrow = new LabApp({ algod, spec: JSON.parse(readFileSync(join(dir, "AgentcityProjectEscrowAvm.arc56.json"), "utf8")), appId: record.escrowAppId, budgetAppId: record.budgetAppId, name: "AgentcityProjectEscrowAvm", dir });
    escrow.autoStorage = new Set(["deposit", "setToken"]);
  }
  if ((await escrow.read(owner, "arbiter")) !== A) note("set-arbiter", { txId: (await escrow.call(owner, "setArbiter", [A])).txId });
  const [allowed, , max] = await escrow.read(owner, "tokenRules", [NATIVE]);
  if (!allowed || BigInt(max) !== MAX_ALGO * BigInt(ALGO)) {
    const listed = await escrow.call(owner, "setToken", [NATIVE, true, MAX_ALGO * BigInt(ALGO)], { quote: { headroom: 300_000 } });
    note("allow-native-algo", { txId: listed.txId, paidMicroAlgos: listed.storagePaid });
  }
  if ((await spendable(A).catch(() => 0)) < ARBITER_FUND / 2) note("fund-arbiter", { txId: await sendAlgo(algod, { from: owner, to: A, microAlgos: ARBITER_FUND }) });
  Object.assign(record, {
    owner: DEPLOYER_ADDRESS,
    treasury: DEPLOYER_ADDRESS,
    arbiter: A,
    feeBps: Number(FEE_BPS),
    maxMicroAlgosPerDeal: (MAX_ALGO * BigInt(ALGO)).toString(),
    apps: { budget: { appId: record.budgetAppId, explorer: link("application", record.budgetAppId) }, escrow: { appId: record.escrowAppId, address: record.escrowAddress, explorer: link("application", record.escrowAppId) } },
  });
  save();
  writeFileSync(
    ENV_FILE,
    [
      "# AgentCity gigs paid in ALGO on Algorand MainNet (docs/ALGORAND-MAINNET.md). SECRET: holds the arbiter's key.",
      `ALGORAND_MAINNET_ESCROW_APP_ID=${record.escrowAppId}`,
      `ALGORAND_MAINNET_BUDGET_APP_ID=${record.budgetAppId}`,
      `ALGORAND_MAINNET_ARBITER_KEY=${seed}`,
      "",
    ].join("\n"),
    { mode: 0o600 },
  );
  chmodSync(ENV_FILE, 0o600);
  console.log(`\nescrow ${link("application", record.escrowAppId)}`);
  console.log(`server settings written to ${ENV_FILE}`);
}

if (command === "fees") {
  if (!record.escrowAppId) throw new Error("Deploy first: npm run mainnet:setup");
  const dir = join(LAB, "build/avm/C3-escrow-asa");
  const escrow = new LabApp({ algod, spec: JSON.parse(readFileSync(join(dir, "AgentcityProjectEscrowAvm.arc56.json"), "utf8")), appId: record.escrowAppId, budgetAppId: record.budgetAppId, name: "AgentcityProjectEscrowAvm", dir });
  const found = [];
  let next = null;
  do {
    const res = await fetch(`https://mainnet-idx.algonode.cloud/v2/transactions?application-id=${record.escrowAppId}&limit=500${next ? `&next=${encodeURIComponent(next)}` : ""}`, { signal: AbortSignal.timeout(15_000) });
    const page = await res.json();
    found.push(...(page.transactions ?? []));
    next = page["next-token"] || null;
  } while (next);
  const got = await collectFees({ escrow, treasury: owner, ids: releasedDeals(found) });
  for (const g of got) console.log(`${Number(g.fee) / ALGO} ALGO  ${link("transaction", g.txId)}`);
  if (!got.length) console.log("no fee is waiting");
}
