// Work Proof anchor on the AVM (LocalNet). The same digest is anchored on the
// EVM reference in tests/evm/WorkProofAnchor.t.sol.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { algodClient, assertLabNetwork, freshAccount, LAB } from "../../packages/adapter-algorand/localnet.js";
import { LabApp, deployBudgetApp } from "../../packages/adapter-algorand/app.js";
import { digest } from "../../packages/work-proof/index.js";
import { record, flush } from "../../packages/adapter-algorand/evidence.js";

const sha = (s) => createHash("sha256").update(s, "utf8").digest();
const vectors = JSON.parse(readFileSync(join(LAB, "tests/vectors/work-proof-lab-v1.json"), "utf8")).vectors;
const base = vectors.find((v) => v.name === "base");
const IDENTITY = sha("lab-identity:LAB-FIXTURE-AGENT-1");
const JOB = sha("lab-job-001");
const OTHER_JOB = sha("lab-job-002");
const DIGEST = digest(base.envelope);

let algod, net, publisher, attacker, app;

before(async () => {
  algod = algodClient();
  net = await assertLabNetwork(algod);
  publisher = await freshAccount(algod);
  attacker = await freshAccount(algod);
  const budgetAppId = await deployBudgetApp(algod, publisher);
  app = await LabApp.deploy({
    algod,
    dir: join(LAB, "build/avm/WP-anchor-arc4"),
    name: "WorkProofAnchor",
    creator: publisher,
    budgetAppId,
    postInitArgs: [publisher.addr.toString()],
  });
});
after(() => flush("work-proof-avm"));

const ctx = (extra) => ({ track: "AVM_WORK_PROOF", network: net, appId: app.appId, ...extra });

test("the vector digest equals the one the EVM test anchors", () => {
  assert.equal(DIGEST.toString("hex"), "873845551eb7a413d3b7fa85a642a2c04b45086cb3bd493e2ec3b1355390f1b5");
});

test("WP-01 publisher anchors the digest and reads it back", async () => {
  const r = await app.call(publisher, "anchor", [IDENTITY, JOB, DIGEST]);
  const stored = Buffer.from(await app.read(publisher, "digestOf", [IDENTITY, JOB]));
  const ok = await app.read(publisher, "verify", [IDENTITY, JOB, DIGEST]);
  assert.equal(stored.toString("hex"), DIGEST.toString("hex"));
  assert.equal(ok, true);
  record("WP-01", "PASS", ctx({ txIds: [r.txId], observed: { stored: stored.toString("hex"), round: r.round, fees: r.fees, budgetConsumed: r.budgetConsumed } }));
});

test("WP-02 a duplicate anchor is rejected and the first digest stays", async () => {
  const other = Buffer.alloc(32, 1);
  await assert.rejects(app.call(publisher, "anchor", [IDENTITY, JOB, other]), (e) => e.errorName === "AlreadyAnchored");
  const stored = Buffer.from(await app.read(publisher, "digestOf", [IDENTITY, JOB]));
  assert.equal(stored.toString("hex"), DIGEST.toString("hex"));
  record("WP-02", "PASS", ctx({ observed: { error: "AlreadyAnchored" } }));
});

test("WP-03 another account cannot anchor", async () => {
  await assert.rejects(app.call(attacker, "anchor", [IDENTITY, OTHER_JOB, DIGEST]), (e) => e.errorName === "NotPublisher");
  const stored = Buffer.from(await app.read(attacker, "digestOf", [IDENTITY, OTHER_JOB]));
  assert.ok(stored.equals(Buffer.alloc(32)));
  record("WP-03", "PASS", ctx({ observed: { error: "NotPublisher" } }));
});

test("WP-04 a zero digest is rejected", async () => {
  await assert.rejects(app.call(publisher, "anchor", [IDENTITY, OTHER_JOB, Buffer.alloc(32)]), (e) => e.errorName === "ZeroDigest");
  record("WP-04", "PASS", ctx({ observed: { error: "ZeroDigest" } }));
});

test("WP-05 a changed byte, another job or another identity does not verify", async () => {
  const flipped = Buffer.from(DIGEST);
  flipped[31] ^= 1;
  assert.equal(await app.read(publisher, "verify", [IDENTITY, JOB, flipped]), false);
  assert.equal(await app.read(publisher, "verify", [IDENTITY, OTHER_JOB, DIGEST]), false);
  assert.equal(await app.read(publisher, "verify", [sha("lab-identity:other"), JOB, DIGEST]), false);
  record("WP-05", "PASS", ctx({}));
});

test("WP-06 a 31-byte digest argument is rejected by ARC-4 decoding", async () => {
  const m = app.method("anchor");
  const algosdk = (await import("algosdk")).default;
  const sp = await algod.getTransactionParams().do();
  const txn = algosdk.makeApplicationNoOpTxnFromObject({
    sender: publisher.addr,
    suggestedParams: sp,
    appIndex: app.appId,
    appArgs: [m.getSelector(), IDENTITY, OTHER_JOB, DIGEST.subarray(0, 31)],
  });
  await assert.rejects(algod.sendRawTransaction(txn.signTxn(publisher.sk)).do(), (e) => {
    const msg = e?.response?.body?.message ?? e.message;
    return /pc=\d+/.test(msg) && app.decodeError(msg).errorName?.startsWith("invalid number of bytes");
  });
  record("WP-06", "PASS", ctx({ observed: { error: "invalid number of bytes for arc4.static_array<arc4.uint8, 32>" } }));
});
