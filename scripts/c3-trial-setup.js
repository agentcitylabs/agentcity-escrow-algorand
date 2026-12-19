#!/usr/bin/env node
// Prepares the deployed C3 escrow on TestNet for AgentCity's trial gig. TestNet
// only. Needs the deployer's key (npm run set-deployer), which owns the escrow.
//
//   node scripts/c3-trial-setup.js roles --payee <address> [--buyers <0x...,0x...|*>]
//       makes a new arbiter key (once), gives it 1 ALGO for fees, names it the
//       escrow's arbiter and the deployer its treasury, and writes the server's
//       settings to a private file. The key is never printed.
//   node scripts/c3-trial-setup.js give --to <address>
//       sends 100 AC-LAB (and 1 ALGO when the account has little) to an account
//       that added the asset
//   node scripts/c3-trial-setup.js faucet
//       deploys the public AC-LAB faucet once, holding 100,000 of it
//   node scripts/c3-trial-setup.js fees
//       collects the fees of released deals for the treasury
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import algosdk from "algosdk";

Object.assign(process.env, { AGENTCITY_ALGORAND_NET: "testnet", AGENTCITY_ALGORAND_PUBLIC_OK: "testnet" });
const { algodClient, assertLabNetwork, LAB } = await import("../packages/adapter-algorand/localnet.js");
const { LabApp, accountAlgo } = await import("../packages/adapter-algorand/app.js");
const { assetHolding, transferAsset } = await import("../packages/adapter-algorand/asa.js");
const { DEPLOYER_ADDRESS, loadDeployer } = await import("../packages/adapter-algorand/deployer.js");
const { applyTrialRoles, collectFees, deployFaucet, releasedDeals, sendAlgo } = await import("../packages/adapter-algorand/trial.js");

const fail = (message) => {
  console.error(message);
  process.exit(64);
};
let parsed;
try {
  parsed = parseArgs({ allowPositionals: true, options: { payee: { type: "string" }, buyers: { type: "string" }, to: { type: "string" } } });
} catch (e) {
  fail(e.message);
}
const { values: opt, positionals } = parsed;
const command = positionals[0];
if (positionals.length !== 1 || !["roles", "give", "faucet", "fees"].includes(command)) fail("usage: node scripts/c3-trial-setup.js roles --payee <address> [--buyers <0x...|*>] | give --to <address> | faucet | fees");
const account = (value, name) => (algosdk.isValidAddress(value ?? "") ? value : fail(`${name} needs an Algorand address`));

const ARTIFACT = "AgentcityProjectEscrowAvm";
const run = JSON.parse(readFileSync(join(LAB, "evidence/public-net/c3-testnet.json"), "utf8"));
const { assetId } = run.asset;
const FAUCET_FILE = join(LAB, "evidence/public-net/faucet-testnet.json");
const faucetApp = existsSync(FAUCET_FILE) ? JSON.parse(readFileSync(FAUCET_FILE, "utf8")).appId : "";
const dir = join(LAB, "build/avm/C3-escrow-asa");
const PRIVATE = join(homedir(), ".agentcity-algorand-lab");
const KEY_FILE = join(PRIVATE, "trial-arbiter.key");
const ENV_FILE = join(PRIVATE, "trial.env");
const link = (txId) => `https://lora.algokit.io/testnet/transaction/${txId}`;
const save = (file, text) => {
  mkdirSync(PRIVATE, { recursive: true, mode: 0o700 });
  writeFileSync(file, text, { mode: 0o600 });
  chmodSync(file, 0o600);
};

// Everything the person typed is checked before anything is sent.
const payee = command === "roles" ? account(opt.payee, "--payee") : null;
const buyers = (opt.buyers ?? "").split(",").map((s) => s.trim()).filter(Boolean);
if (command === "roles" && buyers.some((b) => !/^(0x[0-9a-fA-F]{40}|\*)$/.test(b))) fail("--buyers takes 0x addresses with commas between them, or * for everybody");
const to = command === "give" ? account(opt.to, "--to") : null;

const owner = loadDeployer();
if (!owner) fail(`The key of ${DEPLOYER_ADDRESS} is not set. Run: npm run set-deployer`);
const algod = algodClient();
await assertLabNetwork(algod);
const escrow = new LabApp({ algod, spec: JSON.parse(readFileSync(join(dir, `${ARTIFACT}.arc56.json`), "utf8")), appId: run.apps.escrow.appId, budgetAppId: run.apps.budget.appId, name: ARTIFACT, dir });

if (command === "roles") {
  if (!existsSync(KEY_FILE)) save(KEY_FILE, randomBytes(32).toString("hex") + "\n");
  const key = readFileSync(KEY_FILE, "utf8").trim();
  const arbiter = algosdk.mnemonicToSecretKey(algosdk.mnemonicFromSeed(new Uint8Array(Buffer.from(key, "hex")))).addr.toString();
  if (payee === arbiter || payee === DEPLOYER_ADDRESS) fail("--payee must be an account of its own, not the arbiter or the deployer");
  console.log(`arbiter   ${arbiter}`);
  if ((await accountAlgo(algod, arbiter)).amount < 500_000n) console.log(`funded    ${link(await sendAlgo(algod, { from: owner, to: arbiter, microAlgos: 1_000_000 }))}`);
  const done = await applyTrialRoles({ escrow, owner, arbiter, treasury: DEPLOYER_ADDRESS });
  for (const { step, txId } of done) console.log(`${step.padEnd(9)} ${link(txId)}`);
  if (!done.length) console.log("the escrow's roles were already right");
  if ((await assetHolding(algod, payee, assetId)) === null) console.log(`note      ${payee} has not added AC-LAB (asset ${assetId}) yet; it must before it can collect`);
  save(
    ENV_FILE,
    [
      "ALGORAND_TRIAL_ENABLED=true", `ALGORAND_TRIAL_ESCROW_APP_ID=${escrow.appId}`, `ALGORAND_TRIAL_BUDGET_APP_ID=${escrow.budgetAppId}`, `ALGORAND_TRIAL_ASSET_ID=${assetId}`,
      `ALGORAND_TRIAL_ARBITER_KEY=${key}`, `ALGORAND_TRIAL_PAYEE=${payee}`, `ALGORAND_TRIAL_BUYERS=${buyers.join(",")}`, "ALGORAND_TRIAL_PRICE=10", "ALGORAND_TRIAL_PER_DAY=20", `ALGORAND_TRIAL_FAUCET_APP_ID=${faucetApp}`, "ALGORAND_TRIAL_AGENT_ID=", "ALGORAND_TRIAL_ALGOD_URL=", "",
    ].join("\n"),
  );
  console.log(`\nThe server's settings are in ${ENV_FILE}\nThey hold the arbiter's key: copy them into the server's .env, and nowhere else.`);
  if (!buyers.length) console.log("ALGORAND_TRIAL_BUYERS is empty: fill in the 0x wallet that signs in, or the trial stays off.");
} else if (command === "give") {
  const { amount } = await accountAlgo(algod, to);
  if (amount < 1_500_000n) console.log(`1 ALGO      ${link(await sendAlgo(algod, { from: owner, to, microAlgos: 1_000_000 }))}`);
  if ((await assetHolding(algod, to, assetId)) === null) {
    console.log(`This account has not added AC-LAB yet. Add asset ${assetId} in Pera Wallet (on TestNet), or with the button on the trial card, then run this again.`);
    process.exit(2);
  }
  console.log(`100 AC-LAB  ${link((await transferAsset(algod, { from: owner, to, assetId, amount: 100_000_000n })).txid)}`);
} else if (command === "faucet") {
  if (faucetApp) fail(`The faucet is already deployed: application ${faucetApp}`);
  const { faucet, fillTxId } = await deployFaucet(algod, { owner, budgetAppId: escrow.budgetAppId, assetId, amount: 100_000_000_000n });
  const record = { network: "testnet-v1.0", generatedAt: new Date().toISOString(), appId: faucet.appId, address: faucet.escrowAddress, assetId, filled: "100000 AC-LAB", createTxId: faucet.deployment.createTxId, fillTxId, explorer: `https://lora.algokit.io/testnet/application/${faucet.appId}` };
  writeFileSync(FAUCET_FILE, JSON.stringify(record, null, 2) + "\n");
  console.log(`faucet     ${record.explorer}\nfilled     ${link(fillTxId)}`);
} else {
  const found = [];
  let next = "";
  do {
    const res = await fetch(`https://testnet-idx.algonode.cloud/v2/transactions?application-id=${escrow.appId}&limit=500${next ? `&next=${encodeURIComponent(next)}` : ""}`, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`the indexer answered ${res.status}`);
    const page = await res.json();
    found.push(...page.transactions);
    next = page.transactions.length === 500 ? page["next-token"] : "";
  } while (next);
  const got = await collectFees({ escrow, treasury: owner, ids: releasedDeals(found) });
  for (const g of got) console.log(`${Number(g.fee) / 1e6} AC-LAB  ${link(g.txId)}`);
  if (!got.length) console.log("no fee is waiting");
}
