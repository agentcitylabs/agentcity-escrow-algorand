// Chain-neutral settlement types for the lab (JSDoc, no build step).
//
// The AVM is not forced into EVM abstractions: networks, accounts, assets and
// transaction references carry their own VM tag. Every on-chain integer is a
// bigint or a decimal string, never a JS number.

/**
 * @typedef {{ vm: "evm", chainId: string } | { vm: "avm", genesisId: string, genesisHash: string }} NetworkRef
 * @typedef {{ network: NetworkRef, address: string }} AccountRef
 * @typedef {{ vm: "evm", chainId: string, tokenAddress: string, decimals: number }
 *   | { vm: "avm", genesisHash: string, kind: "native" | "asa" | "app-token", id: string, decimals: number }} AssetRef
 * @typedef {{ vm: "evm", chainId: string, hash: string }
 *   | { vm: "avm", genesisHash: string, txId: string, appId: string, round?: string }} TxRef
 */

/** Order status names, in the escrow's enum order. */
export const STATUS = ["None", "Funded", "Accepted", "Released", "Refunded"];

/** Escrow actions and the role the source allows to take each one. */
export const ACTIONS = {
  deposit: ["client"],
  cancel: ["client"],
  accept: ["arbiter"],
  release: ["arbiter", "client"],
  refund: ["arbiter", "payee"],
  withdraw: ["any-creditor"],
};

/** A normalized, chain-neutral view of one escrow order. */
export function normalizeOrder({ id, client, payee, token, amount, status, feeBps, acceptBy, deliverBy }) {
  return {
    id,
    client,
    payee,
    token,
    amount: String(amount),
    status: STATUS[Number(status)] ?? `Unknown(${status})`,
    feeBps: String(feeBps),
    acceptBy: String(acceptBy),
    deliverBy: String(deliverBy),
  };
}

/** The Job Market receipt the lab renders at the end of a run. */
export function renderReceipt({ network, order, events, workProof, generatedAt }) {
  return {
    schema: "agentcity.lab.job-receipt.v1",
    labOnly: true,
    network,
    order,
    events,
    workProof,
    generatedAt,
    disclaimers: [
      "LocalNet only: application and transaction ids are resettable and not publicly verifiable.",
      "Synthetic job and identity fixtures; no real agent, funds or ownership claim.",
    ],
  };
}
