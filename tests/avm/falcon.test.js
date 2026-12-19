// PQAI Lab: native AVM Falcon-1024 verification through puya-sol (LocalNet).
// The contract is AVM-only Solidity (libs/AVM.sol); signatures come from
// github.com/algorand/falcon v0.2.0, the library go-algorand 5.1.2 verifies with.
// Test keys only, derived from fixed seeds.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { algodClient, assertLabNetwork, freezeClock, freshAccount, latestTimestamp, warpTo, LAB } from "../../packages/adapter-algorand/localnet.js";
import { LabApp, deployBudgetApp } from "../../packages/adapter-algorand/app.js";
import { record, flush } from "../../packages/adapter-algorand/evidence.js";

const SIGNER = join(LAB, ".tools/falcon-signer");
const DIR = join(LAB, "build/avm/PQ-falcon-auth-arc4");
const SEED_A = "a1".repeat(32);
const SEED_B = "b2".repeat(32);
const ACTION_ANCHOR = 1n;
const sha256 = (b) => createHash("sha256").update(b).digest();

function falcon(cmd, seed, msg) {
  const args = msg ? [cmd, seed, Buffer.from(msg).toString("hex")] : [cmd, seed];
  const out = JSON.parse(execFileSync(SIGNER, args, { encoding: "utf8" }));
  return { publicKey: Buffer.from(out.publicKey, "hex"), signature: out.signature ? Buffer.from(out.signature, "hex") : undefined };
}

let algod, net, owner, attacker, app, other, keyA, keyB;
const digest = (n) => sha256(Buffer.from(`lab work proof ${n}`));

async function expiryIn(seconds) {
  return BigInt((await latestTimestamp(algod)) + seconds);
}

async function signFor(target, seed, d, action, nonce, expiry) {
  const msg = Buffer.from(await target.read(owner, "message", [d, action, nonce, expiry]));
  return { msg, ...falcon("sign", seed, msg) };
}

before(async () => {
  algod = algodClient();
  net = await assertLabNetwork(algod);
  await freezeClock();
  owner = await freshAccount(algod, 20_000_000);
  attacker = await freshAccount(algod, 5_000_000);
  const budgetAppId = await deployBudgetApp(algod, owner);
  app = await LabApp.deploy({ algod, dir: DIR, name: "FalconAuthLab", creator: owner, budgetAppId, fundMicroAlgos: 1_000_000, postInitArgs: [owner.addr.toString()] });
  other = await LabApp.deploy({ algod, dir: DIR, name: "FalconAuthLab", creator: owner, budgetAppId, fundMicroAlgos: 1_000_000, postInitArgs: [owner.addr.toString()] });
  keyA = falcon("keygen", SEED_A).publicKey;
  keyB = falcon("keygen", SEED_B).publicKey;
  await app.call(owner, "enrollKey", [sha256(keyA)]);
  await other.call(owner, "enrollKey", [sha256(keyA)]);
});
after(() => console.log(`evidence: ${flush("falcon-avm")}`));

const ctx = (extra = {}) => ({ track: "PQ_FALCON_AVM_NATIVE", network: net, appId: app.appId, ...extra });

test("PQ-00 the signed message binds the genesis hash and the app id", async () => {
  const expiry = await expiryIn(600);
  const msg = Buffer.from(await app.read(owner, "message", [digest(0), ACTION_ANCHOR, 0n, expiry]));
  const genesis = Buffer.from(net.genesisHash, "base64");
  assert.equal(msg.length, 32 + 32 + 8 * 5 + 32);
  assert.ok(msg.subarray(32, 64).equals(genesis), "bytes 32..64 are the network genesis hash");
  assert.equal(msg.readBigUInt64BE(64), BigInt(app.appId));
  record("PQ-00", "PASS", ctx({ observed: { messageBytes: msg.length } }));
});

test("PQ-01 a valid Falcon-1024 signature from the enrolled key is accepted", async () => {
  const expiry = await expiryIn(600);
  const { signature } = await signFor(app, SEED_A, digest(1), ACTION_ANCHOR, 0n, expiry);
  const r = await app.call(owner, "authorize", [keyA, digest(1), ACTION_ANCHOR, 0n, expiry, signature]);
  assert.equal(await app.read(owner, "authorized", [digest(1)]), ACTION_ANCHOR);
  assert.equal(await app.read(owner, "nextNonce"), 1n);
  record("PQ-01", "PASS", ctx({
    txIds: [r.txId],
    observed: {
      falconVariant: "deterministic Falcon-1024, compressed signature (algorand/falcon v0.2.0)",
      publicKeyBytes: keyA.length,
      signatureBytes: signature.length,
      budgetConsumed: r.budgetConsumed,
      groupSize: r.groupSize,
      feesMicroAlgos: r.fees,
      mainTxnSignedBytes: r.mainSignedBytes,
      groupSignedBytes: r.signedBytes,
    },
  }));
});

test("PQ-02 a replayed nonce is rejected", async () => {
  const expiry = await expiryIn(600);
  const { signature } = await signFor(app, SEED_A, digest(2), ACTION_ANCHOR, 0n, expiry);
  const e = await app.call(owner, "authorize", [keyA, digest(2), ACTION_ANCHOR, 0n, expiry, signature]).catch((x) => x);
  assert.equal(e.errorName, "BadNonce");
  record("PQ-02", "PASS", ctx({ observed: { error: e.errorName } }));
});

test("PQ-03 mutated message, signature or key is rejected", async () => {
  const expiry = await expiryIn(600);
  const { signature } = await signFor(app, SEED_A, digest(3), ACTION_ANCHOR, 1n, expiry);
  const seen = {};
  // Same signature, other digest: the message no longer matches.
  seen.otherDigest = (await app.call(owner, "authorize", [keyA, digest(33), ACTION_ANCHOR, 1n, expiry, signature]).catch((x) => x)).errorName;
  // Same signature, other action.
  seen.otherAction = (await app.call(owner, "authorize", [keyA, digest(3), 2n, 1n, expiry, signature]).catch((x) => x)).errorName;
  // One flipped bit in the signature.
  const bad = Buffer.from(signature);
  bad[bad.length - 5] ^= 1;
  seen.flippedSignature = (await app.call(owner, "authorize", [keyA, digest(3), ACTION_ANCHOR, 1n, expiry, bad]).catch((x) => x)).errorName;
  // A key that is not enrolled, with a valid signature of its own.
  const b = await signFor(app, SEED_B, digest(3), ACTION_ANCHOR, 1n, expiry);
  seen.otherKey = (await app.call(owner, "authorize", [keyB, digest(3), ACTION_ANCHOR, 1n, expiry, b.signature]).catch((x) => x)).errorName;
  // A truncated public key.
  seen.shortKey = (await app.call(owner, "authorize", [keyA.subarray(0, 1792), digest(3), ACTION_ANCHOR, 1n, expiry, signature]).catch((x) => x)).errorName;
  assert.deepEqual(seen, { otherDigest: "BadSignature", otherAction: "BadSignature", flippedSignature: "BadSignature", otherKey: "WrongKey", shortKey: "BadKeyLength" });
  assert.equal(await app.read(owner, "nextNonce"), 1n, "no failed attempt consumed a nonce");
  record("PQ-03", "PASS", ctx({ observed: seen }));
});

test("PQ-04 a signature made for another application is rejected", async () => {
  const expiry = await expiryIn(600);
  const { signature } = await signFor(other, SEED_A, digest(4), ACTION_ANCHOR, 1n, expiry);
  const e = await app.call(owner, "authorize", [keyA, digest(4), ACTION_ANCHOR, 1n, expiry, signature]).catch((x) => x);
  assert.equal(e.errorName, "BadSignature");
  record("PQ-04", "PASS", ctx({ observed: { error: e.errorName, signedForApp: other.appId } }));
});

test("PQ-05 a signature made for another network (genesis hash) is rejected", async () => {
  const expiry = await expiryIn(600);
  const msg = Buffer.from(await app.read(owner, "message", [digest(5), ACTION_ANCHOR, 1n, expiry]));
  const forged = Buffer.from(msg);
  Buffer.from("SGO1GKSzyE7IEPItTxCByw9x8FmnrCDexi9/cOUJOiI=", "base64").copy(forged, 32); // TestNet genesis hash
  const { signature } = falcon("sign", SEED_A, forged);
  const e = await app.call(owner, "authorize", [keyA, digest(5), ACTION_ANCHOR, 1n, expiry, signature]).catch((x) => x);
  assert.equal(e.errorName, "BadSignature");
  record("PQ-05", "PASS", ctx({ observed: { error: e.errorName } }));
});

test("PQ-06 an expired authorization is rejected", async () => {
  const expiry = await expiryIn(60);
  const { signature } = await signFor(app, SEED_A, digest(6), ACTION_ANCHOR, 1n, expiry);
  await warpTo(algod, Number(expiry) + 1, owner);
  const e = await app.call(owner, "authorize", [keyA, digest(6), ACTION_ANCHOR, 1n, expiry, signature]).catch((x) => x);
  assert.equal(e.errorName, "Expired");
  record("PQ-06", "PASS", ctx({ observed: { error: e.errorName } }));
});

test("PQ-07 only the owner enrolls or rotates keys", async () => {
  const e = await app.call(attacker, "enrollKey", [sha256(keyB)]).catch((x) => x);
  assert.equal(e.errorName, "NotOwner");
  record("PQ-07", "PASS", ctx({ observed: { error: e.errorName } }));
});

test("PQ-08 after rotation the previous key is rejected and the new one works", async () => {
  await app.call(owner, "enrollKey", [sha256(keyB)]);
  const expiry = await expiryIn(600);
  const oldKey = await signFor(app, SEED_A, digest(8), ACTION_ANCHOR, 1n, expiry);
  const e = await app.call(owner, "authorize", [keyA, digest(8), ACTION_ANCHOR, 1n, expiry, oldKey.signature]).catch((x) => x);
  assert.equal(e.errorName, "WrongKey");
  const newKey = await signFor(app, SEED_B, digest(8), ACTION_ANCHOR, 1n, expiry);
  await app.call(owner, "authorize", [keyB, digest(8), ACTION_ANCHOR, 1n, expiry, newKey.signature]);
  assert.equal(await app.read(owner, "keyVersion"), 2n);
  record("PQ-08", "PASS", ctx({ observed: { oldKey: e.errorName, newKey: "accepted" } }));
});

test("PQ-09 insufficient opcode budget fails safely", async () => {
  const expiry = await expiryIn(600);
  const nonce = await app.read(owner, "nextNonce");
  const { signature } = await signFor(app, SEED_B, digest(9), ACTION_ANCHOR, nonce, expiry);
  const e = await app.call(owner, "authorize", [keyB, digest(9), ACTION_ANCHOR, nonce, expiry, signature], { noBudgetPadding: true }).catch((x) => x);
  assert.ok(/budget|dynamic cost/i.test(e.message), e.message);
  assert.equal(await app.read(owner, "nextNonce"), nonce, "nonce not consumed");
  assert.equal(await app.read(owner, "authorized", [digest(9)]), 0n);
  record("PQ-09", "PASS", ctx({ observed: { rejection: e.message.slice(0, 240) } }));
});
