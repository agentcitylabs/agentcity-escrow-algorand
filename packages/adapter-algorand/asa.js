// Lab assets (ASAs): create, opt in, move, freeze, claw back, read a holding.
import algosdk from "algosdk";
import { assertLabNetwork } from "./localnet.js";
import { signTxn } from "./signer.js";
import { solidityAppAddress } from "./app.js";

/** An asset as the escrow names it: bzero24 ++ itob(id), the form applications use too. */
export const assetAddress = solidityAppAddress;

async function send(algod, txn, signer) {
  await assertLabNetwork(algod);
  const { txid } = await algod.sendRawTransaction(signTxn(txn, signer)).do();
  return { txid, info: await algosdk.waitForConfirmation(algod, txid, 8) };
}

const addr = (a) => (typeof a === "string" ? a : a.addr.toString());

/** Creates a synthetic asset. `freeze` and `clawback` are accounts, or undefined for none. */
export async function createAsset(algod, { creator, total = 1_000_000_000_000n, decimals = 6, freeze, clawback }) {
  const { info } = await send(
    algod,
    algosdk.makeAssetCreateTxnWithSuggestedParamsFromObject({
      sender: creator.addr,
      total,
      decimals,
      defaultFrozen: false,
      unitName: "AC-LAB",
      assetName: "AgentCity Lab Asset",
      manager: creator.addr,
      freeze: freeze?.addr,
      clawback: clawback?.addr,
      suggestedParams: await algod.getTransactionParams().do(),
    }),
    creator,
  );
  return Number(info.assetIndex);
}

/** `from` sends `amount` units to `to`; with `clawbackOf`, takes them from that address instead. */
export async function transferAsset(algod, { from, to, assetId, amount, clawbackOf }) {
  return send(
    algod,
    algosdk.makeAssetTransferTxnWithSuggestedParamsFromObject({
      sender: from.addr,
      receiver: addr(to),
      assetIndex: assetId,
      amount,
      assetSender: clawbackOf ? addr(clawbackOf) : undefined,
      suggestedParams: await algod.getTransactionParams().do(),
    }),
    from,
  );
}

export const optInAsset = (algod, acct, assetId) => transferAsset(algod, { from: acct, to: acct, assetId, amount: 0n });

export async function freezeAsset(algod, { freezer, target, assetId, frozen }) {
  return send(
    algod,
    algosdk.makeAssetFreezeTxnWithSuggestedParamsFromObject({
      sender: freezer.addr,
      freezeTarget: addr(target),
      assetIndex: assetId,
      frozen,
      suggestedParams: await algod.getTransactionParams().do(),
    }),
    freezer,
  );
}

/** Units held, or null when the account has not opted in. */
export async function assetHolding(algod, address, assetId) {
  const info = await algod.accountInformation(addr(address)).do();
  const h = (info.assets ?? []).find((a) => Number(a.assetId) === Number(assetId));
  return h ? BigInt(h.amount) : null;
}
