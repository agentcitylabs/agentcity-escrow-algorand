// Non-production AVM settlement adapter for the escrow (lab only).
//
// - Off unless AGENTCITY_ALGORAND_LAB_ENABLED=true: every write is denied otherwise.
// - Writes only to the lab network (genesis allowlist in localnet.js) and only
//   to the one application id it was built for.
// - prepare() builds an unsigned intent and runs the policy checks; submit()
//   takes an approved intent, an idempotency key and a signer kept separate
//   from the agent runtime, and never resubmits a key it has already seen.
// - verifyReceipt() trusts nobody's word for success: it reads the order back
//   from application state and compares it with what the action should leave.
import { assertLabNetwork } from "./localnet.js";
import { ACTIONS, normalizeOrder } from "../settlement-core/index.js";

export const FLAG = "AGENTCITY_ALGORAND_LAB_ENABLED";

const EXPECTED_STATUS = { deposit: "Funded", accept: "Accepted", release: "Released", refund: "Refunded", cancel: "Refunded" };

export class AlgorandEscrowAdapter {
  /**
   * @param {{ algod, escrow: import("./app.js").LabApp, reader, feeCapMicroAlgos?: number, env?: Record<string,string|undefined> }} opts
   *   reader: any funded account used only to simulate read-only calls.
   */
  constructor({ algod, escrow, reader, feeCapMicroAlgos = 50_000, env = process.env }) {
    this.algod = algod;
    this.escrow = escrow;
    this.reader = reader;
    this.feeCap = feeCapMicroAlgos;
    this.env = env;
    this.journal = new Map(); // idempotencyKey -> TxRef
  }

  enabled() {
    return this.env[FLAG] === "true";
  }

  capabilities() {
    return Object.freeze({
      nativeValue: true,
      appToken: true,
      asa: false, // the escrow calls tokens through SafeERC20; an ASA is not an application
      dispute: false, // the source has no dispute or split path
      partialRelease: false,
      writes: this.enabled(),
    });
  }

  async network() {
    const { genesisId, genesisHash } = await assertLabNetwork(this.algod);
    return { vm: "avm", genesisId, genesisHash };
  }

  async getOrder(idHex) {
    const id = Buffer.from(idHex, "hex");
    const [client, status, feeBps, acceptBy, payee, deliverBy, token, amount] = await this.escrow.read(this.reader, "deals", [id]);
    return normalizeOrder({ id: idHex, client, payee, token, amount, status, feeBps, acceptBy, deliverBy });
  }

  /**
   * Builds an unsigned intent after policy checks.
   * @param {{ action: string, actorRole: string, actor: string, args: any[], payment?: number, expiresAt: number }} intent
   */
  async prepare(intent) {
    const network = await this.network();
    if (!ACTIONS[intent.action]) throw new Error(`unsupported action ${intent.action}`);
    if (!ACTIONS[intent.action].includes(intent.actorRole) && !ACTIONS[intent.action].includes("any-creditor")) {
      throw new Error(`role ${intent.actorRole} may not ${intent.action}`);
    }
    if (!Number.isInteger(intent.expiresAt) || intent.expiresAt <= Date.now() / 1000) throw new Error("intent expired");
    if (intent.payment !== undefined && intent.action !== "deposit") throw new Error("only deposit carries a payment");
    return Object.freeze({
      ...intent,
      network,
      appId: String(this.escrow.appId),
      method: intent.action,
      feeCapMicroAlgos: this.feeCap,
    });
  }

  /** Submits an approved intent once per idempotency key. Returns a TxRef. */
  async submit(approved, idempotencyKey, signer) {
    if (!this.enabled()) throw new Error(`${FLAG} is not "true": AVM writes are disabled`);
    if (!idempotencyKey) throw new Error("an idempotency key is required");
    if (this.journal.has(idempotencyKey)) return this.journal.get(idempotencyKey);
    const network = await this.network();
    if (network.genesisHash !== approved.network.genesisHash) throw new Error("network changed since the intent was prepared");
    if (approved.appId !== String(this.escrow.appId)) throw new Error("intent names another application");
    if (signer.addr.toString() !== approved.actor) throw new Error("signer is not the intent's actor");
    if (approved.expiresAt <= Date.now() / 1000) throw new Error("intent expired");
    const probe = await this.escrow.call(signer, approved.method, approved.args, { payment: approved.payment, dryRun: true });
    if (probe.failure) throw new Error(`simulation rejects the intent: ${probe.failure}`);
    if (probe.fees > approved.feeCapMicroAlgos) throw new Error(`fees ${probe.fees} exceed the cap ${approved.feeCapMicroAlgos}`);
    const r = await this.escrow.call(signer, approved.method, approved.args, { payment: approved.payment });
    const ref = { vm: "avm", genesisHash: network.genesisHash, txId: r.txId, appId: String(this.escrow.appId), round: String(r.round) };
    this.journal.set(idempotencyKey, ref);
    return { ...ref, returnValue: r.returnValue, fees: r.fees };
  }

  /** Confirms the transaction landed in this network and called this application. */
  async confirm(txRef) {
    const network = await this.network();
    if (txRef.genesisHash !== network.genesisHash) throw new Error("receipt is from another network");
    const info = await this.algod.pendingTransactionInformation(txRef.txId).do();
    const appId = String(info.txn.txn.applicationCall?.appIndex ?? "");
    if (appId !== String(this.escrow.appId)) throw new Error(`transaction called app ${appId}, not ${this.escrow.appId}`);
    if (!info.confirmedRound) throw new Error("not confirmed");
    return { confirmedRound: String(info.confirmedRound), appId };
  }

  /** Independent check: the order's state now is what `action` must leave. */
  async verifyReceipt(txRef, { action, orderIdHex }) {
    await this.confirm(txRef);
    const order = await this.getOrder(orderIdHex);
    return EXPECTED_STATUS[action] ? order.status === EXPECTED_STATUS[action] : true;
  }
}
