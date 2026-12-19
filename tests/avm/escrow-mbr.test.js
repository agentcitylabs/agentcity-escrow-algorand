// Storage deposits (box minimum balance) and the escrow's native liabilities.
//
// On the AVM the application's own Algo balance pays the minimum balance of
// every box a call creates, whoever sends the call. For the native-value track
// (token == address(0), amounts in microAlgos) that same balance also holds
// the clients' escrowed principal. These tests measure what happens when the
// storage reserve runs out. They are AVM-only: the EVM has no equivalent.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { algodClient, assertLabNetwork, freezeClock, freshAccount, fundAddress, latestTimestamp, LAB } from "../../packages/adapter-algorand/localnet.js";
import { LabApp, deployBudgetApp, accountAlgo, ZERO_ADDRESS } from "../../packages/adapter-algorand/app.js";
import { record, flush } from "../../packages/adapter-algorand/evidence.js";

const DAY = 86400;
const ETH = ZERO_ADDRESS;
// Which compiled escrow to test: C2 (layout only) or C2.1 (C2 + native reserve guard).
const ATTEMPT = process.env.ESCROW_ATTEMPT ?? "C2.2-escrow-arc4-depositor-storage";
const ESCROW_DIR = join(LAB, "build/avm", ATTEMPT);
const TRACK = ATTEMPT.split("-")[0];
// C2.2 takes the box deposits a deposit creates in msg.value; the harness quotes and pays them.
const AUTO_STORAGE = TRACK === "C2.2" ? ["deposit"] : [];
const TOKENS_DIR = join(LAB, "build/avm/FX-lab-tokens-arc4-evm-routes");

let algod, net, budgetAppId, owner, arbiter, treasury, client, payee, attacker, token;
const A = (a) => a.addr.toString();

before(async () => {
  algod = algodClient();
  net = await assertLabNetwork(algod);
  await freezeClock();
  [owner, arbiter, treasury, client, payee, attacker] = await Promise.all(
    Array.from({ length: 6 }, () => freshAccount(algod, 50_000_000)),
  );
  budgetAppId = await deployBudgetApp(algod, owner);
  token = await LabApp.deploy({ algod, dir: TOKENS_DIR, name: "LabToken", creator: owner, budgetAppId, fundMicroAlgos: 3_000_000 });
  await token.call(owner, "mint", [A(attacker), 1_000_000n]);
});
after(() => console.log(`evidence: ${flush(`escrow-mbr-avm-${TRACK}`)}`));

async function newEscrow(fund) {
  const e = await LabApp.deploy({
    algod,
    dir: ESCROW_DIR,
    name: "AgentcityProjectEscrow",
    autoStorage: AUTO_STORAGE,
    creator: owner,
    budgetAppId,
    fundMicroAlgos: fund,
    postInitArgs: [A(owner), A(arbiter), A(treasury), 250n],
  });
  await e.call(owner, "setToken", [ETH, true, 0n]);
  await e.call(owner, "setToken", [token.solidityAddress, true, 0n]);
  return e;
}

async function snapshot(escrow) {
  const acct = await accountAlgo(algod, escrow.escrowAddress);
  const heldNative = await escrow.read(owner, "held", [ETH]);
  const spendable = acct.amount - acct.minBalance;
  return { amount: acct.amount, minBalance: acct.minBalance, spendable, heldNative, shortfall: heldNative > spendable ? heldNative - spendable : 0n };
}

async function terms() {
  const now = await latestTimestamp(algod);
  return { acceptBy: BigInt(now + DAY), deliverBy: BigInt(now + 8 * DAY) };
}

test("AVM-05 after the owner sweeps native surplus, a native deal's own boxes are paid from escrowed principal", async () => {
  const escrow = await newEscrow(2_000_000);
  const s0 = await snapshot(escrow);
  // The owner's routine sweep: everything above what deals and credits are owed.
  const sweep = await escrow.call(owner, "recoverSurplus", [ETH, A(owner)]);
  const s1 = await snapshot(escrow);
  assert.equal(s1.spendable, 0n, "after the sweep the escrow has no storage reserve");

  const amount = 1_000_000n;
  const t = await terms();
  let dep;
  try {
    dep = await escrow.call(client, "deposit", [randomBytes(32), A(payee), ETH, amount, t.acceptBy, t.deliverBy], { payment: Number(amount) });
  } catch (e) {
    // C2.1: the reserve guard refuses the deposit instead of underfunding it.
    const s2 = await snapshot(escrow);
    assert.equal(e.errorName, "InsufficientReserve", e.message);
    assert.equal(s2.heldNative, 0n);
    assert.equal(s2.shortfall, 0n);
    // Restoring the reserve restores service: fund it, then the same deposit succeeds and stays covered.
    await fundAddress(algod, escrow.escrowAddress, 500_000);
    const ok = await escrow.call(client, "deposit", [randomBytes(32), A(payee), ETH, amount, t.acceptBy, t.deliverBy], { payment: Number(amount) });
    const s3 = await snapshot(escrow);
    assert.equal(s3.shortfall, 0n);
    record("AVM-05", "PASS", {
      track: `AVM_${TRACK}_NATIVE_ALGO`,
      network: net,
      appId: escrow.appId,
      txIds: [sweep.txId, ok.txId],
      expected: { invariant: "spendable balance >= held[native] after every call" },
      observed: { beforeSweep: s0, afterSweep: s1, depositWithoutReserve: e.errorName, afterRefusal: s2, afterTopUpAndDeposit: s3 },
      limitations: ["Liveness: with no reserve, storage-creating calls are refused until the escrow account is funded."],
    });
    return;
  }
  const id = Buffer.from(dep.returnValue);
  const s2 = await snapshot(escrow);

  await escrow.call(arbiter, "accept", [id]);
  let release;
  try {
    release = { ok: true, txId: (await escrow.call(arbiter, "release", [id])).txId };
  } catch (e) {
    release = { ok: false, error: e.errorName ?? e.message.slice(0, 200) };
  }
  const s3 = await snapshot(escrow);

  const withdrawals = {};
  for (const [label, who] of [["payee", payee], ["treasury", treasury]]) {
    try {
      const owed = await escrow.read(owner, "credits", [A(who), ETH]);
      if (owed === 0n) continue;
      const r = await escrow.call(who, "withdraw", [ETH]);
      withdrawals[label] = { owed, ok: true, txId: r.txId };
    } catch (e) {
      withdrawals[label] = { ok: false, error: e.errorName ?? e.message.slice(0, 240) };
    }
  }
  const s4 = await snapshot(escrow);

  const violated = s2.shortfall > 0n;
  record("AVM-05", violated ? "FAIL" : "PASS", {
    track: `AVM_${TRACK}_NATIVE_ALGO`,
    network: net,
    appId: escrow.appId,
    txIds: [sweep.txId, dep.txId],
    expected: { invariant: "spendable balance >= held[native] after every call" },
    observed: { beforeSweep: s0, afterSweep: s1, afterDeposit: s2, release, afterRelease: s3, withdrawals, afterWithdrawals: s4 },
    limitations: [
      "Requires the owner to sweep native surplus (or the reserve to be exhausted some other way) first.",
      "Anyone can restore solvency by paying the escrow account; nothing enforces it.",
    ],
  });
  // This test records the observed behaviour; the invariant result is in the evidence record.
  assert.ok(true);
});

test("AVM-06 who pays the box deposits of dust token deals: the escrow (C2, C2.1) or the depositor (C2.2)", async () => {
  const escrow = await newEscrow(2_000_000);
  const before = await snapshot(escrow);
  const t = await terms();
  const rounds = 3;
  const txIds = [];
  let fees = 0;
  let storagePaid = 0;
  for (let i = 0; i < rounds; i++) {
    await token.call(attacker, "approve", [escrow.solidityAddress, 1n]);
    const r = await escrow.call(attacker, "deposit", [randomBytes(32), A(payee), token.solidityAddress, 1n, t.acceptBy, t.deliverBy]);
    fees += r.fees;
    storagePaid += r.storagePaid;
    const id = Buffer.from(r.returnValue);
    const c = await escrow.call(attacker, "cancel", [id]);
    const w = await escrow.call(attacker, "withdraw", [token.solidityAddress]);
    fees += c.fees + w.fees;
    txIds.push(r.txId);
  }
  const afterAll = await snapshot(escrow);
  const locked = afterAll.minBalance - before.minBalance;
  // What the escrow itself lost: its spendable balance (no native deals here, so held[native] is 0).
  const escrowPaid = before.spendable - afterAll.spendable;
  record("AVM-06", escrowPaid > 0n ? "FINDING" : "PASS", {
    track: `AVM_${TRACK}_APP_TOKEN`,
    network: net,
    appId: escrow.appId,
    txIds,
    observed: {
      dealsOpenedAndCancelled: rounds,
      tokenUnitsAtRisk: rounds, // each deal 1 unit, all withdrawn back
      attackerFeesMicroAlgos: fees,
      escrowMinBalanceIncreaseMicroAlgos: locked,
      perDealLockedMicroAlgos: locked / BigInt(rounds),
      paidByDepositorMicroAlgos: storagePaid,
      paidByEscrowMicroAlgos: escrowPaid,
    },
    limitations: [
      "A deal record is never deleted (its status only changes), so its box deposit stays locked for good, as storage does on the EVM; on C2.2 the depositor paid for it.",
      "On C2.2 a box the depositor paid for and a later call deletes (held[token] back to 0) returns its minimum balance to the escrow, not to the depositor; it becomes surplus.",
    ],
  });
  assert.ok(locked > 0n);
  if (TRACK === "C2.2") {
    // The depositor pays for every box the deposit creates, including ones a later
    // call gives back (held[token] returning to 0 deletes its page): that minimum
    // balance returns to the escrow as surplus, so the escrow ends up ahead.
    assert.ok(escrowPaid <= 0n, "on C2.2 the escrow pays nothing for deposit storage");
    assert.ok(BigInt(storagePaid) >= locked);
  }
});

test("AVM-05b C2.1+: a release whose credit boxes would eat escrowed principal is refused, and succeeds once the reserve is restored", { skip: TRACK === "C2" && "needs the C2.1 reserve guard" }, async () => {
  const escrow = await newEscrow(2_000_000);
  const amount = 1_000_000n;
  const t = await terms();
  const dep = await escrow.call(client, "deposit", [randomBytes(32), A(payee), ETH, amount, t.acceptBy, t.deliverBy], { payment: Number(amount) });
  const id = Buffer.from(dep.returnValue);
  await escrow.call(arbiter, "accept", [id]);
  // The owner's routine sweep with a deal open: the F1 scenario. Afterwards spendable == held[native] exactly,
  // so nothing is left to pay the credit boxes that release creates.
  const sweep = await escrow.call(owner, "recoverSurplus", [ETH, A(owner)]);
  const afterDeposit = await snapshot(escrow);
  assert.equal(afterDeposit.shortfall, 0n);
  assert.equal(afterDeposit.spendable, afterDeposit.heldNative);

  let refused;
  try {
    await escrow.call(arbiter, "release", [id]);
  } catch (e) {
    refused = e.errorName ?? e.message.slice(0, 200);
  }
  assert.equal(refused, "InsufficientReserve");
  const afterRefusal = await snapshot(escrow);
  assert.equal(afterRefusal.shortfall, 0n);

  await fundAddress(algod, escrow.escrowAddress, 200_000);
  const rel = await escrow.call(arbiter, "release", [id]);
  const afterRelease = await snapshot(escrow);
  assert.equal(afterRelease.shortfall, 0n);
  const withdrawals = {};
  for (const [label, who] of [["payee", payee], ["treasury", treasury]]) {
    const owed = await escrow.read(owner, "credits", [A(who), ETH]);
    const before = (await accountAlgo(algod, A(who))).amount;
    const r = await escrow.call(who, "withdraw", [ETH]);
    const after = (await accountAlgo(algod, A(who))).amount;
    withdrawals[label] = { owed, txId: r.txId, netReceived: after - before + BigInt(r.fees) };
    assert.equal(withdrawals[label].netReceived, owed);
  }
  const afterWithdrawals = await snapshot(escrow);
  assert.equal(afterWithdrawals.heldNative, 0n);
  record("AVM-05b", "PASS", {
    track: `AVM_${TRACK}_NATIVE_ALGO`,
    network: net,
    appId: escrow.appId,
    txIds: [dep.txId, sweep.txId, rel.txId, withdrawals.payee.txId, withdrawals.treasury.txId],
    expected: { invariant: "spendable balance >= held[native] after every call; payee and treasury withdrawals succeed" },
    observed: { afterDepositAndSweep: afterDeposit, releaseWithoutReserve: refused, afterRefusal, afterRelease, withdrawals, afterWithdrawals },
    limitations: ["netReceived adds back the sender's own transaction fees; protocol rewards on LocalNet are 0 for these fresh accounts within one round range."],
  });
});

test("AVM-07 cross-track: with a native deal open and no reserve, a token deposit's boxes are paid from native principal", async () => {
  const escrow = await newEscrow(2_000_000);
  const amount = 1_000_000n;
  const t = await terms();
  const nat = await escrow.call(client, "deposit", [randomBytes(32), A(payee), ETH, amount, t.acceptBy, t.deliverBy], { payment: Number(amount) });
  const sweep = await escrow.call(owner, "recoverSurplus", [ETH, A(owner)]);
  const afterSweep = await snapshot(escrow);
  assert.equal(afterSweep.spendable, afterSweep.heldNative, "the sweep leaves exactly the native liabilities");

  // A different client opens a token deal: none of its own money is native, yet its boxes need Algo.
  await token.call(attacker, "approve", [escrow.solidityAddress, 10n]);
  let tokenDeposit;
  try {
    const r = await escrow.call(attacker, "deposit", [randomBytes(32), A(payee), token.solidityAddress, 10n, t.acceptBy, t.deliverBy]);
    tokenDeposit = { ok: true, txId: r.txId };
  } catch (e) {
    tokenDeposit = { ok: false, error: e.errorName ?? e.message.slice(0, 200) };
  }
  const afterTokenDeposit = await snapshot(escrow);
  const violated = afterTokenDeposit.shortfall > 0n;
  if (TRACK === "C2.1") {
    assert.equal(tokenDeposit.error, "InsufficientReserve");
    assert.equal(afterTokenDeposit.shortfall, 0n);
  }
  record("AVM-07", violated ? "FAIL" : "PASS", {
    track: `AVM_${TRACK}_NATIVE_ALGO`,
    network: net,
    appId: escrow.appId,
    txIds: [nat.txId, sweep.txId, ...(tokenDeposit.txId ? [tokenDeposit.txId] : [])],
    expected: { invariant: "spendable balance >= held[native] after every call, whichever track the call is on" },
    observed: { afterSweep, tokenDeposit, afterTokenDeposit },
    limitations: ["Requires the owner to sweep native surplus while a native deal is open."],
  });
  assert.ok(true);
});
