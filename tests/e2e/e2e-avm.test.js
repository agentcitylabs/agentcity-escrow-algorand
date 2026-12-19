// End-to-end lab job on the AVM through the non-production adapter:
// synthetic brief -> fund escrow -> accept -> deterministic deliverable ->
// Work Proof digest anchored -> release -> withdraw -> independent state checks
// -> normalized Job Market receipt (evidence/e2e-avm-receipt.json).
// No AI inference runs here; the deliverable is a fixed synthetic text.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { algodClient, assertLabNetwork, freezeClock, freshAccount, latestTimestamp, LAB } from "../../packages/adapter-algorand/localnet.js";
import { LabApp, deployBudgetApp } from "../../packages/adapter-algorand/app.js";
import { AlgorandEscrowAdapter, FLAG } from "../../packages/adapter-algorand/adapter.js";
import { digest, SCHEMA } from "../../packages/work-proof/index.js";
import { renderReceipt } from "../../packages/settlement-core/index.js";

const ESCROW_ATTEMPT = process.env.ESCROW_ATTEMPT ?? "C2.2-escrow-arc4-depositor-storage";
// The public receipt goes to evidence/; a smoke run (LAB_EVIDENCE_DIR) keeps its own.
const RECEIPT_DIR = process.env.LAB_EVIDENCE_DIR ? resolve(LAB, process.env.LAB_EVIDENCE_DIR) : join(LAB, "evidence");

const sha = (s) => createHash("sha256").update(s, "utf8");
let algod, owner, arbiter, treasury, client, payee, token, escrow, anchor;

before(async () => {
  algod = algodClient();
  await assertLabNetwork(algod);
  await freezeClock();
  [owner, arbiter, treasury, client, payee] = await Promise.all(Array.from({ length: 5 }, () => freshAccount(algod, 30_000_000)));
  const budgetAppId = await deployBudgetApp(algod, owner);
  token = await LabApp.deploy({ algod, dir: join(LAB, "build/avm/FX-lab-tokens-arc4-evm-routes"), name: "LabToken", creator: owner, budgetAppId, fundMicroAlgos: 3_000_000 });
  escrow = await LabApp.deploy({
    algod, dir: join(LAB, "build/avm", ESCROW_ATTEMPT), name: "AgentcityProjectEscrow", autoStorage: ESCROW_ATTEMPT.startsWith("C2.2") ? ["deposit"] : [], creator: owner, budgetAppId, fundMicroAlgos: 5_000_000,
    postInitArgs: [owner.addr.toString(), arbiter.addr.toString(), treasury.addr.toString(), 250n],
  });
  anchor = await LabApp.deploy({ algod, dir: join(LAB, "build/avm/WP-anchor-arc4"), name: "WorkProofAnchor", creator: arbiter, budgetAppId, postInitArgs: [arbiter.addr.toString()] });
  await escrow.call(owner, "setToken", [token.solidityAddress, true, 0n]);
  await token.call(owner, "mint", [client.addr.toString(), 100_000_000n]);
});

test("the adapter denies every write while the flag is off", async () => {
  const off = new AlgorandEscrowAdapter({ algod, escrow, reader: owner, env: {} });
  assert.equal(off.capabilities().writes, false);
  const intent = await off.prepare({ action: "accept", actorRole: "arbiter", actor: arbiter.addr.toString(), args: [Buffer.alloc(32)], expiresAt: Math.floor(Date.now() / 1000) + 600 });
  await assert.rejects(off.submit(intent, "k-off", arbiter), new RegExp(FLAG));
});

test("the adapter refuses a role the source does not allow", async () => {
  const on = new AlgorandEscrowAdapter({ algod, escrow, reader: owner, env: { [FLAG]: "true" } });
  await assert.rejects(on.prepare({ action: "accept", actorRole: "client", actor: client.addr.toString(), args: [Buffer.alloc(32)], expiresAt: Math.floor(Date.now() / 1000) + 600 }), /may not accept/);
});

test("E2E lab job on the AVM, with a normalized receipt", async () => {
  const adapter = new AlgorandEscrowAdapter({ algod, escrow, reader: owner, env: { [FLAG]: "true" } });
  const network = await adapter.network();
  const exp = () => Math.floor(Date.now() / 1000) + 600;
  const events = [];
  const step = async (label, action, actorRole, signer, args, extra = {}) => {
    const intent = await adapter.prepare({ action, actorRole, actor: signer.addr.toString(), args, expiresAt: exp(), ...extra });
    const ref = await adapter.submit(intent, `${label}-${escrow.appId}`, signer);
    events.push({ step: label, action, txId: ref.txId, round: ref.round, feesMicroAlgos: ref.fees });
    return ref;
  };

  // 1. Synthetic research brief and its escrow deposit.
  const brief = "Synthetic lab brief: summarize three public facts about the AVM opcode budget.";
  const ref = randomBytes(32);
  const amount = 5_000_000n;
  const now = await latestTimestamp(algod);
  const acceptBy = BigInt(now + 86400);
  const deliverBy = acceptBy + 7n * 86400n;
  await token.call(client, "approve", [escrow.solidityAddress, amount]);
  const dep = await step("fund", "deposit", "client", client, [ref, payee.addr.toString(), token.solidityAddress, amount, acceptBy, deliverBy]);
  const orderId = Buffer.from(dep.returnValue).toString("hex");
  assert.ok(await adapter.verifyReceipt(dep, { action: "deposit", orderIdHex: orderId }));

  // Idempotency: the same key returns the same reference without a second deposit.
  const again = await adapter.submit(await adapter.prepare({ action: "deposit", actorRole: "client", actor: client.addr.toString(), args: [ref, payee.addr.toString(), token.solidityAddress, amount, acceptBy, deliverBy], expiresAt: exp() }), `fund-${escrow.appId}`, client);
  assert.equal(again.txId, dep.txId);

  // 2. Accept.
  const acc = await step("accept", "accept", "arbiter", arbiter, [Buffer.from(orderId, "hex")]);
  assert.ok(await adapter.verifyReceipt(acc, { action: "accept", orderIdHex: orderId }));

  // 3. Deterministic deliverable and its Work Proof digest, anchored on the AVM.
  const deliverable = "Synthetic deliverable v1: (1) 700 opcodes per app call; (2) pooled across a group; (3) inner calls share it.";
  const envelope = {
    schema: SCHEMA,
    jobId: `lab-avm-${orderId.slice(0, 16)}`,
    agentIdentity: { namespace: "lab", chainId: "0", registryAddress: "LAB-FIXTURE-REGISTRY", agentId: "LAB-FIXTURE-AGENT-1" },
    deliverableSha256: sha(deliverable).digest("hex"),
    policySha256: sha(brief).digest("hex"),
    settlement: { kind: "lab-only", reference: `avm-app-${escrow.appId}-order-${orderId}` },
    nonce: "1",
  };
  const wp = digest(envelope);
  const identityRef = sha("lab-identity:LAB-FIXTURE-AGENT-1").digest();
  const jobRef = sha(envelope.jobId).digest();
  const anc = await anchor.call(arbiter, "anchor", [identityRef, jobRef, wp]);
  events.push({ step: "anchor-work-proof", txId: anc.txId, round: String(anc.round), appId: String(anchor.appId), feesMicroAlgos: anc.fees });
  assert.equal(await anchor.read(arbiter, "verify", [identityRef, jobRef, wp]), true);

  // 4. Release and withdraw.
  const rel = await step("release", "release", "arbiter", arbiter, [Buffer.from(orderId, "hex")]);
  assert.ok(await adapter.verifyReceipt(rel, { action: "release", orderIdHex: orderId }));
  const before = await token.read(owner, "balanceOf", [payee.addr.toString()]);
  const wd = await step("withdraw", "withdraw", "any-creditor", payee, [token.solidityAddress]);
  const after = await token.read(owner, "balanceOf", [payee.addr.toString()]);
  assert.equal(after - before, amount - (amount * 250n) / 10_000n);

  // 5. Receipt.
  const receipt = renderReceipt({
    network,
    order: { ...(await adapter.getOrder(orderId)), escrowAppId: String(escrow.appId), tokenAppId: String(token.appId) },
    events,
    workProof: { schema: SCHEMA, digest: wp.toString("hex"), anchorAppId: String(anchor.appId), identityRef: identityRef.toString("hex"), jobRef: jobRef.toString("hex") },
    generatedAt: new Date().toISOString(),
  });
  mkdirSync(RECEIPT_DIR, { recursive: true });
  writeFileSync(join(RECEIPT_DIR, "e2e-avm-receipt.json"), JSON.stringify(receipt, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2) + "\n");
  assert.equal(receipt.order.status, "Released");
  void wd;
});
