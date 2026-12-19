// Escrow C3 on LocalNet: the escrow's rules on both tracks (ASA and microAlgos),
// then what only the AVM has: asset transfers in the group, issuer powers over an
// asset, and who pays for storage. Case ids are those of docs/C3_ASA_DESIGN.md
// and, for the shared rules, of tests/avm/escrow.test.js.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import algosdk from "algosdk";
import { freshAccount, latestTimestamp, warpTo } from "../../packages/adapter-algorand/localnet.js";
import { accountAlgo } from "../../packages/adapter-algorand/app.js";
import { assetHolding, freezeAsset, optInAsset, transferAsset } from "../../packages/adapter-algorand/asa.js";
import { record, flush } from "../../packages/adapter-algorand/evidence.js";
import { A, ALGO, DAY, FEE_BPS, Status, event, makeLab, rejects } from "./c3-lab.js";

let lab, p, escrow, asset;
const pass = (id, observed = {}, limitations) => record(id, "PASS", { track: "AVM_C3", network: lab.net, appId: escrow.appId, assetId: asset.assetId, observed, limitations });
const REWARDS = 1_000n; // the private network pays a few microAlgos of protocol rewards
const near = (actual, expected, label) => assert.ok(actual - expected >= 0n && actual - expected <= REWARDS, `${label}: ${actual} vs ${expected}`);

before(async () => {
  lab = await makeLab();
  p = lab.p;
  escrow = await lab.newEscrow();
  asset = await lab.newAsset();
  await lab.list(escrow, ALGO);
  await lab.list(escrow, asset.token);
});
after(() => console.log(`evidence: ${flush("escrow-avm-C3")}`));

for (const track of ["asa", "native"]) {
  const tk = () => (track === "asa" ? asset : null);
  const addr = () => (track === "asa" ? asset.token : ALGO);
  const open = (opts) => lab.deposit(escrow, tk(), opts);
  const id_ = (id) => `${id}[${track}]`;

  test(id_("ESC-01 ASA-01 deposit holds the offer with its terms"), async () => {
    const [held0, bal0] = [await lab.held(escrow, addr()), await lab.balance(escrow, tk())];
    const d = await open({ amount: 2_500_000n });
    assert.deepEqual(await lab.deal(escrow, d.id), {
      client: A(p.client), status: Status.Funded, feeBps: FEE_BPS, acceptBy: d.t.acceptBy, payee: A(p.payee), deliverBy: d.t.deliverBy, token: addr(), amount: 2_500_000n,
    });
    assert.equal((await lab.held(escrow, addr())) - held0, 2_500_000n);
    near((await lab.balance(escrow, tk())) - bal0, 2_500_000n, "escrow balance");
    const { fees, groupSize, innerTxns, budgetConsumed, storagePaid } = d.result;
    pass(id_("ESC-01"), { fees, groupSize, innerTxns, budgetConsumed, storagePaid });
  });

  test(id_("ESC-11 bad terms are refused"), async () => {
    const now = BigInt(await latestTimestamp(lab.algod));
    const day = BigInt(DAY);
    const ok = { acceptBy: now + day, deliverBy: now + 8n * day };
    await rejects(open({ to: p.client, t: ok }), "BadAddress");
    await rejects(open({ amount: 0n, t: ok }), "BadAmount");
    for (const t of [
      { acceptBy: now, deliverBy: now + 8n * day },
      { acceptBy: now + 30n * day + 1n, deliverBy: now + 40n * day },
      { acceptBy: now + day, deliverBy: now + 2n * day - 1n },
      { acceptBy: now + day, deliverBy: now + 91n * day + 1n },
    ]) await rejects(open({ t }), "BadDeadline");
    await open({ t: { acceptBy: now + day, deliverBy: now + 2n * day } });
    await open({ t: { acceptBy: now + 30n * day, deliverBy: now + 120n * day } });
    pass(id_("ESC-11"));
  });

  test(id_("ESC-20 one deal per client and reference"), async () => {
    const d = await open();
    await rejects(open({ ref: d.ref }), "DealExists");
    const other = await open({ ref: d.ref, from: p.attacker });
    assert.ok(!other.id.equals(d.id));
    pass(id_("ESC-20"));
  });

  test(id_("ESC-02 ESC-03 ASA-05 accept, release, then each side collects once"), async () => {
    const d = await open({ amount: 1_000_001n });
    const held0 = await lab.held(escrow, addr());
    const boxes0 = await lab.boxes(escrow);
    const accepted = await escrow.call(p.arbiter, "accept", [d.id]);
    assert.ok(Buffer.from(event(escrow, accepted.logs, "Accepted").id).equals(d.id));
    const released = await escrow.call(p.arbiter, "release", [d.id]);
    const fee = (1_000_001n * FEE_BPS) / 10_000n;
    const toPayee = 1_000_001n - fee;
    assert.deepEqual({ ...event(escrow, released.logs, "Released"), id: 0 }, { id: 0, payee: A(p.payee), toPayee, fee });
    assert.deepEqual(await lab.owed(escrow, d.id), { payee: toPayee, client: 0n, fee, feeTo: A(p.treasury) });
    assert.equal(await lab.held(escrow, addr()), held0, "a release moves no money");

    const payee0 = track === "asa" ? await assetHolding(lab.algod, p.payee, asset.assetId) : (await accountAlgo(lab.algod, A(p.payee))).amount;
    const claim = await escrow.call(p.payee, "claim", [d.id]);
    const payee1 = track === "asa" ? await assetHolding(lab.algod, p.payee, asset.assetId) : (await accountAlgo(lab.algod, A(p.payee))).amount + BigInt(claim.fees);
    near(payee1 - payee0, toPayee, "payee receives");
    assert.deepEqual(event(escrow, claim.logs, "Withdrawn"), { account: A(p.payee), token: addr(), amount: toPayee });
    await rejects(escrow.call(p.payee, "claim", [d.id]), "NothingToWithdraw");
    await rejects(escrow.call(p.client, "claim", [d.id]), "NothingToWithdraw");
    await rejects(escrow.call(p.attacker, "claim", [d.id]), "NotAllowed");
    await rejects(escrow.call(p.attacker, "claimFees", [[d.id]]), "NotAllowed");
    await escrow.call(p.treasury, "claimFees", [[d.id]]);
    await rejects(escrow.call(p.treasury, "claimFees", [[d.id]]), "NothingToWithdraw");
    assert.deepEqual(await lab.owed(escrow, d.id), { payee: 0n, client: 0n, fee: 0n, feeTo: A(p.treasury) });
    assert.equal(held0 - (await lab.held(escrow, addr())), 1_000_001n);
    assert.ok((await lab.boxes(escrow)) <= boxes0, "settlement creates no box");
    pass(id_("ESC-02/03"), { accept: accepted.fees, release: released.fees, claim: claim.fees, budget: { accept: accepted.budgetConsumed, release: released.budgetConsumed, claim: claim.budgetConsumed } });
  });

  test(id_("the fee is fixed at deposit; the treasury is the one at release"), async () => {
    const d = await open({ amount: 1_000_000n });
    await escrow.call(p.owner, "setFee", [1_000n, A(p.attacker)]);
    await escrow.call(p.arbiter, "accept", [d.id]);
    await escrow.call(p.arbiter, "release", [d.id]);
    await escrow.call(p.owner, "setFee", [FEE_BPS, A(p.treasury)]);
    assert.deepEqual(await lab.owed(escrow, d.id), { payee: 975_000n, client: 0n, fee: 25_000n, feeTo: A(p.attacker) });
    await rejects(escrow.call(p.treasury, "claimFees", [[d.id]]), "NotAllowed");
    await escrow.call(p.attacker, "claimFees", [[d.id]]);
    pass(id_("FEE-01"));
  });

  test(id_("ESC-04 ESC-05 the client cancels before acceptance or after deliverBy"), async () => {
    const a = await open();
    await rejects(escrow.call(p.attacker, "cancel", [a.id]), "NotAllowed");
    await escrow.call(p.client, "cancel", [a.id]);
    assert.equal((await lab.owed(escrow, a.id)).client, a.amount);
    await rejects(escrow.call(p.payee, "claim", [a.id]), "NothingToWithdraw");
    await escrow.call(p.client, "claim", [a.id]);
    await rejects(escrow.call(p.client, "cancel", [a.id]), "WrongStatus");

    const b = await open({ t: await lab.terms(DAY, DAY) });
    await escrow.call(p.arbiter, "accept", [b.id]);
    await rejects(escrow.call(p.client, "cancel", [b.id]), "TooEarly");
    await warpTo(lab.algod, Number(b.t.deliverBy), p.owner);
    await rejects(escrow.call(p.client, "cancel", [b.id]), "TooEarly");
    await warpTo(lab.algod, Number(b.t.deliverBy) + 1, p.owner);
    await rejects(escrow.call(p.arbiter, "release", [b.id]), "TooLate");
    await escrow.call(p.client, "cancel", [b.id]);
    await escrow.call(p.client, "claim", [b.id]);
    pass(id_("ESC-04/05"));
  });

  test(id_("ESC-04b acceptance closes at acceptBy"), async () => {
    const d = await open();
    const e = await open();
    await warpTo(lab.algod, Number(d.t.acceptBy), p.owner);
    await escrow.call(p.arbiter, "accept", [d.id]);
    await warpTo(lab.algod, Number(e.t.acceptBy) + 1, p.owner);
    await rejects(escrow.call(p.arbiter, "accept", [e.id]), "TooLate");
    pass(id_("ESC-04b"));
  });

  test(id_("ESC-08 ESC-15 ESC-09 roles, order, and finality"), async () => {
    const d = await open();
    for (const who of [p.client, p.payee, p.attacker, p.owner]) await rejects(escrow.call(who, "accept", [d.id]), "NotAllowed");
    await rejects(escrow.call(p.arbiter, "release", [d.id]), "WrongStatus");
    await escrow.call(p.arbiter, "accept", [d.id]);
    for (const who of [p.payee, p.attacker, p.owner]) await rejects(escrow.call(who, "release", [d.id]), "NotAllowed");
    for (const who of [p.client, p.attacker, p.owner]) await rejects(escrow.call(who, "refund", [d.id]), "NotAllowed");
    await escrow.call(p.client, "release", [d.id]); // the client may release themselves
    await rejects(escrow.call(p.arbiter, "refund", [d.id]), "WrongStatus");
    await rejects(escrow.call(p.arbiter, "release", [d.id]), "WrongStatus");
    await rejects(escrow.call(p.client, "cancel", [d.id]), "WrongStatus");
    const f = await open();
    await escrow.call(p.payee, "refund", [f.id]);
    await escrow.call(p.client, "claim", [f.id]);
    await rejects(escrow.call(p.arbiter, "accept", [randomBytes(32)]), "WrongStatus");
    pass(id_("ESC-08/09/15"));
  });

  test(id_("STO-02 close returns the storage payment to the client, once everything is collected"), async () => {
    const d = await open();
    await rejects(escrow.call(p.client, "close", [d.id]), "WrongStatus");
    await escrow.call(p.arbiter, "accept", [d.id]);
    await escrow.call(p.arbiter, "release", [d.id]);
    await rejects(escrow.call(p.client, "close", [d.id]), "Uncollected");
    await escrow.call(p.payee, "claim", [d.id]);
    await rejects(escrow.call(p.client, "close", [d.id]), "Uncollected");
    await escrow.call(p.treasury, "claimFees", [[d.id]]);
    await rejects(escrow.call(p.attacker, "close", [d.id]), "NotAllowed");
    const spend0 = await lab.balance(escrow, null);
    const client0 = (await accountAlgo(lab.algod, A(p.client))).amount;
    const closed = await escrow.call(p.client, "close", [d.id]);
    const refund = event(escrow, closed.logs, "Closed").storageRefund;
    assert.ok(refund > 0n && refund <= BigInt(d.result.storagePaid));
    near((await accountAlgo(lab.algod, A(p.client))).amount + BigInt(closed.fees) - client0, refund, "client refund");
    near(await lab.balance(escrow, null), spend0, "escrow spendable unchanged");
    assert.equal((await lab.deal(escrow, d.id)).status, Status.None);
    await rejects(escrow.call(p.client, "close", [d.id]), "NotAllowed");
    // The reference is free again, for this client only. Documented in docs/RULES.md.
    const again = await open({ ref: d.ref });
    assert.ok(again.id.equals(d.id));
    pass(id_("STO-02"), { storagePaid: d.result.storagePaid, storageRefund: String(refund), fees: closed.fees });
  });

  test(id_("STO-01 AVM-05 with the reserve swept, every settlement still works and the next deposit pays for itself"), async () => {
    const e = await lab.newEscrow();
    await lab.list(e, addr());
    if (track === "asa") await lab.list(e, ALGO);
    const deals = [];
    for (let i = 0; i < 4; i++) deals.push(await lab.deposit(e, tk(), { amount: 400_000n }));
    await e.call(p.owner, "recoverSurplus", [ALGO, A(p.owner)]);
    const spare = async () => (await lab.balance(e, null)) - (await lab.held(e, ALGO));
    assert.ok((await spare()) <= REWARDS, "reserve is empty");
    const late = await lab.deposit(e, tk(), { amount: 400_000n });
    await e.call(p.arbiter, "accept", [deals[0].id]);
    await e.call(p.arbiter, "release", [deals[0].id]);
    await e.call(p.arbiter, "refund", [deals[1].id]);
    await e.call(p.client, "cancel", [deals[2].id]);
    await e.call(p.payee, "refund", [late.id]);
    await e.call(p.payee, "claim", [deals[0].id]);
    await e.call(p.treasury, "claimFees", [[deals[0].id]]);
    for (const d of [deals[1], deals[2], late]) await e.call(p.client, "claim", [d.id]);
    for (const d of [deals[0], deals[1], deals[2], late]) await e.call(p.client, "close", [d.id]);
    assert.equal(await lab.held(e, addr()), 400_000n);
    assert.ok((await lab.balance(e, tk())) >= 400_000n);
    pass(id_("STO-01"), { spareAfter: String(await spare()) });
  });
}

test("ASA-02 ASA-03 ASA-04 a wrong, missing or misplaced asset transfer is refused", async () => {
  const other = await lab.newAsset();
  const amount = 1_000_000n;
  const held0 = await lab.held(escrow, asset.token);
  const broken = {
    "another asset": { assetTransfer: { assetId: other.assetId, amount } },
    "another receiver": { assetTransfer: { assetId: asset.assetId, amount, receiver: A(p.attacker) } },
    "one unit short": { assetTransfer: { assetId: asset.assetId, amount: amount - 1n } },
    "one unit over": { assetTransfer: { assetId: asset.assetId, amount: amount + 1n } },
    "another sender": { assetTransfer: { assetId: asset.assetId, amount, from: p.attacker }, cosigners: [p.attacker] },
    "close-to set": { assetTransfer: { assetId: asset.assetId, amount, closeTo: A(p.attacker) } },
    "rekey set": { assetTransfer: { assetId: asset.assetId, amount, rekeyTo: A(p.client) } },
    "no transfer": { assetTransfer: undefined },
  };
  if (await assetHolding(lab.algod, escrow.escrowAddress, other.assetId) === null) {
    // The escrow does not hold `other`, so algod would refuse that transfer itself; list it to reach the contract's check.
    await lab.list(escrow, other.token);
  }
  for (const [label, options] of Object.entries(broken)) {
    const e = await rejects(lab.deposit(escrow, asset, { amount, options }));
    assert.equal(e.errorName, "BadAssetTransfer", `${label}: ${e.errorName} ${e.message}`);
  }
  // Payment first, then the asset transfer: msg.value reads 0 and the transfer is not where it must be.
  const t = await lab.terms();
  const quote = await escrow.quoteStorage(p.client, "deposit", [randomBytes(32), A(p.payee), asset.token, amount, t.acceptBy, t.deliverBy], { assetTransfer: { assetId: asset.assetId, amount }, headroom: 1_000_000 });
  await rejects(
    lab.deposit(escrow, asset, { amount, options: { noAutoStorage: true, before: (sp) => escrow.principalTxns(p.client, sp, { payment: quote.microAlgos, assetTransfer: { assetId: asset.assetId, amount } }).reverse() } }),
    "BadAssetTransfer",
  );
  assert.equal(await lab.held(escrow, asset.token), held0);
  pass("ASA-02/03/04", { refused: [...Object.keys(broken), "payment and transfer swapped"] });
});

test("ASA-09 one asset transfer cannot pay for two deposits in a group", async () => {
  const amount = 1_000_000n;
  const t = await lab.terms();
  const args = (ref) => [ref, A(p.payee), asset.token, amount, t.acceptBy, t.deliverBy];
  const [r1, r2] = [randomBytes(32), randomBytes(32)];
  const transfer = { assetId: asset.assetId, amount };
  const quote = async (r) => (await escrow.quoteStorage(p.client, "deposit", args(r), { assetTransfer: transfer, headroom: 1_000_000 })).microAlgos;
  const [s1, s2] = [await quote(r1), await quote(r2)];
  const note = new Uint8Array([2]);
  const first = (sp) => [...escrow.principalTxns(p.client, sp, { payment: s1, assetTransfer: transfer }), escrow.appCallTxn(p.client, "deposit", args(r1), sp)];
  const second = (before) => escrow.call(p.client, "deposit", args(r2), { noAutoStorage: true, before });
  const held0 = await lab.held(escrow, asset.token);
  // [axfer, pay, deposit 1, pay, deposit 2] and [axfer, pay, deposit 1, deposit 2]
  await rejects(second((sp) => [...first(sp), ...escrow.principalTxns(p.client, sp, { payment: s2, note })]), "BadAssetTransfer");
  await rejects(second(first), "BadAssetTransfer");
  assert.equal(await lab.held(escrow, asset.token), held0, "the whole group is undone");
  // Two complete deposits in one group are fine.
  await second((sp) => [...first(sp), ...escrow.principalTxns(p.client, sp, { payment: s2, assetTransfer: transfer, note })]);
  assert.equal((await lab.held(escrow, asset.token)) - held0, 2n * amount);
  pass("ASA-09");
});

test("ASA-06 a receiver who has not opted in blocks only their own claim, until they opt in", async () => {
  const late = await freshAccount(lab.algod, 10_000_000);
  const d = await lab.deposit(escrow, asset, { to: late });
  const other = await lab.deposit(escrow, asset);
  for (const x of [d, other]) {
    await escrow.call(p.arbiter, "accept", [x.id]);
    await escrow.call(p.arbiter, "release", [x.id]);
  }
  const owed = (await lab.owed(escrow, d.id)).payee;
  const e = await rejects(escrow.call(late, "claim", [d.id], { extraInnerFees: 1 }));
  assert.match(e.message, /asset \d+ missing from|not opted in|must optin/);
  assert.equal((await lab.owed(escrow, d.id)).payee, owed, "still owed");
  await escrow.call(p.payee, "claim", [other.id]);
  await optInAsset(lab.algod, late, asset.assetId);
  await escrow.call(late, "claim", [d.id]);
  assert.equal(await assetHolding(lab.algod, late, asset.assetId), owed);
  pass("ASA-06", { refusal: e.message.slice(-160) });
});

test("ASA-07 ASA-08 ASA-10 issuer powers: freeze blocks, clawback leaves a shortfall, and cannot fake a deposit", async () => {
  const issuer = p.attacker;
  const risky = await lab.newAsset({ freeze: issuer, clawback: issuer });
  await lab.list(escrow, risky.token);
  const d = await lab.deposit(escrow, risky);
  await escrow.call(p.arbiter, "accept", [d.id]);
  await escrow.call(p.arbiter, "release", [d.id]);

  await freezeAsset(lab.algod, { freezer: issuer, target: escrow.escrowAddress, assetId: risky.assetId, frozen: true });
  const frozen = await rejects(escrow.call(p.payee, "claim", [d.id], { extraInnerFees: 1 }));
  assert.match(frozen.message, /frozen/);
  const frozenDeposit = await rejects(lab.deposit(escrow, risky, { options: { noAutoStorage: true, payment: 200_000 } }));
  assert.match(frozenDeposit.message, /frozen/);
  await freezeAsset(lab.algod, { freezer: issuer, target: escrow.escrowAddress, assetId: risky.assetId, frozen: false });

  // ASA-10: the issuer "deposits" units that the escrow already holds for someone else.
  const held0 = await lab.held(escrow, risky.token);
  await rejects(
    lab.deposit(escrow, risky, { from: issuer, options: { assetTransfer: { assetId: risky.assetId, amount: 1_000_000n, clawbackOf: escrow.escrowAddress } } }),
    "InsufficientAssets",
  );
  assert.equal(await lab.held(escrow, risky.token), held0);
  await escrow.call(p.payee, "claim", [d.id]);

  // ASA-08: a clawback out of the escrow. Nothing on-chain can stop the issuer.
  const x = await lab.deposit(escrow, risky);
  await transferAsset(lab.algod, { from: issuer, to: issuer, assetId: risky.assetId, amount: 600_000n, clawbackOf: escrow.escrowAddress });
  const [bal, owed] = [await lab.balance(escrow, risky), await lab.held(escrow, risky.token)];
  assert.ok(bal < owed);
  await rejects(escrow.call(p.owner, "recoverSurplus", [risky.token, A(p.owner)]), "NothingToWithdraw");
  await rejects(lab.deposit(escrow, risky), "InsufficientAssets");
  await escrow.call(p.client, "cancel", [x.id]);
  await rejects(escrow.call(p.client, "claim", [x.id], { extraInnerFees: 1 }));
  // Other assets are not affected.
  const safe = await lab.deposit(escrow, asset);
  await escrow.call(p.client, "cancel", [safe.id]);
  await escrow.call(p.client, "claim", [safe.id]);
  pass("ASA-07/08/10", { balance: String(bal), owed: String(owed) }, ["An issuer that keeps clawback can take units out of the escrow. This is a disclosed trust assumption: list only assets whose issuer is trusted."]);
});

test("TOK-01 listing: only real assets, the owner pays the opt-in, disallowing leaves open deals alone", async () => {
  const fresh = await lab.newAsset();
  const spend0 = await lab.balance(escrow, null);
  const unpaid = await rejects(escrow.call(p.owner, "setToken", [fresh.token, true, 0n], { noAutoStorage: true }));
  assert.equal(unpaid.errorName, "BadAmount");
  await rejects(lab.deposit(escrow, fresh, { options: { noAutoStorage: true, payment: 200_000 } }));
  const listed = await lab.list(escrow, fresh.token, { max: 500n });
  near(await lab.balance(escrow, null), spend0, "the opt-in costs the escrow nothing");
  await rejects(escrow.call(p.owner, "setToken", [A(p.attacker), true, 0n], { noAutoStorage: true }), "NotAnAsset");
  await rejects(escrow.call(p.attacker, "setToken", [ALGO, true, 0n], { noAutoStorage: true }), "OwnableUnauthorizedAccount");
  await rejects(lab.deposit(escrow, fresh, { amount: 501n }), "BadAmount");
  const d = await lab.deposit(escrow, fresh, { amount: 500n });
  await escrow.call(p.owner, "setToken", [fresh.token, false, 0n]);
  await rejects(lab.deposit(escrow, fresh, { amount: 500n }), "TokenNotAllowed");
  await escrow.call(p.client, "cancel", [d.id]);
  await escrow.call(p.client, "claim", [d.id]);
  await lab.list(escrow, fresh.token, { isNew: false }); // already opted in: no second opt-in
  await lab.deposit(escrow, fresh, { amount: 500n });
  pass("TOK-01", { listingPaid: listed.storagePaid });
});

test("ESC-16 owner powers: pause stops deposits only, surplus never reaches escrowed money, two-step ownership", async () => {
  const d = await lab.deposit(escrow, asset);
  const paid = await escrow.quoteStorage(p.client, "deposit", [randomBytes(32), A(p.payee), asset.token, 5n, d.t.acceptBy, d.t.deliverBy], { assetTransfer: { assetId: asset.assetId, amount: 5n }, headroom: 1_000_000 });
  await rejects(escrow.call(p.attacker, "pause"), "OwnableUnauthorizedAccount");
  await escrow.call(p.owner, "pause");
  await rejects(lab.deposit(escrow, asset, { amount: 5n, options: { noAutoStorage: true, payment: paid.microAlgos } }), "EnforcedPause");
  await escrow.call(p.client, "cancel", [d.id]);
  await escrow.call(p.client, "claim", [d.id]);
  await escrow.call(p.owner, "unpause");

  await rejects(escrow.call(p.owner, "recoverSurplus", [asset.token, A(p.owner)]), "NothingToWithdraw");
  await transferAsset(lab.algod, { from: p.client, to: escrow.escrowAddress, assetId: asset.assetId, amount: 77n });
  const before_ = await assetHolding(lab.algod, p.owner, asset.assetId);
  await rejects(escrow.call(p.attacker, "recoverSurplus", [asset.token, A(p.attacker)]), "OwnableUnauthorizedAccount");
  await escrow.call(p.owner, "recoverSurplus", [asset.token, A(p.owner)]);
  assert.equal((await assetHolding(lab.algod, p.owner, asset.assetId)) - before_, 77n);
  assert.equal(await lab.balance(escrow, asset), await lab.held(escrow, asset.token));

  for (const [m, args] of [["setArbiter", [A(p.attacker)]], ["setFee", [0n, A(p.attacker)]], ["transferOwnership", [A(p.attacker)]]])
    await rejects(escrow.call(p.attacker, m, args), "OwnableUnauthorizedAccount");
  await rejects(escrow.call(p.owner, "setFee", [1_001n, A(p.treasury)]), "BadFee");
  const e = await lab.newEscrow();
  await e.call(p.owner, "transferOwnership", [A(p.payee)]);
  assert.equal(await e.read(p.owner, "owner"), A(p.owner));
  await e.call(p.payee, "acceptOwnership");
  assert.equal(await e.read(p.owner, "owner"), A(p.payee));
  await rejects(e.call(p.owner, "__postInit", [A(p.attacker), A(p.attacker), A(p.attacker), 0n]));
  pass("ESC-16");
});

test("AVM-03 update, delete, opt-in and close-out calls are refused", async () => {
  const sp = await lab.algod.getTransactionParams().do();
  const OC = algosdk.OnApplicationComplete;
  for (const onComplete of [OC.OptInOC, OC.CloseOutOC, OC.DeleteApplicationOC]) {
    const txn = algosdk.makeApplicationCallTxnFromObject({ sender: p.owner.addr, appIndex: escrow.appId, onComplete, suggestedParams: sp });
    await rejects(lab.algod.sendRawTransaction(txn.signTxn(p.owner.sk)).do());
  }
  const prog = new Uint8Array([0x0d, 0x81, 0x01]);
  const upd = algosdk.makeApplicationUpdateTxnFromObject({ sender: p.owner.addr, appIndex: escrow.appId, approvalProgram: prog, clearProgram: prog, suggestedParams: sp });
  await rejects(lab.algod.sendRawTransaction(upd.signTxn(p.owner.sk)).do());
  pass("AVM-03");
});

test("EVT-02 Deposited and Refunded carry the call's inputs on both tracks", async () => {
  for (const [tk, token] of [[asset, asset.token], [null, ALGO]]) {
    const d = await lab.deposit(escrow, tk, { amount: 123_456n });
    const ev = event(escrow, d.result.logs, "Deposited");
    assert.ok(Buffer.from(ev.id).equals(d.id) && Buffer.from(ev.ref).equals(d.ref));
    assert.deepEqual({ ...ev, id: 0, ref: 0 }, { id: 0, ref: 0, client: A(p.client), payee: A(p.payee), token, amount: 123_456n, acceptBy: d.t.acceptBy, deliverBy: d.t.deliverBy });
    const r = await escrow.call(p.arbiter, "refund", [d.id]);
    assert.deepEqual({ ...event(escrow, r.logs, "Refunded"), id: 0 }, { id: 0, client: A(p.client), by: A(p.arbiter) });
  }
  pass("EVT-02");
});
