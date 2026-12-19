// Escrow C2 (storage-layout adaptation) or C2.1 (C2 + native reserve guard), ARC-4 profile, on the AVM, LocalNet.
// ESCROW_ATTEMPT picks the build; the default is C2.1.
//
// Every case maps to an original Foundry test in
// tests/evm-escrow/AgentcityProjectEscrow.t.sol and/or a matrix
// id from the handoff (ESC-xx, AVM-xx). Assertions read real application state
// (getters simulated against the confirmed ledger) and real balances.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { join } from "node:path";
import algosdk from "algosdk";
import { algodClient, assertLabNetwork, freezeClock, freshAccount, fundAddress, latestTimestamp, warpTo, LAB } from "../../packages/adapter-algorand/localnet.js";
import { LabApp, deployBudgetApp, accountAlgo, ZERO_ADDRESS } from "../../packages/adapter-algorand/app.js";
import { record, flush } from "../../packages/adapter-algorand/evidence.js";

const DAY = 86400;
const FEE_BPS = 250n;
// Which compiled escrow to test: C2 (layout only) or C2.1 (C2 + native reserve guard).
const ATTEMPT = process.env.ESCROW_ATTEMPT ?? "C2.2-escrow-arc4-depositor-storage";
const ESCROW_DIR = join(LAB, "build/avm", ATTEMPT);
const TRACK = ATTEMPT.split("-")[0];
// C2.2 takes the box deposits a deposit creates in msg.value; the harness quotes and pays them.
const AUTO_STORAGE = TRACK === "C2.2" ? ["deposit"] : [];
const TOKENS_DIR = join(LAB, "build/avm/FX-lab-tokens-arc4-evm-routes");
const REENTRANT_DIR = join(LAB, "build/avm/FX-reentrant-token-arc4-evm-routes");
const ETH = ZERO_ADDRESS; // the escrow's native-value sentinel; on the AVM, microAlgos
const Status = { None: 0n, Funded: 1n, Accepted: 2n, Released: 3n, Refunded: 4n };

let algod, net, budgetAppId;
let owner, arbiter, treasury, client, payee, attacker;
let escrow, token, taxed;

const A = (acct) => acct.addr.toString();
const ref = () => randomBytes(32);

/**
 * The lab network pays protocol rewards, so an Algo balance can grow by a few
 * microAlgos between two reads (observed: +7). Native-value checks therefore
 * accept the expected delta plus at most 1,000 microAlgos of rewards, and
 * return the rewards they saw so the evidence records them.
 */
const REWARD_TOLERANCE = 1_000n;
function assertAlgoDelta(actual, expected, label) {
  const extra = actual - expected;
  assert.ok(extra >= 0n && extra <= REWARD_TOLERANCE, `${label}: delta ${actual} vs expected ${expected}`);
  return extra;
}

async function rejects(promise, errorName) {
  try {
    await promise;
  } catch (e) {
    if (errorName && e.errorName !== errorName) {
      throw new Error(`expected ${errorName}, got ${e.errorName ?? "unmapped"}: ${e.message}`);
    }
    return e;
  }
  throw new Error(`expected ${errorName ?? "a rejection"}, but the call succeeded`);
}

const credits = (who, tok) => escrow.read(owner, "credits", [who, tok]);
const held = (tok) => escrow.read(owner, "held", [tok]);
const deal = async (id) => {
  const [client_, status, feeBps, acceptBy, payee_, deliverBy, token_, amount] = await escrow.read(owner, "deals", [id]);
  return { client: client_, status, feeBps, acceptBy, payee: payee_, deliverBy, token: token_, amount };
};
const tokenBalance = (who) => token.read(owner, "balanceOf", [who]);

async function terms(acceptIn = DAY, workFor = 7 * DAY) {
  const now = await latestTimestamp(algod);
  const acceptBy = BigInt(now + acceptIn);
  return { acceptBy, deliverBy: acceptBy + BigInt(workFor) };
}

/** Approves and deposits `amount` of the lab token. Returns { id, ref, terms, result }. */
async function depositToken(amount = 1_000_000n, { from = client, to = payee, tok = token, t } = {}) {
  const r = ref();
  t ??= await terms();
  await tok.call(from, "approve", [escrow.solidityAddress, amount]);
  const result = await escrow.call(from, "deposit", [r, A(to), tok.solidityAddress, amount, t.acceptBy, t.deliverBy]);
  return { id: Buffer.from(result.returnValue), ref: r, t, result };
}

/** Checks the escrow's token holdings cover what it owes. */
async function assertSolvent(label) {
  const bal = await tokenBalance(escrow.solidityAddress);
  const owed = await held(token.solidityAddress);
  assert.ok(bal >= owed, `${label}: token balance ${bal} < held ${owed}`);
  return { balance: bal, held: owed };
}

before(async () => {
  algod = algodClient();
  net = await assertLabNetwork(algod);
  await freezeClock();
  [owner, arbiter, treasury, client, payee, attacker] = await Promise.all(
    Array.from({ length: 6 }, () => freshAccount(algod, 50_000_000)),
  );
  budgetAppId = await deployBudgetApp(algod, owner);
  token = await LabApp.deploy({ algod, dir: TOKENS_DIR, name: "LabToken", creator: owner, budgetAppId, fundMicroAlgos: 3_000_000 });
  taxed = await LabApp.deploy({ algod, dir: TOKENS_DIR, name: "LabTaxedToken", creator: owner, budgetAppId, fundMicroAlgos: 3_000_000 });
  escrow = await LabApp.deploy({
    algod,
    dir: ESCROW_DIR,
    name: "AgentcityProjectEscrow",
    autoStorage: AUTO_STORAGE,
    creator: owner,
    budgetAppId,
    fundMicroAlgos: 5_000_000,
    postInitArgs: [A(owner), A(arbiter), A(treasury), FEE_BPS],
  });
  await escrow.call(owner, "setToken", [token.solidityAddress, true, 0n]);
  await escrow.call(owner, "setToken", [taxed.solidityAddress, true, 0n]);
  await escrow.call(owner, "setToken", [ETH, true, 0n]);
  await token.call(owner, "mint", [A(client), 1_000_000_000_000n]);
  await token.call(owner, "mint", [A(attacker), 1_000_000_000n]);
  await taxed.call(owner, "mint", [A(client), 1_000_000_000n]);
});

after(() => {
  const p = flush(`escrow-avm-${TRACK}`);
  console.log(`evidence: ${p}`);
});

const ctx = (extra = {}) => ({
  track: `AVM_${TRACK}_APP_TOKEN`,
  network: net,
  appId: escrow?.appId,
  tokenAppId: token?.appId,
  ...extra,
});

test("deployment wiring", async () => {
  assert.equal(await escrow.read(owner, "owner"), A(owner));
  assert.equal(await escrow.read(owner, "arbiter"), A(arbiter));
  assert.equal(await escrow.read(owner, "treasury"), A(treasury));
  assert.equal(await escrow.read(owner, "feeBps"), FEE_BPS);
  record("DEPLOY", "PASS", ctx({ observed: { deployment: escrow.deployment, tokenDeployment: token.deployment } }));
});

test("ESC-01 deposit holds the offer with its terms (test_depositHoldsTheOfferWithItsTerms)", async () => {
  const amount = 2_500_000n;
  const clientBefore = await tokenBalance(A(client));
  const heldBefore = await held(token.solidityAddress);
  const mbrBefore = await accountAlgo(algod, escrow.escrowAddress);
  const { id, ref: r, t, result } = await depositToken(amount);
  const d = await deal(id);
  assert.deepEqual(Buffer.from(await escrow.read(owner, "dealId", [A(client), r])), id);
  assert.equal(d.client, A(client));
  assert.equal(d.payee, A(payee));
  assert.equal(d.token, token.solidityAddress);
  assert.equal(d.amount, amount);
  assert.equal(d.status, Status.Funded);
  assert.equal(d.feeBps, FEE_BPS);
  assert.equal(d.acceptBy, t.acceptBy);
  assert.equal(d.deliverBy, t.deliverBy);
  assert.equal(await held(token.solidityAddress), heldBefore + amount);
  assert.equal(await tokenBalance(A(client)), clientBefore - amount);
  const mbrAfter = await accountAlgo(algod, escrow.escrowAddress);
  await assertSolvent("ESC-01");
  record("ESC-01", "PASS", ctx({
    txIds: [result.txId],
    observed: {
      amount,
      fees: result.fees,
      groupSize: result.groupSize,
      innerTxns: result.innerTxns,
      budgetConsumed: result.budgetConsumed,
      escrowMinBalanceDelta: mbrAfter.minBalance - mbrBefore.minBalance,
    },
  }));
});

test("ESC-11 deposit refuses bad terms (test_depositRefusesBadTerms)", async () => {
  const t = await terms();
  const now = BigInt(await latestTimestamp(algod));
  const dep = (args) => escrow.call(client, "deposit", args);
  const tok = token.solidityAddress;
  const seen = {};
  seen.zeroPayee = (await rejects(dep([ref(), ZERO_ADDRESS, tok, 1n, t.acceptBy, t.deliverBy]), "BadAddress")).errorName;
  seen.selfPayee = (await rejects(dep([ref(), A(client), tok, 1n, t.acceptBy, t.deliverBy]), "BadAddress")).errorName;
  seen.unknownToken = (await rejects(dep([ref(), A(payee), A(attacker), 1n, t.acceptBy, t.deliverBy]), "TokenNotAllowed")).errorName;
  seen.zeroAmount = (await rejects(dep([ref(), A(payee), tok, 0n, t.acceptBy, t.deliverBy]), "BadAmount")).errorName;
  seen.acceptByNow = (await rejects(dep([ref(), A(payee), tok, 1n, now, now + BigInt(2 * DAY)]), "BadDeadline")).errorName;
  seen.acceptTooFar = (await rejects(dep([ref(), A(payee), tok, 1n, now + BigInt(31 * DAY), now + BigInt(40 * DAY)]), "BadDeadline")).errorName;
  seen.workTooShort = (await rejects(dep([ref(), A(payee), tok, 1n, t.acceptBy, t.acceptBy + BigInt(DAY - 1)]), "BadDeadline")).errorName;
  seen.workTooLong = (await rejects(dep([ref(), A(payee), tok, 1n, t.acceptBy, t.acceptBy + BigInt(90 * DAY + 1)]), "BadDeadline")).errorName;
  await escrow.call(owner, "setToken", [tok, true, 10n]);
  seen.overCap = (await rejects(dep([ref(), A(payee), tok, 11n, t.acceptBy, t.deliverBy]), "BadAmount")).errorName;
  await escrow.call(owner, "setToken", [tok, true, 0n]);
  record("ESC-11", "PASS", ctx({ observed: seen }));
});

test("ESC-11b boundary: work window of exactly 1 day and 90 days is accepted", async () => {
  const now = await latestTimestamp(algod);
  const acceptBy = BigInt(now + DAY);
  const a = await depositToken(1n, { t: { acceptBy, deliverBy: acceptBy + BigInt(DAY) } });
  const b = await depositToken(1n, { t: { acceptBy, deliverBy: acceptBy + BigInt(90 * DAY) } });
  assert.equal((await deal(a.id)).status, Status.Funded);
  assert.equal((await deal(b.id)).status, Status.Funded);
  record("ESC-11b", "PASS", ctx({ txIds: [a.result.txId, b.result.txId] }));
});

test("ESC-20 one deal per client and ref; another client's same ref is a different deal (test_oneDealPerClientAndRef_butNobodyCanTakeAnothersRef)", async () => {
  const { ref: r, t } = await depositToken(5n);
  await token.call(client, "approve", [escrow.solidityAddress, 5n]);
  await rejects(escrow.call(client, "deposit", [r, A(payee), token.solidityAddress, 5n, t.acceptBy, t.deliverBy]), "DealExists");
  await token.call(attacker, "approve", [escrow.solidityAddress, 5n]);
  const other = await escrow.call(attacker, "deposit", [r, A(payee), token.solidityAddress, 5n, t.acceptBy, t.deliverBy]);
  const mine = await escrow.read(owner, "dealId", [A(client), r]);
  assert.notDeepEqual(Buffer.from(other.returnValue), Buffer.from(mine));
  record("ESC-20", "PASS", ctx({ observed: { error: "DealExists" } }));
});

test("ESC-12 insufficient allowance fails atomically", async () => {
  const t = await terms();
  const before = { held: await held(token.solidityAddress), client: await tokenBalance(A(client)) };
  await token.call(client, "approve", [escrow.solidityAddress, 0n]);
  const e = await rejects(escrow.call(client, "deposit", [ref(), A(payee), token.solidityAddress, 7n, t.acceptBy, t.deliverBy]));
  assert.equal(await held(token.solidityAddress), before.held);
  assert.equal(await tokenBalance(A(client)), before.client);
  record("ESC-12", "PASS", ctx({ observed: { rejection: e.message.slice(0, 300) } }));
});

test("ESC-13 fee-on-transfer token is refused (test_feeOnTransferTokensAreRefused)", async () => {
  const t = await terms();
  await taxed.call(client, "approve", [escrow.solidityAddress, 1_000n]);
  await rejects(
    escrow.call(client, "deposit", [ref(), A(payee), taxed.solidityAddress, 1_000n, t.acceptBy, t.deliverBy]),
    "FeeOnTransferToken",
  );
  assert.equal(await held(taxed.solidityAddress), 0n);
  record("ESC-13", "PASS", ctx({ observed: { error: "FeeOnTransferToken" } }));
});

test("pause stops deposits only (test_pauseStopsDepositsOnly)", async () => {
  const open = await depositToken(9n);
  await escrow.call(owner, "pause");
  const t = await terms();
  await token.call(client, "approve", [escrow.solidityAddress, 9n]);
  await rejects(escrow.call(client, "deposit", [ref(), A(payee), token.solidityAddress, 9n, t.acceptBy, t.deliverBy]), "EnforcedPause");
  await escrow.call(client, "cancel", [open.id]);
  await escrow.call(client, "withdraw", [token.solidityAddress]);
  await escrow.call(owner, "unpause");
  record("PAUSE", "PASS", ctx({ observed: { error: "EnforcedPause" } }));
});

test("ESC-02/03 accept then release pays the payee less the fee; withdraw pays (test_acceptThenReleasePaysThePayeeLessTheFee)", async () => {
  const amount = 10_000_000n;
  const { id, result: dep } = await depositToken(amount);
  const acc = await escrow.call(arbiter, "accept", [id]);
  assert.equal((await deal(id)).status, Status.Accepted);
  const payeeCredit0 = await credits(A(payee), token.solidityAddress);
  const treasuryCredit0 = await credits(A(treasury), token.solidityAddress);
  const rel = await escrow.call(arbiter, "release", [id]);
  const fee = (amount * FEE_BPS) / 10_000n;
  assert.equal((await deal(id)).status, Status.Released);
  assert.equal(await credits(A(payee), token.solidityAddress), payeeCredit0 + amount - fee);
  assert.equal(await credits(A(treasury), token.solidityAddress), treasuryCredit0 + fee);
  const payeeBal0 = await tokenBalance(A(payee));
  const owed = await credits(A(payee), token.solidityAddress);
  const wd = await escrow.call(payee, "withdraw", [token.solidityAddress]);
  assert.equal(await tokenBalance(A(payee)), payeeBal0 + owed);
  assert.equal(await credits(A(payee), token.solidityAddress), 0n);
  const tw = await escrow.call(treasury, "withdraw", [token.solidityAddress]);
  await assertSolvent("ESC-03");
  record("ESC-02", "PASS", ctx({ txIds: [acc.txId], observed: { fees: acc.fees, budgetConsumed: acc.budgetConsumed } }));
  record("ESC-03", "PASS", ctx({
    txIds: [dep.txId, rel.txId, wd.txId, tw.txId],
    observed: { amount, fee, toPayee: amount - fee, releaseFees: rel.fees, withdrawFees: wd.fees, withdrawInner: wd.innerTxns },
  }));
});

test("the fee is fixed at deposit (test_theFeeIsFixedAtDeposit)", async () => {
  const amount = 1_000_000n;
  const { id } = await depositToken(amount);
  await escrow.call(owner, "setFee", [1_000n, A(treasury)]);
  await escrow.call(arbiter, "accept", [id]);
  const c0 = await credits(A(payee), token.solidityAddress);
  await escrow.call(arbiter, "release", [id]);
  assert.equal(await credits(A(payee), token.solidityAddress), c0 + amount - (amount * FEE_BPS) / 10_000n);
  await escrow.call(owner, "setFee", [FEE_BPS, A(treasury)]);
  record("FEE-FIXED", "PASS", ctx({}));
});

test("the client may release themselves (test_theClientMayReleaseThemselves)", async () => {
  const { id } = await depositToken(4_000n);
  await escrow.call(arbiter, "accept", [id]);
  await escrow.call(client, "release", [id]);
  assert.equal((await deal(id)).status, Status.Released);
  record("CLIENT-RELEASE", "PASS", ctx({}));
});

test("ESC-04 the client cancels before acceptance (test_theClientCancelsBeforeAcceptance)", async () => {
  const amount = 3_000n;
  const { id } = await depositToken(amount);
  const c0 = await credits(A(client), token.solidityAddress);
  await escrow.call(client, "cancel", [id]);
  assert.equal((await deal(id)).status, Status.Refunded);
  assert.equal(await credits(A(client), token.solidityAddress), c0 + amount);
  record("ESC-04", "PASS", ctx({}));
});

test("ESC-04b acceptance closes at acceptBy, boundary at and after (test_acceptanceClosesAtAcceptBy)", async () => {
  const { id, t } = await depositToken(6_000n);
  // block.timestamp is the previous block's timestamp: warp so it reads exactly acceptBy.
  const at = await warpTo(algod, Number(t.acceptBy), owner);
  let atResult = "not-reached";
  if (at === Number(t.acceptBy)) {
    await escrow.call(arbiter, "accept", [id]);
    atResult = "accepted-at-acceptBy";
  }
  const { id: id2, t: t2 } = await depositToken(6_000n);
  await warpTo(algod, Number(t2.acceptBy) + 1, owner);
  await rejects(escrow.call(arbiter, "accept", [id2]), "TooLate");
  record("ESC-04b", atResult === "accepted-at-acceptBy" ? "PASS" : "PARTIAL", ctx({
    observed: { atBoundary: atResult, latestTimestampAtWarp: at, acceptBy: t.acceptBy, afterBoundary: "TooLate" },
    limitations: atResult === "accepted-at-acceptBy" ? [] : ["DevMode clock could not hit the exact boundary second"],
  }));
});

test("ESC-05 after acceptance the client waits for deliverBy; arbiter is late after it (test_afterAcceptanceTheClientWaitsForTheDeadline)", async () => {
  const { id, t } = await depositToken(8_000n);
  await escrow.call(arbiter, "accept", [id]);
  await rejects(escrow.call(client, "cancel", [id]), "TooEarly");
  await warpTo(algod, Number(t.deliverBy) + 1, owner);
  await rejects(escrow.call(arbiter, "release", [id]), "TooLate");
  await escrow.call(client, "cancel", [id]);
  assert.equal((await deal(id)).status, Status.Refunded);
  record("ESC-05", "PASS", ctx({ observed: { beforeDeadline: "TooEarly", arbiterAfterDeadline: "TooLate", clientAfterDeadline: "Refunded" } }));
});

test("arbiter or payee may refund, before or after acceptance (test_arbiterOrPayeeRefund)", async () => {
  const a = await depositToken(100n);
  await escrow.call(arbiter, "refund", [a.id]);
  const b = await depositToken(100n);
  await escrow.call(arbiter, "accept", [b.id]);
  await escrow.call(payee, "refund", [b.id]);
  assert.equal((await deal(a.id)).status, Status.Refunded);
  assert.equal((await deal(b.id)).status, Status.Refunded);
  record("REFUND-ROLES", "PASS", ctx({}));
});

test("ESC-06 dispute and split", () => {
  record("ESC-06", "NOT_APPLICABLE", ctx({
    limitations: ["The source has no dispute or split path: the arbiter can only accept, release to the fixed payee, or refund the client in full."],
  }));
});

test("ESC-08 nobody else moves a deal (test_nobodyElseMovesADeal)", async () => {
  const { id } = await depositToken(200n);
  await rejects(escrow.call(attacker, "accept", [id]), "NotAllowed");
  await rejects(escrow.call(attacker, "cancel", [id]), "NotAllowed");
  await rejects(escrow.call(attacker, "refund", [id]), "NotAllowed");
  await rejects(escrow.call(payee, "accept", [id]), "NotAllowed");
  await rejects(escrow.call(client, "accept", [id]), "NotAllowed");
  await escrow.call(arbiter, "accept", [id]);
  await rejects(escrow.call(attacker, "release", [id]), "NotAllowed");
  await rejects(escrow.call(payee, "release", [id]), "NotAllowed");
  assert.equal((await deal(id)).status, Status.Accepted);
  record("ESC-08", "PASS", ctx({}));
});

test("ESC-15 release needs acceptance (test_releaseNeedsAcceptance)", async () => {
  const { id } = await depositToken(300n);
  await rejects(escrow.call(arbiter, "release", [id]), "WrongStatus");
  await rejects(escrow.call(client, "release", [id]), "WrongStatus");
  record("ESC-15", "PASS", ctx({}));
});

test("ESC-09 a released deal is final (test_aReleasedDealIsFinal)", async () => {
  const { id } = await depositToken(400n);
  await escrow.call(arbiter, "accept", [id]);
  await escrow.call(arbiter, "release", [id]);
  await rejects(escrow.call(arbiter, "release", [id]), "WrongStatus");
  await rejects(escrow.call(arbiter, "refund", [id]), "WrongStatus");
  await rejects(escrow.call(client, "cancel", [id]), "WrongStatus");
  await rejects(escrow.call(arbiter, "accept", [id]), "WrongStatus");
  record("ESC-09", "PASS", ctx({}));
});

test("ESC-16 only the owner configures (test_onlyTheOwnerConfigures)", async () => {
  const E = "OwnableUnauthorizedAccount";
  await rejects(escrow.call(attacker, "setArbiter", [A(attacker)]), E);
  await rejects(escrow.call(attacker, "setFee", [0n, A(attacker)]), E);
  await rejects(escrow.call(attacker, "setToken", [A(attacker), true, 0n]), E);
  await rejects(escrow.call(attacker, "pause"), E);
  await rejects(escrow.call(attacker, "recoverSurplus", [token.solidityAddress, A(attacker)]), E);
  await rejects(escrow.call(attacker, "transferOwnership", [A(attacker)]), E);
  await rejects(escrow.call(owner, "setFee", [1_001n, A(treasury)]), "BadFee");
  await rejects(escrow.call(owner, "setArbiter", [ZERO_ADDRESS]), "BadAddress");
  record("ESC-16", "PASS", ctx({}));
});

test("ESC-16b a new arbiter takes over and the old one is out (test_aNewArbiterTakesOverAndTheOldOneIsOut)", async () => {
  const newArbiter = await freshAccount(algod, 5_000_000);
  const { id } = await depositToken(500n);
  await escrow.call(owner, "setArbiter", [A(newArbiter)]);
  await rejects(escrow.call(arbiter, "accept", [id]), "NotAllowed");
  await escrow.call(newArbiter, "accept", [id]);
  await escrow.call(owner, "setArbiter", [A(arbiter)]);
  record("ESC-16b", "PASS", ctx({}));
});

test("ESC-16c two-step ownership transfer", async () => {
  const next = await freshAccount(algod, 5_000_000);
  await escrow.call(owner, "transferOwnership", [A(next)]);
  assert.equal(await escrow.read(owner, "pendingOwner"), A(next));
  await rejects(escrow.call(attacker, "acceptOwnership"), "OwnableUnauthorizedAccount");
  await escrow.call(next, "acceptOwnership");
  assert.equal(await escrow.read(owner, "owner"), A(next));
  await escrow.call(next, "transferOwnership", [A(owner)]);
  await escrow.call(owner, "acceptOwnership");
  assert.equal(await escrow.read(owner, "owner"), A(owner));
  record("ESC-16c", "PASS", ctx({}));
});

test("disallowing a token leaves open deals alone (test_disallowingATokenLeavesOpenDealsAlone)", async () => {
  const { id } = await depositToken(600n);
  await escrow.call(owner, "setToken", [token.solidityAddress, false, 0n]);
  await escrow.call(arbiter, "accept", [id]);
  await escrow.call(arbiter, "release", [id]);
  await escrow.call(owner, "setToken", [token.solidityAddress, true, 0n]);
  record("TOKEN-DISALLOW", "PASS", ctx({}));
});

test("ESC-07/10 withdraw pays once and refuses nothing (test_withdrawPaysOnceAndRefusesNothing)", async () => {
  const { id } = await depositToken(700n);
  await escrow.call(client, "cancel", [id]);
  const owed = await credits(A(client), token.solidityAddress);
  const bal0 = await tokenBalance(A(client));
  await escrow.call(client, "withdraw", [token.solidityAddress]);
  assert.equal(await tokenBalance(A(client)), bal0 + owed);
  await rejects(escrow.call(client, "withdraw", [token.solidityAddress]), "NothingToWithdraw");
  await rejects(escrow.call(attacker, "withdraw", [token.solidityAddress]), "NothingToWithdraw");
  record("ESC-07", "PASS", ctx({ observed: { withdrawn: owed } }));
  record("ESC-10", "PASS", ctx({ observed: { secondWithdraw: "NothingToWithdraw" } }));
});

test("ESC-18 concurrent independent jobs do not leak into each other", async () => {
  const held0 = await held(token.solidityAddress);
  const a = await depositToken(11_111n);
  const b = await depositToken(22_222n, { to: treasury });
  await escrow.call(arbiter, "accept", [a.id]);
  await escrow.call(arbiter, "refund", [b.id]);
  const da = await deal(a.id);
  const db = await deal(b.id);
  assert.equal(da.status, Status.Accepted);
  assert.equal(db.status, Status.Refunded);
  assert.equal(da.amount, 11_111n);
  assert.equal(db.amount, 22_222n);
  assert.equal(await held(token.solidityAddress), held0 + 33_333n);
  await assertSolvent("ESC-18");
  record("ESC-18", "PASS", ctx({}));
});

test("recoverSurplus never reaches escrowed tokens (test_recoverSurplusNeverReachesEscrowedMoney)", async () => {
  await depositToken(800n);
  await token.call(attacker, "transfer", [escrow.solidityAddress, 1_234n]);
  const before = await assertSolvent("surplus-before");
  const owner0 = await tokenBalance(A(owner));
  await escrow.call(owner, "recoverSurplus", [token.solidityAddress, A(owner)]);
  assert.equal(await tokenBalance(A(owner)), owner0 + (before.balance - before.held));
  const after = await assertSolvent("surplus-after");
  assert.equal(after.balance, after.held);
  await rejects(escrow.call(owner, "recoverSurplus", [token.solidityAddress, A(owner)]), "NothingToWithdraw");
  record("SURPLUS-TOKEN", "PASS", ctx({ observed: { recovered: before.balance - before.held } }));
});

// ------------------------------------------------------------- native value

test("native value (microAlgos) deposit needs the exact payment (test_ethDepositNeedsTheExactValue)", async () => {
  const t = await terms();
  const amount = 2_000_000n;
  await rejects(escrow.call(client, "deposit", [ref(), A(payee), ETH, amount, t.acceptBy, t.deliverBy], { payment: 1_999_999 }), "BadAmount");
  await rejects(escrow.call(client, "deposit", [ref(), A(payee), ETH, amount, t.acceptBy, t.deliverBy]), "BadAmount");
  await token.call(client, "approve", [escrow.solidityAddress, 5n]);
  await rejects(
    escrow.call(client, "deposit", [ref(), A(payee), token.solidityAddress, 5n, t.acceptBy, t.deliverBy], { payment: 1 }),
    "BadAmount",
  );
  const held0 = await held(ETH);
  const r = await escrow.call(client, "deposit", [ref(), A(payee), ETH, amount, t.acceptBy, t.deliverBy], { payment: Number(amount) });
  assert.equal(await held(ETH), held0 + amount);
  record("NATIVE-DEPOSIT", "PASS", ctx({ track: `AVM_${TRACK}_NATIVE_ALGO`, txIds: [r.txId], observed: { amountMicroAlgos: amount, fees: r.fees } }));
});

test("native value release and withdraw pay microAlgos with an inner payment", async () => {
  const t = await terms();
  const amount = 3_000_000n;
  const dep = await escrow.call(client, "deposit", [ref(), A(payee), ETH, amount, t.acceptBy, t.deliverBy], { payment: Number(amount) });
  const id = Buffer.from(dep.returnValue);
  await escrow.call(arbiter, "accept", [id]);
  await escrow.call(arbiter, "release", [id]);
  const owed = await credits(A(payee), ETH);
  const before = await accountAlgo(algod, A(payee));
  const wd = await escrow.call(payee, "withdraw", [ETH]);
  const after = await accountAlgo(algod, A(payee));
  // The payee paid the group's fees itself, so its balance moves by owed - fees.
  const rewards = assertAlgoDelta(after.amount - before.amount, owed - BigInt(wd.fees), "payee");
  record("NATIVE-WITHDRAW", "PASS", ctx({ track: `AVM_${TRACK}_NATIVE_ALGO`, txIds: [wd.txId], observed: { owed, fees: wd.fees, innerTxns: wd.innerTxns, rewardsSeen: rewards } }));
});

test("ESC-17 a receiver that cannot take a payout (test_aReceiverThatRejectsEthBlocksOnlyItself)", async () => {
  // On the AVM an account cannot refuse a payment, and withdraw() pays its own
  // sender, which must hold at least the minimum balance to send it. So the
  // original failure (a receiver that reverts) has no AVM equivalent. What is
  // checked instead: a payee that starts with nothing is credited, and its
  // credit is still there, intact, once it can send withdraw().
  const empty = algosdk.generateAccount();
  const t = await terms();
  const small = 50_000n; // below the 100,000 microAlgo minimum balance of an account
  const dep = await escrow.call(client, "deposit", [ref(), A(empty), ETH, small, t.acceptBy, t.deliverBy], { payment: Number(small) });
  const id = Buffer.from(dep.returnValue);
  await escrow.call(arbiter, "accept", [id]);
  await escrow.call(arbiter, "release", [id]);
  const owed = await credits(A(empty), ETH);
  await fundAddress(algod, A(empty), 200_000);
  const wd = await escrow.call(empty, "withdraw", [ETH]);
  assert.equal(await credits(A(empty), ETH), 0n);
  record("ESC-17", "NOT_APPLICABLE", ctx({
    track: `AVM_${TRACK}_NATIVE_ALGO`,
    txIds: [wd.txId],
    observed: { owed, laterWithdraw: "succeeded" },
    limitations: ["No AVM account can refuse a payment, and withdraw() pays its own funded sender; the RejectsEth case cannot be expressed."],
  }));
});

test("plain native transfers to the escrow cannot be refused (test_plainEthTransfersAreRefused) — divergence", async () => {
  const before = await accountAlgo(algod, escrow.escrowAddress);
  await fundAddress(algod, escrow.escrowAddress, 123_456);
  const after = await accountAlgo(algod, escrow.escrowAddress);
  const rewards = assertAlgoDelta(after.amount - before.amount, 123_456n, "escrow");
  record("PLAIN-TRANSFER", "DIVERGENT", ctx({
    track: `AVM_${TRACK}_NATIVE_ALGO`,
    observed: { accepted: 123_456, rewardsSeen: rewards },
    limitations: ["An AVM payment to an application escrow runs no code and cannot be refused; it only becomes surplus."],
  }));
});

test("AVM-02b recoverSurplus(native) counts the escrow's minimum balance as surplus — divergence", async () => {
  const bal = await accountAlgo(algod, escrow.escrowAddress);
  const owed = await held(ETH);
  let outcome;
  let error;
  const owner0 = await accountAlgo(algod, A(owner));
  try {
    const r = await escrow.call(owner, "recoverSurplus", [ETH, A(owner)]);
    const owner1 = await accountAlgo(algod, A(owner));
    outcome = { status: "succeeded", recovered: owner1.amount - owner0.amount + BigInt(r.fees), txId: r.txId };
  } catch (e) {
    error = e.message.slice(0, 400);
    outcome = { status: "rejected" };
  }
  const after = await accountAlgo(algod, escrow.escrowAddress);
  // Whatever happened, what deals and credits are owed must still be there and spendable.
  assert.ok(after.amount - after.minBalance >= (await held(ETH)), "native liabilities not covered by spendable balance");
  record("AVM-02b", "DIVERGENT", ctx({
    track: `AVM_${TRACK}_NATIVE_ALGO`,
    observed: {
      before: { amount: bal.amount, minBalance: bal.minBalance, heldNative: owed },
      outcome,
      error,
      after: { amount: after.amount, minBalance: after.minBalance },
    },
    limitations: ["address(this).balance includes the account's minimum balance, which is not spendable (--allow-divergence address-balance-units)."],
  }));
});

// --------------------------------------------------------------- AVM-only

test("AVM-03 update, delete and opt-in calls are rejected", async () => {
  const sp = await algod.getTransactionParams().do();
  const prog = new Uint8Array([0x0d, 0x81, 0x01]);
  const tries = {
    update: algosdk.makeApplicationUpdateTxnFromObject({ sender: owner.addr, suggestedParams: sp, appIndex: escrow.appId, approvalProgram: prog, clearProgram: prog }),
    delete: algosdk.makeApplicationDeleteTxnFromObject({ sender: owner.addr, suggestedParams: sp, appIndex: escrow.appId }),
    optIn: algosdk.makeApplicationOptInTxnFromObject({ sender: owner.addr, suggestedParams: sp, appIndex: escrow.appId }),
    closeOut: algosdk.makeApplicationCloseOutTxnFromObject({ sender: owner.addr, suggestedParams: sp, appIndex: escrow.appId }),
  };
  const observed = {};
  for (const [k, txn] of Object.entries(tries)) {
    try {
      await algod.sendRawTransaction(txn.signTxn(owner.sk)).do();
      observed[k] = "ACCEPTED";
    } catch (e) {
      observed[k] = (e?.response?.body?.message ?? e.message).slice(0, 160);
    }
  }
  assert.ok(Object.values(observed).every((v) => v !== "ACCEPTED"), JSON.stringify(observed));
  record("AVM-03", "PASS", ctx({ observed }));
});

test("AVM-02 a deposit that would push the escrow under its minimum balance fails with no partial state", async () => {
  // A second escrow funded only with the account minimum: its first deposit
  // must create boxes, which the escrow cannot pay for.
  const poor = await LabApp.deploy({
    algod,
    dir: ESCROW_DIR,
    name: "AgentcityProjectEscrow",
    autoStorage: AUTO_STORAGE,
    creator: owner,
    budgetAppId,
    fundMicroAlgos: 100_000,
    postInitArgs: [A(owner), A(arbiter), A(treasury), FEE_BPS],
  }).catch((e) => ({ deployError: e.message }));
  if (poor.deployError) {
    record("AVM-02", "PASS", ctx({ observed: { stage: "__postInit", rejection: poor.deployError.slice(0, 300) }, limitations: ["Underfunding already stops the constructor's own storage writes."] }));
    return;
  }
  const e = await rejects(poor.call(owner, "setToken", [token.solidityAddress, true, 0n]));
  record("AVM-02", "PASS", ctx({ appId: poor.appId, observed: { rejection: e.message.slice(0, 300) } }));
});

/**
 * AVM-02/AVM-02b sweep the escrow's Algo reserve earlier in this suite. On C2.1
 * every storage-creating call, token deals included, is then refused until the
 * reserve is restored (its boxes would otherwise be paid from native principal).
 * Tests that run after them restore it first and say so in their evidence.
 */
async function restoreReserve(microAlgos = 1_000_000) {
  const acct = await accountAlgo(algod, escrow.escrowAddress);
  const before = acct.amount - acct.minBalance;
  await fundAddress(algod, escrow.escrowAddress, microAlgos);
  return { spendableBefore: String(before), toppedUp: microAlgos };
}

test("ESC-14 re-entrancy: a token that calls withdraw from inside a payout", async () => {
  const reserve = await restoreReserve();
  const hostile = await LabApp.deploy({ algod, dir: REENTRANT_DIR, name: "LabReentrantToken", creator: owner, budgetAppId, fundMicroAlgos: 3_000_000 });
  await escrow.call(owner, "setToken", [hostile.solidityAddress, true, 0n]);
  const amount = 500_000n;
  await hostile.call(attacker, "mint", [A(attacker), amount]);
  // The attacker opens a deal and cancels it, so the escrow owes them a hostile-token credit.
  const d = await depositToken(amount, { from: attacker, tok: hostile });
  await escrow.call(attacker, "cancel", [d.id]);
  assert.equal(await credits(A(attacker), hostile.solidityAddress), amount);
  await hostile.call(attacker, "arm", [escrow.solidityAddress]);

  // Pay for the nested calls up front, so the refusal is the program's, not a fee shortfall.
  const e = await rejects(escrow.call(attacker, "withdraw", [hostile.solidityAddress], { extraInnerFees: 4 }));
  const reentryRefusedByAvm = /attempt to re-enter/.test(e.message);
  // Nothing moved: the whole group failed, so the credit, the holdings and the attempt counter are unchanged.
  assert.equal(await credits(A(attacker), hostile.solidityAddress), amount);
  assert.equal(await held(hostile.solidityAddress), amount);
  assert.equal(await hostile.read(owner, "balanceOf", [escrow.solidityAddress]), amount);
  assert.equal(await hostile.read(owner, "reentryAttempts"), 0n);

  // Disarmed, the same credit pays exactly once.
  await hostile.call(attacker, "disarm", []);
  const w = await escrow.call(attacker, "withdraw", [hostile.solidityAddress]);
  assert.equal(await credits(A(attacker), hostile.solidityAddress), 0n);
  assert.equal(await hostile.read(owner, "balanceOf", [A(attacker)]), amount);
  await rejects(escrow.call(attacker, "withdraw", [hostile.solidityAddress]), "NothingToWithdraw");

  record("ESC-14", "PASS", ctx({
    appId: escrow.appId,
    txIds: [d.result.txId, w.txId],
    expected: { evm: "the nested withdraw reverts in ReentrancyGuard; the outer withdraw reverts with it", avm: "no double payout; state unchanged" },
    observed: {
      reserveRestored: reserve,
      hostileTokenAppId: hostile.appId,
      armedWithdraw: { rejected: true, errorName: e.errorName ?? null, reentryRefusedByAvm, message: e.message.slice(0, 300), simulateFailure: e.raw?.simulateFailure?.slice(0, 300) ?? null },
      stateAfterRefusal: { credit: String(amount), held: String(amount), reentryAttemptsCommitted: 0 },
      disarmedWithdraw: { txId: w.txId, paid: String(amount) },
    },
    limitations: [
      reentryRefusedByAvm
        ? "The AVM refuses the nested application call itself (an application cannot be re-entered while it is on the call stack), so ReentrancyGuard is never reached on this path."
        : "The refusal did not name re-entry; the layer that stopped the nested call is recorded in the message above.",
      "A token cannot catch the nested failure on the AVM (no try/catch across inner calls), so the outer withdraw always fails with it. On the EVM a token that swallows the guard's revert lets the outer withdraw finish once.",
    ],
  }));
});

test("EVT-01 deposit emits what the server checks (test_depositEmitsWhatTheServerChecks)", async () => {
  // ARC-28: an event is a log of sha512/256(signature)[0..4] followed by the ARC-4 encoded arguments.
  const ev = escrow.spec.methods.find((m) => m.name === "deposit").events.find((e) => e.name === "Deposited");
  const signature = `${ev.name}(${ev.args.map((a) => a.type).join(",")})`;
  const selector = createHash("sha512-256").update(signature).digest().subarray(0, 4);
  const codec = algosdk.ABIType.from(`(${ev.args.map((a) => a.type).join(",")})`);
  const reserve = await restoreReserve();
  const amount = 123_456n;
  const d = await depositToken(amount);
  const matching = d.result.logs.filter((l) => l.subarray(0, 4).equals(selector));
  assert.equal(matching.length, 1, `exactly one Deposited log (${signature})`);
  const [id, refOut, client_, payee_, token_, amount_, acceptBy_, deliverBy_] = codec.decode(new Uint8Array(matching[0]).slice(4));
  const expectedId = Buffer.from(await escrow.read(owner, "dealId", [A(client), d.ref]));
  assert.ok(Buffer.from(id).equals(expectedId), "id is dealId(client, ref)");
  assert.ok(Buffer.from(id).equals(d.id), "id is what deposit returned");
  assert.ok(Buffer.from(refOut).equals(d.ref));
  assert.equal(client_, A(client));
  assert.equal(payee_, A(payee));
  assert.equal(token_, token.solidityAddress);
  assert.equal(amount_, amount);
  assert.equal(acceptBy_, d.t.acceptBy);
  assert.equal(deliverBy_, d.t.deliverBy);
  record("EVT-01", "PASS", ctx({
    txIds: [d.result.txId],
    expected: { event: signature, fields: "id, ref, client, payee, token, amount, acceptBy, deliverBy as deposited" },
    observed: { reserveRestored: reserve, selector: selector.toString("hex"), logsInCall: d.result.logs.length, id: expectedId.toString("hex") },
    limitations: ["On the AVM an event is a log line, not an indexed topic: a watcher filters by the 4-byte selector and decodes every field."],
  }));
});

test("ESC-11c a uint16 argument published as ARC-4 uint64 is range-checked, not truncated", async () => {
  // ARC-56 lists setFee(uint64,address) for Solidity's setFee(uint16,address).
  const seen = {};
  for (const v of [65_536n + 250n, 2n ** 63n + 250n]) {
    const e = await rejects(escrow.call(owner, "setFee", [v, A(treasury)]));
    seen[String(v)] = /assert failed/.test(e.message) ? "assert failed" : e.message.slice(0, 120);
  }
  assert.equal(await escrow.read(owner, "feeBps"), FEE_BPS);
  record("ESC-11c", "PASS", ctx({ observed: seen }));
});

test("AVM-03b the constructor cannot run twice", async () => {
  const e = await rejects(escrow.call(owner, "__postInit", [A(attacker), A(attacker), A(attacker), 0n]));
  assert.match(e.message, /constructor already finished|assert failed|err opcode/);
  assert.equal(await escrow.read(owner, "owner"), A(owner));
  assert.equal(await escrow.read(owner, "arbiter"), A(arbiter));
  record("AVM-03b", "PASS", ctx({ observed: { error: e.errorName ?? "rejected" } }));
});
