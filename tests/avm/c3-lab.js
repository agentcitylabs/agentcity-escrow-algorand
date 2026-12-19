// Shared setup for the C3 (ASA and microAlgo) suites on LocalNet.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { join } from "node:path";
import algosdk from "algosdk";
import { algodClient, assertLabNetwork, freezeClock, freshAccount, latestTimestamp, LAB } from "../../packages/adapter-algorand/localnet.js";
import { LabApp, deployBudgetApp, accountAlgo, ZERO_ADDRESS } from "../../packages/adapter-algorand/app.js";
import { assetAddress, assetHolding, createAsset, optInAsset, transferAsset } from "../../packages/adapter-algorand/asa.js";

export const DAY = 86400;
export const FEE_BPS = 250n;
export const ALGO = ZERO_ADDRESS; // the escrow's native sentinel: microAlgos
export const Status = { None: 0n, Funded: 1n, Accepted: 2n, Released: 3n, Refunded: 4n };
export const A = (acct) => acct.addr.toString();
export const DIR = join(LAB, "build/avm/C3-escrow-asa");

export async function rejects(promise, errorName) {
  try {
    await promise;
  } catch (e) {
    if (errorName && e.errorName !== errorName) throw new Error(`expected ${errorName}, got ${e.errorName ?? "unmapped"}: ${e.message}`);
    return e;
  }
  throw new Error(`expected ${errorName ?? "a rejection"}, but the call succeeded`);
}

/** Decodes the one event `name` (ARC-28) among a call's logs into { field: value }. */
export function event(app, logs, name) {
  const ev = app.spec.methods.flatMap((m) => m.events ?? []).find((e) => e.name === name);
  const types = ev.args.map((a) => a.type).join(",");
  const selector = createHash("sha512-256").update(`${name}(${types})`).digest().subarray(0, 4);
  const found = logs.filter((l) => l.subarray(0, 4).equals(selector));
  assert.equal(found.length, 1, `exactly one ${name} event`);
  const values = algosdk.ABIType.from(`(${types})`).decode(new Uint8Array(found[0]).slice(4));
  return Object.fromEntries(ev.args.map((a, i) => [a.name, values[i]]));
}

/** A lab with one C3 escrow, one asset without issuer powers, and people who hold it. */
export async function makeLab({ fund = 1_000_000, names = ["owner", "arbiter", "treasury", "client", "payee", "attacker"], optIn = names } = {}) {
  const algod = algodClient();
  const net = await assertLabNetwork(algod);
  await freezeClock();
  const accounts = await Promise.all(names.map(() => freshAccount(algod, 100_000_000)));
  const p = Object.fromEntries(names.map((n, i) => [n, accounts[i]]));
  const budgetAppId = await deployBudgetApp(algod, p.owner);

  const lab = { algod, net, p, budgetAppId };
  lab.newEscrow = async (reserve = fund) =>
    LabApp.deploy({
      algod, dir: DIR, name: "AgentcityProjectEscrowAvm", creator: p.owner, budgetAppId, fundMicroAlgos: reserve,
      autoStorage: ["deposit", "setToken"], postInitArgs: [A(p.owner), A(p.arbiter), A(p.treasury), FEE_BPS],
    });
  /** Lists a token; the owner pays for the storage and, for a new asset, the opt-in. */
  lab.list = (escrow, token, { isNew = token !== ALGO, max = 0n } = {}) =>
    escrow.call(p.owner, "setToken", [token, true, max], { quote: { headroom: 1_000_000, newAssets: isNew ? 1 : 0 } });
  lab.newAsset = async (roles = {}) => {
    const assetId = await createAsset(algod, { creator: p.owner, ...roles });
    for (const n of optIn) if (n !== "owner") await optInAsset(algod, p[n], assetId);
    for (const n of names) if (n !== "owner" && optIn.includes(n)) await transferAsset(algod, { from: p.owner, to: p[n], assetId, amount: 1_000_000_000n });
    return { assetId, token: assetAddress(assetId) };
  };
  lab.terms = async (acceptIn = DAY, workFor = 7 * DAY) => {
    const acceptBy = BigInt((await latestTimestamp(algod)) + acceptIn);
    return { acceptBy, deliverBy: acceptBy + BigInt(workFor) };
  };
  /** Deposits on either track. `options` go to LabApp.call, so a test can break the group. */
  lab.deposit = async (escrow, asset, { amount = 1_000_000n, from = p.client, to = p.payee, t, ref = randomBytes(32), options = {} } = {}) => {
    t ??= await lab.terms();
    const principal = asset ? { assetTransfer: { assetId: asset.assetId, amount } } : { payment: Number(amount) };
    const result = await escrow.call(from, "deposit", [ref, A(to), asset?.token ?? ALGO, amount, t.acceptBy, t.deliverBy], {
      ...principal, quote: { headroom: 1_000_000 }, ...options,
    });
    return { id: Buffer.from(result.returnValue), ref, t, amount, result };
  };
  lab.deal = async (escrow, id) => {
    const [client, status, feeBps, acceptBy, payee, deliverBy, token, amount] = await escrow.read(p.owner, "deals", [id]);
    return { client, status, feeBps, acceptBy, payee, deliverBy, token, amount };
  };
  lab.owed = async (escrow, id) => {
    const [payee, client, fee, feeTo] = await escrow.read(p.owner, "owed", [id]);
    return { payee, client, fee, feeTo };
  };
  lab.held = (escrow, token) => escrow.read(p.owner, "held", [token]);
  /** What the escrow holds of a track, as it counts it: units, or spendable microAlgos. */
  lab.balance = async (escrow, asset) => {
    if (asset) return (await assetHolding(algod, escrow.escrowAddress, asset.assetId)) ?? 0n;
    const a = await accountAlgo(algod, escrow.escrowAddress);
    return a.amount - a.minBalance;
  };
  lab.boxes = async (escrow) => (await algod.getApplicationBoxes(escrow.appId).do()).boxes.length;
  return lab;
}
