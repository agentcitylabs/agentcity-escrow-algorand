// The AgentCity server's trial gig (agentcity: server/algorandTrial*.js) against
// the real C3 contract on LocalNet: its own HTTP routes, worker and chain
// code, with only the database, the wallet and the agent's model replaced.
//
// AGENTCITY_DIR points at the agentcity checkout (default ../agentcity).
// TRIAL_MONGO_URI (a disposable database) runs it on the server's real store.
import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import algosdk from "algosdk";
import { algodClient, assertLabNetwork, freezeClock, freshAccount, latestTimestamp, LAB } from "../../packages/adapter-algorand/localnet.js";
import { LabApp, deployBudgetApp } from "../../packages/adapter-algorand/app.js";
import { applyTrialRoles, collectFees, deployFaucet, releasedDeals } from "../../packages/adapter-algorand/trial.js";
import { assetAddress, createAsset, optInAsset, transferAsset, assetHolding } from "../../packages/adapter-algorand/asa.js";

const CITY = resolve(process.env.AGENTCITY_DIR ?? join(LAB, "../agentcity"));
const city = (path) => import(pathToFileURL(join(CITY, path)).href);
const [{ trialConfig, trialProblems, TRIAL_LIMITS }, { AlgorandTrialEscrow, dealIdOf }, { AlgorandTrialWorker }, { registerAlgorandTrialRoutes }, { createMapServer }, { MemoryTrialStore }, page] = await Promise.all(
  ["server/algorandTrial.js", "server/AlgorandTrialEscrow.js", "server/AlgorandTrialWorker.js", "server/routes/algorandTrial.js", "server/app.js", "tests/__fixtures__/algorandTrialStore.js", "src/net/algorandTrial.js"].map(city),
);

const UNIT = 1_000_000n;
const BUYER = "0x" + "ab".repeat(20);
const algod = algodClient();
const A = (x) => x.addr.toString();
let owner, arbiterSeed, arbiter, treasury, client, payee, escrow, assetId, cfg, server, base, now, faucet;
const state = {};

before(async () => {
  const network = await assertLabNetwork(algod);
  await freezeClock();
  [owner, treasury, client, payee] = await Promise.all([0, 1, 2, 3].map(() => freshAccount(algod, 30_000_000)));
  arbiterSeed = randomBytes(32);
  arbiter = algosdk.mnemonicToSecretKey(algosdk.mnemonicFromSeed(new Uint8Array(arbiterSeed)));
  await algodPay(owner, A(arbiter), 1_000_000);
  const budgetAppId = await deployBudgetApp(algod, owner);
  escrow = await LabApp.deploy({
    algod, dir: join(LAB, "build/avm/C3-escrow-asa"), name: "AgentcityProjectEscrowAvm", creator: owner, budgetAppId, fundMicroAlgos: 500_000,
    autoStorage: ["deposit", "setToken"], postInitArgs: [A(owner), A(arbiter), A(treasury), 250n],
  });
  assetId = await createAsset(algod, { creator: owner });
  await escrow.call(owner, "setToken", [assetAddress(assetId), true, 0n], { quote: { headroom: 300_000, newAssets: 1 } });
  for (const x of [treasury, payee]) await optInAsset(algod, x, assetId);
  cfg = trialConfig({
    ALGORAND_TRIAL_ENABLED: "true", ALGORAND_TRIAL_ESCROW_APP_ID: String(escrow.appId), ALGORAND_TRIAL_BUDGET_APP_ID: String(budgetAppId), ALGORAND_TRIAL_ASSET_ID: String(assetId),
    ALGORAND_TRIAL_ARBITER_KEY: arbiterSeed.toString("hex"), ALGORAND_TRIAL_PAYEE: A(payee), ALGORAND_TRIAL_BUYERS: BUYER,
  });
  assert.deepEqual(trialProblems(cfg), []);
  faucet = (await deployFaucet(algod, { owner, budgetAppId, assetId, amount: 250n * UNIT })).faucet;
  cfg.faucetAppId = faucet.appId;
  // Only a test can name another network: no setting does.
  cfg.network = { ...cfg.network, ...network };
});

let mongo = null;
async function makeStore() {
  if (!process.env.TRIAL_MONGO_URI) return new MemoryTrialStore();
  const [{ Mongo }, { AlgorandTrialStore }] = await Promise.all(["server/Mongo.js", "server/AlgorandTrialStore.js"].map(city));
  await mongo?.close();
  mongo = new Mongo({ uri: process.env.TRIAL_MONGO_URI, database: `trial_${randomBytes(6).toString("hex")}` });
  const store = new AlgorandTrialStore(mongo);
  await store.ensureIndexes();
  return store;
}
after(() => mongo?.close());

async function algodPay(from, to, amount) {
  const txn = algosdk.makePaymentTxnWithSuggestedParamsFromObject({ sender: from.addr, receiver: to, amount, suggestedParams: await algod.getTransactionParams().do() });
  const { txid } = await algod.sendRawTransaction(txn.signTxn(from.sk)).do();
  await algosdk.waitForConfirmation(algod, txid, 4);
}

beforeEach(async (t) => {
  now = (await latestTimestamp(algod)) * 1000;
  state.writer = async () => ({ text: "## Summary\nDone." });
  state.store = await makeStore();
  state.restart = () => {
    state.chain = new AlgorandTrialEscrow(cfg, { algod });
    state.worker = new AlgorandTrialWorker({ cfg, store: state.store, escrow: state.chain, writer: (o) => state.writer(o), clock: () => now, log: (m) => (state.said ??= []).push(m) });
  };
  state.restart();
  server = createMapServer({
    repository: {}, allowedOrigin: "http://127.0.0.1",
    register: [(router) => registerAlgorandTrialRoutes(router, { cfg, store: state.store, escrow: state.chain, agents: async () => [{ id: "resident-1", name: "Ada" }], findGig: async (id) => (id === "gig-1" ? { _id: id, agentId: "resident-1", title: "Taglines", currency: "AC-LAB", enabled: true } : null), sessions: { addressFor: (req) => (req.headers.authorization === "Bearer buyer" ? BUYER : req.headers.authorization === "Bearer other" ? "0x" + "cd".repeat(20) : null) }, limiter: { take: () => ({ ok: true }) }, clock: () => now })],
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  base = `http://127.0.0.1:${server.address().port}`;
});
test.afterEach(() => server.close());

async function api(path, body, who = "buyer") {
  const res = await fetch(base + path, { method: body ? "POST" : "GET", headers: { authorization: `Bearer ${who}`, origin: "http://127.0.0.1", ...(body ? { "content-type": "application/json" } : {}) }, body: body && JSON.stringify(body) });
  return { status: res.status, ...(await res.json()) };
}
const units = async (x) => (await assetHolding(algod, x, assetId)) ?? 0n;
const order = async () => {
  const r = await api("/api/algorand/trial/orders", { title: "Tagline", brief: "One tagline for a bakery.", gigId: "gig-1" });
  assert.equal(r.status, 201, r.error);
  return r.order;
};
/** A step as the page does it: prepare, check what would be signed, sign, submit. */
async function wallet(id, action, who) {
  const prepared = await api(`/api/algorand/trial/orders/${id}/prepare`, { action, account: A(who) });
  if (prepared.status !== 200) return prepared;
  const trial = await api("/api/algorand/trial");
  const txns = page.checkTrialTxns(algosdk, prepared.txns, { action, account: A(who), trial, genesisHash: cfg.network.genesisHash });
  state.group = txns;
  return api(`/api/algorand/trial/orders/${id}/submit`, { signed: txns.map((t) => Buffer.from(t.signTxn(who.sk)).toString("base64")) });
}
const read = async (id) => (await api(`/api/algorand/trial/orders/${id}`)).order;
const fund = async () => {
  if ((await assetHolding(algod, client, assetId)) === null) await optInAsset(algod, client, assetId);
  await transferAsset(algod, { from: owner, to: client, assetId, amount: 10n * UNIT });
};

test("TRIAL-01 a gig from the opt-in to the last payment", async () => {
  const before = { payee: await units(payee), treasury: await units(treasury) };
  assert.equal(await state.chain.check(), true);
  const o = await order();
  assert.match((await wallet(o.id, "deposit", client)).error, /does not hold AC-LAB/);
  assert.equal((await wallet(o.id, "opt-in", client)).status, 200);
  assert.match((await wallet(o.id, "deposit", client)).error, /holds 0 AC-LAB/);
  await fund();
  const paid = await wallet(o.id, "deposit", client);
  assert.equal(paid.status, 200, paid.error);
  const saved = await state.store.find(o.id);
  console.log("deposit group", state.group.length, "fees", state.group.reduce((s, t) => s + Number(t.fee), 0), "storage", Number(state.group[1].payment.amount));
  assert.equal(Buffer.from(await escrow.read(owner, "dealId", [A(client), new Uint8Array(Buffer.from((await city("server/algorandTrial.js")).trialRef(o.id), "hex"))])).toString("hex"), saved.dealId);
  await state.worker.run();
  let seen = await read(o.id);
  assert.equal(seen.status, "delivered", state.said?.join("\n"));
  assert.match(seen.delivery.text, /Done/);
  assert.equal((await state.chain.deal(saved.dealId)).status, "accepted");
  assert.equal((await api(`/api/algorand/trial/orders/${o.id}/approve`, {})).order.status, "approved");
  await state.worker.run();
  seen = await read(o.id);
  assert.equal(seen.status, "completed");
  assert.deepEqual(seen.owed, { agent: "9.75", client: "0", fee: "0.25" });
  assert.match((await wallet(o.id, "collect", client)).error, /Only the agent's account/);
  assert.equal((await wallet(o.id, "collect", payee)).status, 200);
  assert.equal((await units(payee)) - before.payee, 9_750_000n);
  assert.equal((await wallet(o.id, "collect", payee)).status, 409, "paid once only");
  assert.equal((await wallet(o.id, "close", client)).status, 409, "the fee is still owed");
  const release = await algod.pendingTransactionInformation(seen.txs.find((t) => t.step === "released").txId).do();
  const ids = releasedDeals([{ logs: release.logs.map((l) => Buffer.from(l).toString("base64")) }]);
  assert.deepEqual(ids, [saved.dealId]);
  assert.equal((await collectFees({ escrow, treasury, ids })).length, 1);
  assert.equal((await collectFees({ escrow, treasury, ids })).length, 0);
  assert.equal((await units(treasury)) - before.treasury, 250_000n);
  assert.equal((await wallet(o.id, "close", client)).status, 200);
  await state.worker.run();
  seen = await read(o.id);
  assert.equal(seen.closed, true);
  assert.deepEqual(seen.txs.map((t) => t.step), ["opt-in", "deposit", "accepted", "released", "collect", "close"]);
  for (const t of seen.txs) assert.ok((await algod.pendingTransactionInformation(t.txId).do()).confirmedRound > 0n, t.step);
});

async function paidOrder() {
  await fund();
  const o = await order();
  const r = await wallet(o.id, "deposit", client);
  assert.equal(r.status, 200, r.error);
  return o;
}
async function refunded(o, reason) {
  const seen = await read(o.id);
  assert.equal(seen.status, "refunded", state.said?.join("\n"));
  assert.match(seen.reason, reason);
  const had = await units(client);
  const r = await wallet(o.id, "collect", client);
  assert.equal(r.status, 200, r.error);
  assert.equal((await units(client)) - had, 10n * UNIT);
}

test("TRIAL-02 a delivery the buyer turns down is refunded in full", async () => {
  const o = await paidOrder();
  await state.worker.run();
  await api(`/api/algorand/trial/orders/${o.id}/reject`, { reason: "Off topic" });
  await state.worker.run();
  await refunded(o, /Off topic/);
});

test("TRIAL-03 an agent that keeps failing, or declines, costs the buyer nothing", async () => {
  state.writer = async () => { throw new Error("model down"); };
  const o = await paidOrder();
  for (let i = 0; i < TRIAL_LIMITS.tries; i++) {
    await state.worker.run();
    now += TRIAL_LIMITS.retryMs;
  }
  await refunded(o, /could not finish/);
  state.writer = async () => ({ declined: "Not as text." });
  const p = await paidOrder();
  await state.worker.run();
  await refunded(p, /declined: Not as text/);
});

test("TRIAL-04 a server that dies at any step picks up where the chain is", async () => {
  const o = await paidOrder();
  for (const [method, status] of [["accept", "delivered"], ["release", "completed"]]) {
    // The move lands, and the process dies before it writes anything down.
    if (method === "release") await api(`/api/algorand/trial/orders/${o.id}/approve`, {});
    const move = state.chain.move.bind(state.chain);
    state.chain.move = async (...args) => { await move(...args); throw new Error("killed"); };
    await state.worker.run();
    assert.match((await read(o.id)).note, /tried again/);
    state.restart();
    await state.worker.run();
    assert.equal((await read(o.id)).status, status);
  }
  const { amount } = await algod.accountInformation(A(arbiter)).do();
  console.log("arbiter has", Number(amount) / 1e6, "ALGO of 1 after these orders");
  const steps = (await read(o.id)).txs.map((t) => t.step);
  assert.deepEqual(steps, ["deposit", "accepted", "released"], "each move was made once, and its link survived");
});

test("TRIAL-05 a deposit that lands while the browser is gone still counts", async () => {
  await fund();
  const o = await order();
  const p = await api(`/api/algorand/trial/orders/${o.id}/prepare`, { action: "deposit", account: A(client) });
  await algod.sendRawTransaction(p.txns.map((t) => algosdk.decodeUnsignedTransaction(new Uint8Array(Buffer.from(t, "base64"))).signTxn(client.sk))).do();
  await state.worker.run();
  assert.equal((await read(o.id)).status, "delivered");
});

test("TRIAL-06 swapped, foreign and wrong transactions are refused", async () => {
  await fund();
  const o = await order();
  const p = await api(`/api/algorand/trial/orders/${o.id}/prepare`, { action: "deposit", account: A(client) });
  const txns = p.txns.map((t) => algosdk.decodeUnsignedTransaction(new Uint8Array(Buffer.from(t, "base64"))));
  const other = algosdk.makePaymentTxnWithSuggestedParamsFromObject({ sender: client.addr, receiver: client.addr, amount: 0, suggestedParams: await algod.getTransactionParams().do() });
  const signed = [other, ...txns.slice(1)].map((t) => Buffer.from(t.signTxn(client.sk)).toString("base64"));
  assert.match((await api(`/api/algorand/trial/orders/${o.id}/submit`, { signed })).error, /not the transactions that were prepared/);
  assert.equal((await api(`/api/algorand/trial/orders/${o.id}/submit`, { signed: ["!!"] })).status, 409);
  // Signed by somebody else: the network itself refuses it.
  const forged = txns.map((t) => Buffer.from(t.signTxn(payee.sk)).toString("base64"));
  assert.equal((await api(`/api/algorand/trial/orders/${o.id}/submit`, { signed: forged })).status, 409);
  assert.match((await api(`/api/algorand/trial/orders/${o.id}/prepare`, { action: "deposit", account: A(payee) })).error, /receives the agent's pay/);
  assert.match((await api(`/api/algorand/trial/orders/${o.id}/prepare`, { action: "deposit", account: A(owner) })).error, /Another account/);
  await state.worker.run();
  assert.equal((await read(o.id)).status, "unpaid");
});

test("TRIAL-07 a deal with other terms than the order's is sent back", async () => {
  await fund();
  const o = await order();
  await api(`/api/algorand/trial/orders/${o.id}/prepare`, { action: "deposit", account: A(client) });
  const { trialRef } = await city("server/algorandTrial.js");
  const acceptBy = BigInt(Math.floor(now / 1000) + 3600);
  const r = await escrow.call(client, "deposit", [new Uint8Array(Buffer.from(trialRef(o.id), "hex")), A(payee), assetAddress(assetId), UNIT, acceptBy, acceptBy + 86400n], { assetTransfer: { assetId, amount: UNIT }, quote: { headroom: 300_000 } });
  assert.equal(Buffer.from(r.returnValue).toString("hex"), dealIdOf(A(client), trialRef(o.id)));
  await state.worker.run();
  const seen = await read(o.id);
  assert.equal(seen.status, "refunded");
  assert.match(seen.reason, /amount differs/);
});

test("TRIAL-08 a delivery nobody answers is paid after the review window", async () => {
  const o = await paidOrder();
  await state.worker.run();
  now += TRIAL_LIMITS.reviewMs + 1000;
  await state.worker.run();
  assert.equal((await read(o.id)).status, "completed");
});

test("TRIAL-09 a node of another network, or a key that is not the arbiter's, opens nothing", async () => {
  const wrong = new AlgorandTrialEscrow({ ...cfg, network: { ...cfg.network, genesisHash: "SGO1GKSzyE7IEPItTxCByw9x8FmnrCDexi9/cOUJOiI=" } }, { algod });
  await assert.rejects(wrong.check(), /not on/);
  const stranger = new AlgorandTrialEscrow({ ...cfg, arbiterKey: randomBytes(32).toString("hex") }, { algod });
  await algodPay(owner, stranger.arbiter, 500_000);
  await assert.rejects(stranger.check(), /arbiter is/);
});

test("TRIAL-12 the faucet: a new account gets 100 in one signature, once, until it is empty", async () => {
  const drip = async (who, change = (g) => g) => {
    const p = await api("/api/algorand/trial/faucet/prepare", { account: A(who) }, "nobody");
    if (p.status !== 200) return p;
    const trial = await api("/api/algorand/trial");
    const txns = page.checkTrialTxns(algosdk, p.txns, { action: "faucet", account: A(who), trial, genesisHash: cfg.network.genesisHash });
    return api("/api/algorand/trial/faucet/submit", { signed: change(txns).map((t) => Buffer.from(t.signTxn(who.sk)).toString("base64")) }, "nobody");
  };
  const [one, two, three, poor] = [await freshAccount(algod, 1_000_000), await freshAccount(algod, 1_000_000), await freshAccount(algod, 1_000_000), algosdk.generateAccount()];
  const got = await drip(one);
  assert.equal(got.status, 200, got.error);
  assert.equal(await units(one.addr.toString()), 100n * UNIT);
  assert.match((await drip(one)).error, /already holds 100/);
  await assert.rejects(faucet.call(one, "claim"), (e) => e.errorName === "HoldsEnough", "the contract refuses it too");
  assert.match((await drip(poor)).error, /TestNet ALGO first/);
  assert.equal((await drip(two)).status, 200);
  assert.match((await drip(three)).error, /empty/);
  await optInAsset(algod, three, assetId);
  await assert.rejects(faucet.call(three, "claim"), (e) => e.errorName === "Empty");
  await assert.rejects(faucet.call(one, "withdraw", [UNIT]), (e) => e.errorName === "NotOwner");
  await assert.rejects(faucet.call(one, "open"), (e) => e.errorName === "NotOwner");
  const before = await units(A(owner));
  await faucet.call(owner, "withdraw", [50n * UNIT]);
  assert.equal((await units(A(owner))) - before, 50n * UNIT);
});

test("TRIAL-10 one order at a time, and only for the wallets named", async () => {
  const o = await order();
  assert.equal((await api("/api/algorand/trial/orders", { title: "x", brief: "y", gigId: "gig-1" })).status, 409);
  assert.equal((await api("/api/algorand/trial/orders", { title: "x", brief: "y", gigId: "gig-1" }, "other")).status, 403);
  assert.equal((await api(`/api/algorand/trial/orders/${o.id}`, null, "nobody")).status, 401);
  const seen = await api("/api/algorand/trial", null, "other");
  assert.equal(seen.allowed, false);
  assert.deepEqual(seen.orders, []);
});

test("TRIAL-11 the owner hands the escrow to a new arbiter, once", async () => {
  const next = algosdk.generateAccount();
  const roles = { escrow, owner, arbiter: A(next), treasury: A(owner) };
  assert.deepEqual((await applyTrialRoles(roles)).map((x) => x.step), ["setArbiter", "setFee"]);
  assert.deepEqual(await applyTrialRoles(roles), []);
  assert.equal(await escrow.read(owner, "feeBps"), 250n);
  await assert.rejects(state.chain.check(), /arbiter is/);
});
