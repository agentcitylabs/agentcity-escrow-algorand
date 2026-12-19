#!/usr/bin/env node
// One lab job on a real Algorand network, end to end, with the C2.2 escrow.
//
//   node scripts/public-net-run.js --net localnet   rehearsal on the lab's DevMode network
//   node scripts/public-net-run.js --net testnet    needs a funded TestNet deployer
//   node scripts/public-net-run.js --net mainnet    needs a funded MainNet deployer; real funds
//   add --sweep to only return every role account's ALGO to the deployer
//
// Keys: the four role accounts (arbiter, treasury, client, payee) live in
// ~/.agentcity-algorand-lab/<net>-accounts.json and the owner's deployer in
// deployer.json beside them (npm run set-deployer), mode 600, outside the repository. Only addresses are printed or written as evidence.
// On LocalNet the accounts are in memory and funded from the faucet.
//
// What runs (all amounts in microAlgos, sized per network below):
//   deploy budget app, escrow C2.2 (owner = deployer) and WorkProofAnchor
//   job A, native ALGO: deposit (depositor pays its box storage) -> accept ->
//     Work Proof anchored -> release -> payee and treasury withdraw
//   job B, native ALGO: deposit -> refund by the arbiter -> client withdraws
//   job C, lab token (TestNet and LocalNet only, never MainNet): the same as A
//   reserve and status checks read back from application state
//   every role account closed back to the deployer
// The result is written to evidence/public-net/<net>.json with explorer links.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createHash, randomBytes } from "node:crypto";
import algosdk from "algosdk";

const argv = process.argv.slice(2);
const NET = argv[argv.indexOf("--net") + 1] ?? "localnet";
const SWEEP_ONLY = argv.includes("--sweep");
if (!["localnet", "testnet", "mainnet"].includes(NET) || !argv.includes("--net")) {
  console.error("usage: node scripts/public-net-run.js --net localnet|testnet|mainnet [--sweep]");
  process.exit(64);
}
// The guard in localnet.js reads these at import time: set them before importing it.
if (NET !== "localnet") {
  process.env.AGENTCITY_ALGORAND_NET = NET;
  process.env.AGENTCITY_ALGORAND_PUBLIC_OK = NET === "mainnet" ? "mainnet-real-funds" : "testnet";
  if (NET === "mainnet" && process.env.AGENTCITY_MAINNET_CONFIRM !== "I-accept-real-funds") {
    console.error("MainNet spends real ALGO. Set AGENTCITY_MAINNET_CONFIRM=I-accept-real-funds to run it.");
    process.exit(64);
  }
}
const { algodClient, assertLabNetwork, freshAccount, latestTimestamp, LAB } = await import("../packages/adapter-algorand/localnet.js");
const { LabApp, deployBudgetApp, accountAlgo, ZERO_ADDRESS } = await import("../packages/adapter-algorand/app.js");
const { AlgorandEscrowAdapter, FLAG } = await import("../packages/adapter-algorand/adapter.js");
const { signTxn, xhdAccount } = await import("../packages/adapter-algorand/signer.js");
const { DEPLOYER_ADDRESS, loadDeployer } = await import("../packages/adapter-algorand/deployer.js");
const { digest, SCHEMA } = await import("../packages/work-proof/index.js");

const ESCROW_ATTEMPT = "C2.2-escrow-arc4-depositor-storage";
const ALGO = 1_000_000;
// Sized from the LocalNet rehearsal (evidence/public-net/localnet.json).
const PLAN = {
// escrowFund: release and withdraw write credit boxes that the escrow, not the
// depositor, pays for (THREAT_MODEL F7 residual). With only its own minimum
// balance funded, the first release is refused with InsufficientReserve
// (observed in the first rehearsal), so the escrow gets a float, and
// recoverSurplus returns what is left of it at the end.
  localnet: { jobA: 1 * ALGO, jobB: ALGO / 2, token: true, escrowFund: 1 * ALGO, tokenFund: 500_000 },
  testnet: { jobA: 1 * ALGO, jobB: ALGO / 2, token: true, escrowFund: 1 * ALGO, tokenFund: 500_000 },
  mainnet: { jobA: ALGO / 5, jobB: ALGO / 10, token: false, escrowFund: ALGO / 2, tokenFund: 0 },
}[NET];
const ROLE_FUND = {
  arbiter: 300_000,
  treasury: 150_000,
  payee: 150_000,
  client: () => PLAN.jobA + PLAN.jobB + 600_000, // principal, box storage (~0.11 ALGO a deal) and fees
};
const EXPLORER = { testnet: "https://lora.algokit.io/testnet", mainnet: "https://lora.algokit.io/mainnet", localnet: null }[NET];

const algod = algodClient();
const network = await assertLabNetwork(algod);
const KEY_DIR = join(homedir(), ".agentcity-algorand-lab");
const KEY_FILE = join(KEY_DIR, `${NET}-accounts.json`);

/** Deployer and role accounts: from the key file on a public network, from the faucet on LocalNet. */
async function loadAccounts() {
  if (NET === "localnet") {
    let deployer = await freshAccount(algod, 20 * ALGO);
    if (process.env.REHEARSE_HD_DEPLOYER === "1") {
      // The same kind of key as the owner's wallet, random and in memory.
      const hd = xhdAccount(randomBytes(96).toString("hex"));
      await pay(deployer, A(hd), 19 * ALGO);
      deployer = hd;
    }
    const roles = Object.fromEntries(["arbiter", "treasury", "client", "payee"].map((r) => [r, algosdk.generateAccount()]));
    return { deployer, ...roles };
  }
  mkdirSync(KEY_DIR, { recursive: true, mode: 0o700 });
  if (!existsSync(KEY_FILE)) {
    const fresh = Object.fromEntries(["arbiter", "treasury", "client", "payee"].map((r) => [r, algosdk.secretKeyToMnemonic(algosdk.generateAccount().sk)]));
    writeFileSync(KEY_FILE, JSON.stringify({ network: network.genesisId, created: new Date().toISOString(), mnemonics: fresh }, null, 2) + "\n", { mode: 0o600 });
  }
  chmodSync(KEY_FILE, 0o600);
  const { mnemonics } = JSON.parse(readFileSync(KEY_FILE, "utf8"));
  // One deployer for both public networks: the owner's own account.
  const deployer = loadDeployer();
  if (!deployer) {
    console.log(`The deployer is ${DEPLOYER_ADDRESS}, but its key is not set. Run: npm run set-deployer`);
    process.exit(2);
  }
  return { ...Object.fromEntries(Object.entries(mnemonics).map(([r, m]) => [r, algosdk.mnemonicToSecretKey(m)])), deployer };
}

const A = (acct) => acct.addr.toString();
async function pay(from, to, amount, closeTo) {
  const sp = await algod.getTransactionParams().do();
  const txn = algosdk.makePaymentTxnWithSuggestedParamsFromObject({ sender: from.addr, receiver: to, amount, closeRemainderTo: closeTo, suggestedParams: sp });
  const { txid } = await algod.sendRawTransaction(signTxn(txn, from)).do();
  await algosdk.waitForConfirmation(algod, txid, 8);
  return txid;
}
async function balance(addr) {
  const { amount, minBalance } = await accountAlgo(algod, addr);
  return { amount: Number(amount), minBalance: Number(minBalance) };
}

/** Closes every role account with a balance back to the deployer. */
async function sweep(accts) {
  const out = [];
  for (const role of ["arbiter", "treasury", "client", "payee"]) {
    const b = await balance(A(accts[role]));
    if (b.amount === 0) continue;
    const txId = await pay(accts[role], A(accts.deployer), 0, A(accts.deployer));
    out.push({ role, closedMicroAlgos: b.amount, txId });
  }
  return out;
}

const accts = await loadAccounts();
const deployerStart = await balance(A(accts.deployer));
console.log(`network   ${network.genesisId}`);
console.log(`deployer  ${A(accts.deployer)}  balance ${deployerStart.amount / ALGO} ALGO`);

if (SWEEP_ONLY) {
  console.log(JSON.stringify(await sweep(accts), null, 2));
  process.exit(0);
}

const roleTotal = ROLE_FUND.arbiter + ROLE_FUND.treasury + ROLE_FUND.payee + ROLE_FUND.client();
const appLocks = 1_500_000; // three applications' minimum balance on the deployer, plus their funding
const needed = roleTotal + PLAN.escrowFund + PLAN.tokenFund + appLocks + 200_000;
if (deployerStart.amount < needed) {
  console.log(`\nThe deployer needs at least ${needed / ALGO} ALGO; it holds ${deployerStart.amount / ALGO}.`);
  console.log(`Fund ${A(accts.deployer)} on ${NET} and run this again.`);
  process.exit(2);
}

const events = [];
const link = (kind, id) => (EXPLORER ? `${EXPLORER}/${kind}/${id}` : null);
const note = (step, fields) => {
  const e = { step, ...fields };
  if (fields.txId) e.explorer = link("transaction", fields.txId);
  events.push(e);
  console.log(`  ${step.padEnd(28)} ${fields.txId ?? ""}`);
  return e;
};

// 1. Role accounts.
for (const role of ["arbiter", "treasury", "payee", "client"]) {
  const amount = typeof ROLE_FUND[role] === "function" ? ROLE_FUND[role]() : ROLE_FUND[role];
  note(`fund-${role}`, { txId: await pay(accts.deployer, A(accts[role]), amount), microAlgos: amount });
}
const { deployer: owner, arbiter, treasury, client, payee } = accts;

// 2. Applications.
const budgetAppId = await deployBudgetApp(algod, owner);
note("deploy-budget-app", { appId: budgetAppId });
const escrow = await LabApp.deploy({
  algod, dir: join(LAB, "build/avm", ESCROW_ATTEMPT), name: "AgentcityProjectEscrow", autoStorage: ["deposit"], creator: owner, budgetAppId,
  fundMicroAlgos: PLAN.escrowFund, postInitArgs: [A(owner), A(arbiter), A(treasury), 250n],
});
note("deploy-escrow-c2.2", { appId: escrow.appId, txId: escrow.deployment.createTxId, approvalBytes: escrow.deployment.approvalBytes, extraPages: escrow.deployment.extraPages });
note("escrow-postInit", { txId: escrow.deployment.postInitTxId });
const anchor = await LabApp.deploy({ algod, dir: join(LAB, "build/avm/WP-anchor-arc4"), name: "WorkProofAnchor", creator: owner, budgetAppId, fundMicroAlgos: 200_000, postInitArgs: [A(arbiter)] });
note("deploy-work-proof-anchor", { appId: anchor.appId, txId: anchor.deployment.createTxId });
const ETH = ZERO_ADDRESS;
note("allow-native-algo", { txId: (await escrow.call(owner, "setToken", [ETH, true, 0n])).txId });

const adapter = new AlgorandEscrowAdapter({ algod, escrow, reader: owner, env: { [FLAG]: "true" } });
const exp = () => Math.floor(Date.now() / 1000) + 900;
const act = async (label, action, actorRole, signer, args, extra = {}) => {
  const intent = await adapter.prepare({ action, actorRole, actor: A(signer), args, expiresAt: exp(), ...extra });
  const ref = await adapter.submit(intent, `${label}-${escrow.appId}`, signer);
  note(label, { txId: ref.txId, round: ref.round, feesMicroAlgos: ref.fees });
  return ref;
};
const deadlines = async () => {
  const acceptBy = BigInt((await latestTimestamp(algod)) + 86400);
  return [acceptBy, acceptBy + 2n * 86400n];
};
const sha = (s) => createHash("sha256").update(s, "utf8");
const checks = [];
const check = (name, ok, detail = {}) => {
  checks.push({ name, ok, ...detail });
  console.log(`  ${ok ? "PASS" : "FAIL"} ${name}`);
};

/** deposit -> accept -> anchor -> release -> withdraw, in `token` (ETH or a token app address). */
async function releaseJob(tag, token, amount, tokenApp) {
  const ref = randomBytes(32);
  const [acceptBy, deliverBy] = await deadlines();
  if (tokenApp) note(`${tag}-approve`, { txId: (await tokenApp.call(client, "approve", [escrow.solidityAddress, BigInt(amount)])).txId });
  const quote = token === ETH ? await escrow.quoteStorage(client, "deposit", [ref, A(payee), token, BigInt(amount), acceptBy, deliverBy], { payment: amount }) : null;
  const dep = await act(`${tag}-deposit`, "deposit", "client", client, [ref, A(payee), token, BigInt(amount), acceptBy, deliverBy], token === ETH ? { payment: amount } : {});
  const id = Buffer.from(dep.returnValue).toString("hex");
  events.at(-1).orderId = id;
  if (quote) events.at(-1).storageQuotedMicroAlgos = quote.microAlgos;
  check(`${tag}: deposit leaves the deal Funded`, await adapter.verifyReceipt(dep, { action: "deposit", orderIdHex: id }));
  const acc = await act(`${tag}-accept`, "accept", "arbiter", arbiter, [Buffer.from(id, "hex")]);
  check(`${tag}: accept leaves the deal Accepted`, await adapter.verifyReceipt(acc, { action: "accept", orderIdHex: id }));

  const deliverable = `Synthetic lab deliverable for ${tag} on ${network.genesisId}.`;
  const envelope = {
    schema: SCHEMA, jobId: `lab-${NET}-${id.slice(0, 16)}`,
    agentIdentity: { namespace: "lab", chainId: "0", registryAddress: "LAB-FIXTURE-REGISTRY", agentId: "LAB-FIXTURE-AGENT-1" },
    deliverableSha256: sha(deliverable).digest("hex"), policySha256: sha("lab brief").digest("hex"),
    settlement: { kind: "lab-only", reference: `avm-app-${escrow.appId}-order-${id}` }, nonce: "1",
  };
  const wp = digest(envelope);
  const identityRef = sha("lab-identity:LAB-FIXTURE-AGENT-1").digest();
  const jobRef = sha(envelope.jobId).digest();
  const anc = await anchor.call(arbiter, "anchor", [identityRef, jobRef, wp]);
  note(`${tag}-anchor-work-proof`, { txId: anc.txId, appId: anchor.appId, digest: wp.toString("hex") });
  check(`${tag}: anchored Work Proof verifies`, (await anchor.read(arbiter, "verify", [identityRef, jobRef, wp])) === true);

  const rel = await act(`${tag}-release`, "release", "arbiter", arbiter, [Buffer.from(id, "hex")]);
  check(`${tag}: release leaves the deal Released`, await adapter.verifyReceipt(rel, { action: "release", orderIdHex: id }));
  const fee = (BigInt(amount) * 250n) / 10_000n;
  const read = async (who) => (tokenApp ? Number(await tokenApp.read(owner, "balanceOf", [A(who)])) : (await balance(A(who))).amount);
  const p0 = await read(payee);
  const w1 = await act(`${tag}-payee-withdraw`, "withdraw", "any-creditor", payee, [token]);
  const p1 = await read(payee);
  const got = tokenApp ? p1 - p0 : p1 - p0 + w1.fees;
  check(`${tag}: payee received amount minus 2.5% fee`, got === Number(BigInt(amount) - fee), { expected: Number(BigInt(amount) - fee), observed: got });
  await act(`${tag}-treasury-withdraw`, "withdraw", "any-creditor", treasury, [token]);
  return id;
}

console.log("\njob A: native ALGO, released");
const jobA = await releaseJob("jobA-algo", ETH, PLAN.jobA);

console.log("\njob B: native ALGO, refunded");
{
  const ref = randomBytes(32);
  const [acceptBy, deliverBy] = await deadlines();
  const dep = await act("jobB-algo-deposit", "deposit", "client", client, [ref, A(payee), ETH, BigInt(PLAN.jobB), acceptBy, deliverBy], { payment: PLAN.jobB });
  const id = Buffer.from(dep.returnValue).toString("hex");
  events.at(-1).orderId = id;
  const rf = await act("jobB-algo-refund", "refund", "arbiter", arbiter, [Buffer.from(id, "hex")]);
  check("jobB: refund leaves the deal Refunded", await adapter.verifyReceipt(rf, { action: "refund", orderIdHex: id }));
  const c0 = (await balance(A(client))).amount;
  const w = await act("jobB-algo-client-withdraw", "withdraw", "any-creditor", client, [ETH]);
  const c1 = (await balance(A(client))).amount;
  check("jobB: client got the full principal back", c1 - c0 + w.fees === PLAN.jobB, { expected: PLAN.jobB, observed: c1 - c0 + w.fees });
}

let token = null;
if (PLAN.token) {
  console.log("\njob C: lab token, released");
  token = await LabApp.deploy({ algod, dir: join(LAB, "build/avm/FX-lab-tokens-arc4-evm-routes"), name: "LabToken", creator: owner, budgetAppId, fundMicroAlgos: PLAN.tokenFund });
  note("deploy-lab-token", { appId: token.appId, txId: token.deployment.createTxId });
  note("allow-lab-token", { txId: (await escrow.call(owner, "setToken", [token.solidityAddress, true, 0n])).txId });
  note("mint-lab-token", { txId: (await token.call(owner, "mint", [A(client), 100_000_000n])).txId });
  await releaseJob("jobC-token", token.solidityAddress, 5_000_000, token);
}

// 3. State read back from the application, not from our own bookkeeping.
const heldEth = await escrow.read(owner, "held", [ETH]);
check("escrow holds no native principal after every job settled", heldEth === 0n, { held: heldEth.toString() });
const esc = await balance(escrow.escrowAddress);
check("escrow spendable balance covers what it holds", esc.amount - esc.minBalance >= Number(heldEth), { amount: esc.amount, minBalance: esc.minBalance });

// 4. The escrow's unused float back to the owner, then the role accounts.
const surplus = await escrow.call(owner, "recoverSurplus", [ETH, A(owner)]);
const escAfter = await balance(escrow.escrowAddress);
note("recover-escrow-surplus", { txId: surplus.txId, recoveredMicroAlgos: esc.amount - escAfter.amount });
check("after recoverSurplus the escrow keeps only its minimum balance", escAfter.amount - escAfter.minBalance <= 2, escAfter);

console.log("\nreturning role balances");
const swept = await sweep(accts);
for (const s of swept) note(`close-${s.role}`, { txId: s.txId, microAlgos: s.closedMicroAlgos });
const deployerEnd = await balance(A(accts.deployer));

const result = {
  network: { ...network, name: NET, algod: NET === "localnet" ? "127.0.0.1:4001 (DevMode)" : "AlgoNode public API" },
  generatedAt: new Date().toISOString(),
  escrowBuild: ESCROW_ATTEMPT,
  apps: {
    budget: { appId: budgetAppId, explorer: link("application", budgetAppId) },
    escrow: { appId: escrow.appId, address: escrow.escrowAddress, explorer: link("application", escrow.appId) },
    workProofAnchor: { appId: anchor.appId, explorer: link("application", anchor.appId) },
    ...(token ? { labToken: { appId: token.appId, explorer: link("application", token.appId) } } : {}),
  },
  accounts: Object.fromEntries(Object.entries(accts).map(([r, a]) => [r, { address: A(a), explorer: link("account", A(a)) }])),
  orders: { jobA },
  events,
  checks,
  cost: {
    deployerStartMicroAlgos: deployerStart.amount,
    deployerEndMicroAlgos: deployerEnd.amount,
    spentMicroAlgos: deployerStart.amount - deployerEnd.amount,
    lockedInAppsNote: "application minimum balances, escrow funding and deal boxes stay with the applications",
    escrowAccount: escAfter,
  },
  pass: checks.every((c) => c.ok),
};
const outDir = join(LAB, "evidence/public-net");
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, `${NET}.json`), JSON.stringify(result, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2) + "\n");
console.log(`\n${result.pass ? "PASS" : "FAIL"}  ${checks.filter((c) => c.ok).length}/${checks.length} checks, spent ${result.cost.spentMicroAlgos / ALGO} ALGO`);
console.log(`evidence  evidence/public-net/${NET}.json`);
process.exit(result.pass ? 0 : 1);
