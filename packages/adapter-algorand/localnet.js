// Network access for the lab: network guard, disposable accounts, time control.
//
// Every write goes through assertLabNetwork() first. By default only the lab's
// own DevMode private network (genesis id "aclab-v1", created by
// scripts/localnet/template.json) is accepted; MainNet, TestNet and BetaNet are
// refused by id and by hash even if someone points ALGOD_URL at them.
//
// A public network is accepted only when it is named twice, on purpose:
//   AGENTCITY_ALGORAND_NET=testnet  and  AGENTCITY_ALGORAND_PUBLIC_OK=testnet
//   AGENTCITY_ALGORAND_NET=mainnet  and  AGENTCITY_ALGORAND_PUBLIC_OK=mainnet-real-funds
// and then only that one network, checked by genesis id and hash. The public
// run (scripts/public-net-run.js) is the only caller that sets them.
//
// LocalNet accounts are generated in memory and funded from the network's
// faucet wallet through `goal`. No mnemonic or secret key is ever written to
// the repository or logged.
import algosdk from "algosdk";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const LAB = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const NODE_DIR = join(LAB, ".tools/net/Node");
const GOAL = join(LAB, ".tools/algorand/bin/goal");

export const ALLOWED_GENESIS_IDS = new Set(["aclab-v1"]);
const REFUSED_GENESIS = new Map([
  ["mainnet-v1.0", "wGHE2Pwdvd7S12BL5FaOP20EGYesN73ktiC1qzkkit8="],
  ["testnet-v1.0", "SGO1GKSzyE7IEPItTxCByw9x8FmnrCDexi9/cOUJOiI="],
  ["betanet-v1.0", "mFgazF+2uRS1tMiL9dsj01hJGySEmPN28B/TjjvpVW0="],
]);

/** Public networks the lab may opt into, with the confirmation each one needs. */
export const PUBLIC_NETWORKS = Object.freeze({
  testnet: { genesisId: "testnet-v1.0", confirm: "testnet", algod: "https://testnet-api.algonode.cloud" },
  mainnet: { genesisId: "mainnet-v1.0", confirm: "mainnet-real-funds", algod: "https://mainnet-api.algonode.cloud" },
});

/** "localnet", or the public network both opt-in variables name. Throws on a half opt-in. */
export function labNetworkName(env = process.env) {
  const net = env.AGENTCITY_ALGORAND_NET ?? "localnet";
  if (net === "localnet") return net;
  const pub = PUBLIC_NETWORKS[net];
  if (!pub) throw new Error(`unknown AGENTCITY_ALGORAND_NET ${net}`);
  if (env.AGENTCITY_ALGORAND_PUBLIC_OK !== pub.confirm) {
    throw new Error(`${net} needs AGENTCITY_ALGORAND_PUBLIC_OK=${pub.confirm}`);
  }
  return net;
}

const NET = labNetworkName();
const ALGOD_URL = process.env.ALGOD_URL ?? (NET === "localnet" ? "http://127.0.0.1:4001" : PUBLIC_NETWORKS[NET].algod);

export function algodClient() {
  const token = NET === "localnet" ? readFileSync(join(NODE_DIR, "algod.token"), "utf8").trim() : "";
  const url = new URL(ALGOD_URL);
  return new algosdk.Algodv2(token, `${url.protocol}//${url.hostname}`, url.port);
}

/** Throws unless algod reports the lab network. Returns { genesisId, genesisHash }. */
export async function assertLabNetwork(algod) {
  const v = await algod.versionsCheck().do();
  const genesisId = v.genesisId;
  const genesisHash = Buffer.from(v.genesisHashB64).toString("base64");
  if (NET !== "localnet") {
    const want = PUBLIC_NETWORKS[NET].genesisId;
    if (genesisId !== want || genesisHash !== REFUSED_GENESIS.get(want)) throw new Error(`expected ${want}, algod reports ${genesisId} ${genesisHash}`);
    return { genesisId, genesisHash };
  }
  for (const [id, hash] of REFUSED_GENESIS) {
    if (genesisId === id || genesisHash === hash) throw new Error(`refusing to write to ${id}: the lab is LocalNet only`);
  }
  if (!ALLOWED_GENESIS_IDS.has(genesisId)) throw new Error(`genesis ${genesisId} is not on the lab allowlist`);
  return { genesisId, genesisHash };
}

function goal(args) {
  if (NET !== "localnet") throw new Error("goal and the faucet exist only on LocalNet");
  return execFileSync(GOAL, [...args, "-d", NODE_DIR], { encoding: "utf8" });
}

let faucetAddress;
function faucet() {
  faucetAddress ??= goal(["account", "list"]).trim().split("\n")[0].split(/\s+/)[2];
  return faucetAddress;
}

/** A fresh in-memory account funded with `microAlgos` from the lab faucet. */
export async function freshAccount(algod, microAlgos = 10_000_000) {
  await assertLabNetwork(algod);
  const acct = algosdk.generateAccount();
  const addr = acct.addr.toString();
  goal(["clerk", "send", "-a", String(microAlgos), "-f", faucet(), "-t", addr]);
  return acct;
}

/** Pays `microAlgos` from the faucet to any lab address (an application escrow, say). */
export async function fundAddress(algod, address, microAlgos) {
  await assertLabNetwork(algod);
  goal(["clerk", "send", "-a", String(microAlgos), "-f", faucet(), "-t", String(address)]);
}

/** The timestamp of the latest block, which is what block.timestamp reads in the next one. */
export async function latestTimestamp(algod) {
  const status = await algod.status().do();
  const block = await algod.block(status.lastRound).do();
  return Number(block.block.header.timestamp);
}

async function setBlockOffset(seconds) {
  if (NET !== "localnet") throw new Error("block time can be moved only on LocalNet");
  const res = await fetch(`${ALGOD_URL}/v2/devmode/blocks/offset/${seconds}`, {
    method: "POST",
    headers: { "X-Algo-API-Token": readFileSync(join(NODE_DIR, "algod.token"), "utf8").trim() },
  });
  if (!res.ok) throw new Error(`devmode offset failed: ${res.status} ${await res.text()}`);
}

async function tick(algod, acct, note) {
  const sp = await algod.getTransactionParams().do();
  const txn = algosdk.makePaymentTxnWithSuggestedParamsFromObject({
    sender: acct.addr,
    receiver: acct.addr,
    amount: 0,
    note: new TextEncoder().encode(note),
    suggestedParams: sp,
  });
  const { txid } = await algod.sendRawTransaction(txn.signTxn(acct.sk)).do();
  await algosdk.waitForConfirmation(algod, txid, 4);
}

/**
 * Observed DevMode semantics (go-algorand 5.1.2): once an offset is set, every
 * new block's timestamp is the previous block's plus the offset; 0 freezes the
 * clock. freezeClock() makes block.timestamp deterministic for a test run.
 */
export async function freezeClock() {
  await setBlockOffset(0);
}

/**
 * Commits one block whose timestamp is exactly `ts` (it must not be in the
 * past), then freezes the clock there. block.timestamp in the next call
 * (puya-sol reads global LatestTimestamp) is then exactly `ts`.
 */
export async function warpTo(algod, ts, anyFundedAccount) {
  await assertLabNetwork(algod);
  const latest = await latestTimestamp(algod);
  if (ts < latest) throw new Error(`cannot warp back from ${latest} to ${ts}`);
  await setBlockOffset(ts - latest);
  await tick(algod, anyFundedAccount, `warp ${ts}`);
  await setBlockOffset(0);
  return latestTimestamp(algod);
}

