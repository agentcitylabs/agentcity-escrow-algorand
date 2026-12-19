// The owner's side of AgentCity's trial gig (agentcity: docs/ALGORAND-TRIAL.md):
// handing the deployed C3 escrow to the server's arbiter key, and collecting
// the fees of released deals.
import { createHash } from "node:crypto";
import algosdk from "algosdk";
import { join } from "node:path";
import { assertLabNetwork, LAB } from "./localnet.js";
import { LabApp } from "./app.js";
import { assetAddress, transferAsset } from "./asa.js";
import { signTxn } from "./signer.js";

const RELEASED = createHash("sha512-256").update("Released(byte[32],address,uint256,uint256)").digest().subarray(0, 4);

export async function sendAlgo(algod, { from, to, microAlgos }) {
  await assertLabNetwork(algod);
  const txn = algosdk.makePaymentTxnWithSuggestedParamsFromObject({ sender: from.addr, receiver: to, amount: microAlgos, suggestedParams: await algod.getTransactionParams().do() });
  const { txid } = await algod.sendRawTransaction(signTxn(txn, from)).do();
  await algosdk.waitForConfirmation(algod, txid, 8);
  return txid;
}

/** Makes `arbiter` the escrow's arbiter and `treasury` its treasury, changing only what differs. Returns the transactions sent. */
export async function applyTrialRoles({ escrow, owner, arbiter, treasury }) {
  const out = [];
  if ((await escrow.read(owner, "arbiter")) !== arbiter) out.push({ step: "setArbiter", txId: (await escrow.call(owner, "setArbiter", [arbiter])).txId });
  if ((await escrow.read(owner, "treasury")) !== treasury) {
    const feeBps = await escrow.read(owner, "feeBps");
    out.push({ step: "setFee", txId: (await escrow.call(owner, "setFee", [feeBps, treasury])).txId });
  }
  return out;
}

/** The ids of released deals in indexer transactions, oldest first, each once. */
export function releasedDeals(transactions) {
  const ids = new Set();
  for (const t of transactions)
    for (const log of t.logs ?? []) {
      const b = Buffer.from(log, "base64");
      if (b.subarray(0, 4).equals(RELEASED)) ids.add(b.subarray(4, 36).toString("hex"));
    }
  return [...ids];
}

/** Collects the fee of every deal that still owes one to `treasury`. */
export async function collectFees({ escrow, treasury, ids }) {
  const due = [];
  for (const id of ids) {
    const key = new Uint8Array(Buffer.from(id, "hex"));
    const [, , fee, feeTo] = await escrow.read(treasury, "owed", [key]);
    if (fee > 0n && feeTo === treasury.addr.toString()) due.push({ id, key, fee });
  }
  // One deal per call: a group holds 16 transactions, and each deal adds references.
  const out = [];
  for (const d of due) out.push({ id: d.id, fee: d.fee, txId: (await escrow.call(treasury, "claimFees", [[d.key]])).txId });
  return out;
}

/** Deploys the lab asset's faucet (contracts/faucet) and fills it with `amount` units from `owner`. */
export async function deployFaucet(algod, { owner, budgetAppId, assetId, amount }) {
  const faucet = await LabApp.deploy({
    algod, dir: join(LAB, "build/avm/FC-lab-faucet"), name: "LabAssetFaucet", creator: owner, budgetAppId,
    // Its own minimum balance, the asset's, and a little to spare. Callers pay every fee.
    fundMicroAlgos: 300_000, postInitArgs: [owner.addr.toString(), assetAddress(assetId)],
  });
  await faucet.call(owner, "open");
  const { txid } = await transferAsset(algod, { from: owner, to: faucet.escrowAddress, assetId, amount });
  return { faucet, fillTxId: txid };
}
