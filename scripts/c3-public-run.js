#!/usr/bin/env node
// The C3 escrow (ASA track) end to end on LocalNet or TestNet. Never MainNet:
// C3 is an unaudited prototype, so this script has no MainNet mode at all.
//
//   node scripts/c3-public-run.js --net localnet    rehearsal
//   node scripts/c3-public-run.js --net testnet     needs a funded TestNet deployer
//   add --sweep to only return the role accounts' ALGO to the deployer
//
// What it shows, with a synthetic asset (AC-LAB) standing in for a stablecoin:
//   1. deploy C3, create the asset, list it, and empty the escrow's reserve
//   2. a job that succeeds: deposit, accept, release, payee and treasury collect
//   3. a job that fails: deposit, refund, the client collects everything back
//   4. both deals closed, each returning the storage payment to the client
//   5. attempts to cheat, each refused
// Evidence: evidence/public-net/c3-<net>.json. A refused call never reaches a
// block, so the refusals have an error as evidence and no explorer link.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import algosdk from "algosdk";

const argv = process.argv.slice(2);
const NET = argv[argv.indexOf("--net") + 1];
if (!argv.includes("--net") || !["localnet", "testnet"].includes(NET)) {
  console.error("usage: node scripts/c3-public-run.js --net localnet|testnet [--sweep]");
  process.exit(64);
}
// The guard in localnet.js reads these at import time.
if (NET === "testnet") Object.assign(process.env, { AGENTCITY_ALGORAND_NET: "testnet", AGENTCITY_ALGORAND_PUBLIC_OK: "testnet" });
const { algodClient, assertLabNetwork, freshAccount, latestTimestamp, LAB } = await import("../packages/adapter-algorand/localnet.js");
const { LabApp, accountAlgo, deployBudgetApp } = await import("../packages/adapter-algorand/app.js");
const { assetAddress, assetHolding, createAsset, optInAsset, transferAsset } = await import("../packages/adapter-algorand/asa.js");
const { signTxn } = await import("../packages/adapter-algorand/signer.js");
const { DEPLOYER_ADDRESS, loadDeployer } = await import("../packages/adapter-algorand/deployer.js");

const ALGO = 1_000_000;
const UNIT = 1_000_000n; // AC-LAB has 6 decimals, like USDC
const ROLES = ["arbiter", "treasury", "client", "payee"];
const FUND = { arbiter: 250_000, treasury: 300_000, payee: 300_000, client: 900_000 };
const ESCROW_FUND = 500_000;
const NEEDED = 4 * ALGO;
const NATIVE = algosdk.encodeAddress(new Uint8Array(32));
const A = (acct) => acct.addr.toString();
const link = (kind, id) => (NET === "testnet" ? `https://lora.algokit.io/testnet/${kind}/${id}` : null);

const algod = algodClient();
const network = await assertLabNetwork(algod);

async function loadAccounts() {
  if (NET === "localnet") return { deployer: await freshAccount(algod, 20 * ALGO), ...Object.fromEntries(ROLES.map((r) => [r, algosdk.generateAccount()])) };
  const dir = join(homedir(), ".agentcity-algorand-lab");
  const file = join(dir, "testnet-accounts.json"); // shared with public-net-run.js
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!existsSync(file)) {
    const mnemonics = Object.fromEntries(ROLES.map((r) => [r, algosdk.secretKeyToMnemonic(algosdk.generateAccount().sk)]));
    writeFileSync(file, JSON.stringify({ network: network.genesisId, created: new Date().toISOString(), mnemonics }, null, 2) + "\n", { mode: 0o600 });
  }
  chmodSync(file, 0o600);
  const deployer = loadDeployer();
  if (!deployer) {
    console.log(`The key of ${DEPLOYER_ADDRESS} is not set. Run: npm run set-deployer`);
    process.exit(2);
  }
  const { mnemonics } = JSON.parse(readFileSync(file, "utf8"));
  return { deployer, ...Object.fromEntries(ROLES.map((r) => [r, algosdk.mnemonicToSecretKey(mnemonics[r])])) };
}

async function send(txn, signer) {
  const { txid } = await algod.sendRawTransaction(signTxn(txn, signer)).do();
  await algosdk.waitForConfirmation(algod, txid, 8);
  return txid;
}
const params = () => algod.getTransactionParams().do();
const pay = async (from, to, amount, closeRemainderTo) =>
  send(algosdk.makePaymentTxnWithSuggestedParamsFromObject({ sender: from.addr, receiver: to, amount, closeRemainderTo, suggestedParams: await params() }), from);
const algoOf = async (address) => {
  const { amount, minBalance } = await accountAlgo(algod, address);
  return { amount: Number(amount), minBalance: Number(minBalance) };
};

const acct = await loadAccounts();
const { deployer: owner, arbiter, treasury, client, payee } = acct;

/** Returns every role account's assets to their creator (the deployer) and its ALGO to the deployer. */
async function sweep() {
  const out = [];
  for (const role of ROLES) {
    const info = await algod.accountInformation(A(acct[role])).do();
    if (BigInt(info.amount) === 0n) continue;
    for (const { assetId } of info.assets ?? []) {
      await send(
        algosdk.makeAssetTransferTxnWithSuggestedParamsFromObject({ sender: acct[role].addr, receiver: A(owner), closeRemainderTo: A(owner), assetIndex: assetId, amount: 0, suggestedParams: await params() }),
        acct[role],
      );
    }
    out.push({ role, txId: await pay(acct[role], A(owner), 0, A(owner)) });
  }
  return out;
}

const start = await algoOf(A(owner));
console.log(`network   ${network.genesisId}\ndeployer  ${A(owner)}  ${start.amount / ALGO} ALGO`);
if (argv.includes("--sweep")) {
  console.log(await sweep());
  process.exit(0);
}
if (start.amount - start.minBalance < NEEDED) {
  console.log(`The deployer needs ${NEEDED / ALGO} spendable ALGO on ${NET}; it has ${(start.amount - start.minBalance) / ALGO}.`);
  process.exit(2);
}

const events = [];
const checks = [];
const note = (step, fields) => {
  events.push({ step, ...fields, ...(fields.txId ? { explorer: link("transaction", fields.txId) } : {}) });
  console.log(`  ${step.padEnd(26)} ${fields.txId ?? fields.appId ?? fields.assetId ?? ""}`);
};
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
/** Reads until the value is what it should be, or 6 tries: a public API's nodes can be a round apart. */
async function check(name, read, expected) {
  let observed;
  for (let i = 0; i < 6; i++) {
    observed = await read();
    if (observed === expected) break;
    await sleep(NET === "testnet" ? 1500 : 10);
  }
  const ok = observed === expected;
  checks.push({ name, ok, expected: String(expected), observed: String(observed) });
  console.log(`  ${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : `: ${observed}, expected ${expected}`}`);
}
async function refused(name, promise, errorName) {
  let observed = "accepted";
  try {
    await promise;
  } catch (e) {
    observed = e.errorName ?? e.message.slice(0, 200);
  }
  const ok = observed === errorName;
  checks.push({ name, ok, expected: errorName, observed, refusal: true });
  console.log(`  ${ok ? "PASS" : "FAIL"} ${name}: ${observed}`);
}

try {
  console.log("\n1. deploy");
  for (const role of ROLES) note(`fund-${role}`, { txId: await pay(owner, A(acct[role]), FUND[role]), microAlgos: FUND[role] });
  const budgetAppId = await deployBudgetApp(algod, owner);
  const escrow = await LabApp.deploy({
    algod, dir: join(LAB, "build/avm/C3-escrow-asa"), name: "AgentcityProjectEscrowAvm", creator: owner, budgetAppId, fundMicroAlgos: ESCROW_FUND,
    autoStorage: ["deposit", "setToken"], postInitArgs: [A(owner), A(arbiter), A(treasury), 250n],
  });
  note("deploy-escrow-c3", { appId: escrow.appId, txId: escrow.deployment.createTxId, approvalBytes: escrow.deployment.approvalBytes });
  const assetId = await createAsset(algod, { creator: owner });
  note("create-asset", { assetId });
  const token = assetAddress(assetId);
  for (const r of ["client", "payee", "treasury"]) note(`opt-in-${r}`, { txId: (await optInAsset(algod, acct[r], assetId)).txid });
  note("give-client-200", { txId: (await transferAsset(algod, { from: owner, to: client, assetId, amount: 200n * UNIT })).txid });
  const quote = { headroom: 300_000 };
  const listed = await escrow.call(owner, "setToken", [token, true, 0n], { quote: { ...quote, newAssets: 1 } });
  note("list-asset", { txId: listed.txId, paidMicroAlgos: listed.storagePaid });
  note("empty-the-reserve", { txId: (await escrow.call(owner, "recoverSurplus", [NATIVE, A(owner)])).txId });

  const units = async (address) => (await assetHolding(algod, address, assetId)) ?? 0n;
  const held = () => escrow.read(owner, "held", [token]);
  const status = async (id) => (await escrow.read(owner, "deals", [id]))[1];
  const act = async (step, who, method, args) => {
    const r = await escrow.call(who, method, args);
    note(step, { txId: r.txId, round: r.round, feesMicroAlgos: r.fees });
    return r;
  };
  const terms = async () => {
    const acceptBy = BigInt((await latestTimestamp(algod)) + 86400);
    return [acceptBy, acceptBy + 2n * 86400n];
  };
  const deposit = async (step, amount) => {
    const [acceptBy, deliverBy] = await terms();
    const r = await escrow.call(client, "deposit", [randomBytes(32), A(payee), token, amount, acceptBy, deliverBy], { assetTransfer: { assetId, amount }, quote });
    const id = Buffer.from(r.returnValue);
    note(step, { txId: r.txId, round: r.round, feesMicroAlgos: r.fees, storageMicroAlgos: r.storagePaid, dealId: id.toString("hex") });
    return { id, storage: r.storagePaid };
  };

  console.log("\n2. a job that succeeds: 100 AC-LAB");
  const a = await deposit("jobA-deposit", 100n * UNIT);
  await check("jobA: the escrow holds the client's 100 AC-LAB", () => units(escrow.escrowAddress), 100n * UNIT);
  await check("jobA: the client has 100 left", () => units(A(client)), 100n * UNIT);
  await act("jobA-accept", arbiter, "accept", [a.id]);
  await refused("cheat: the payee collects before the release", escrow.call(payee, "claim", [a.id]), "NothingToWithdraw");
  await refused("cheat: the payee releases the money to itself", escrow.call(payee, "release", [a.id]), "NotAllowed");
  await act("jobA-release", arbiter, "release", [a.id]);
  await check("jobA: the deal is Released", () => status(a.id), 3n);
  await refused("cheat: somebody else collects the payee's money", escrow.call(arbiter, "claim", [a.id]), "NotAllowed");
  await act("jobA-payee-claim", payee, "claim", [a.id]);
  await check("jobA: the payee received 97.5 AC-LAB", () => units(A(payee)), 97_500_000n);
  await refused("cheat: the payee collects twice", escrow.call(payee, "claim", [a.id]), "NothingToWithdraw");
  await act("jobA-treasury-claim", treasury, "claimFees", [[a.id]]);
  await check("jobA: the treasury received 2.5 AC-LAB", () => units(A(treasury)), 2_500_000n);

  console.log("\n3. a job that fails: 40 AC-LAB, refunded");
  const b = await deposit("jobB-deposit", 40n * UNIT);
  await act("jobB-refund", arbiter, "refund", [b.id]);
  await check("jobB: the deal is Refunded", () => status(b.id), 4n);
  await act("jobB-client-claim", client, "claim", [b.id]);
  await check("jobB: the client has all 40 back", () => units(A(client)), 100n * UNIT);

  console.log("\n4. close both deals");
  for (const [name, d] of [["jobA", a], ["jobB", b]]) {
    const before = (await algoOf(A(client))).amount;
    const r = await act(`${name}-close`, client, "close", [d.id]);
    const got = async () => (await algoOf(A(client))).amount - before + r.fees;
    await check(`${name}: the deal record is gone`, () => status(d.id), 0n);
    const refund = await got();
    events.at(-1).storageRefundMicroAlgos = refund;
    checks.push({ name: `${name}: the client got storage back`, ok: refund > 0 && refund <= d.storage, expected: `more than 0, at most ${d.storage}`, observed: String(refund) });
    console.log(`  ${checks.at(-1).ok ? "PASS" : "FAIL"} ${checks.at(-1).name}: ${refund} of ${d.storage} microAlgos`);
  }

  console.log("\n5. deposits that do not pay");
  const amount = 10n * UNIT;
  const [acceptBy, deliverBy] = await terms();
  const args = () => [randomBytes(32), A(payee), token, amount, acceptBy, deliverBy];
  await refused("cheat: a deposit without the asset transfer", escrow.call(client, "deposit", args(), { quote }), "BadAssetTransfer");
  await refused("cheat: a deposit one unit short", escrow.call(client, "deposit", args(), { assetTransfer: { assetId, amount: amount - 1n }, quote }), "BadAssetTransfer");
  await check("the escrow owes nothing", held, 0n);
  await check("the escrow holds nothing", () => units(escrow.escrowAddress), 0n);

  console.log("\nreturning role balances");
  for (const s of await sweep()) note(`close-${s.role}`, { txId: s.txId });
  const end = await algoOf(A(owner));
  const result = {
    network: { ...network, name: NET, algod: NET === "localnet" ? "127.0.0.1:4001 (DevMode)" : "AlgoNode public API" },
    generatedAt: new Date().toISOString(),
    escrowBuild: "C3-escrow-asa",
    apps: { budget: { appId: budgetAppId, explorer: link("application", budgetAppId) }, escrow: { appId: escrow.appId, address: escrow.escrowAddress, explorer: link("application", escrow.appId) } },
    asset: { assetId, unit: "AC-LAB", decimals: 6, explorer: link("asset", assetId) },
    accounts: Object.fromEntries(Object.entries(acct).map(([r, x]) => [r, { address: A(x), explorer: link("account", A(x)) }])),
    events,
    checks,
    cost: { deployerStartMicroAlgos: start.amount, deployerEndMicroAlgos: end.amount, spentMicroAlgos: start.amount - end.amount },
    pass: checks.every((c) => c.ok),
  };
  mkdirSync(join(LAB, "evidence/public-net"), { recursive: true });
  writeFileSync(join(LAB, `evidence/public-net/c3-${NET}.json`), JSON.stringify(result, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2) + "\n");
  console.log(`\n${result.pass ? "PASS" : "FAIL"}  ${checks.filter((c) => c.ok).length}/${checks.length} checks, spent ${result.cost.spentMicroAlgos / ALGO} ALGO\nevidence  evidence/public-net/c3-${NET}.json`);
  process.exitCode = result.pass ? 0 : 1;
} catch (e) {
  console.error(`\nstopped: ${e.message}\nReturn the role balances with: node scripts/c3-public-run.js --net ${NET} --sweep`);
  process.exitCode = 1;
}
