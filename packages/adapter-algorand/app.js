// Deploying and calling puya-sol applications from their ARC-56 specs.
//
// Each call is first simulated with unnamed resources allowed, to learn which
// boxes, applications and accounts it touches and how much opcode budget it
// needs. The real group then names those resources explicitly and adds padding
// calls to a trivial budget application, as the upstream puya-sol test harness
// does. A call that fails is sent anyway (unless dryRun), so a rejection is
// observed from algod itself, and nothing in state can have changed.
import algosdk from "algosdk";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertLabNetwork, LAB } from "./localnet.js";
import { signTxn } from "./signer.js";

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function decodeVlq(segment) {
  const out = [];
  let value = 0;
  let shift = 0;
  for (const ch of segment) {
    let d = B64.indexOf(ch);
    const more = d & 32;
    d &= 31;
    value += d << shift;
    if (more) shift += 5;
    else {
      out.push(value & 1 ? -(value >> 1) : value >> 1);
      value = 0;
      shift = 0;
    }
  }
  return out;
}

/**
 * pc -> error name, from the TEAL puya writes (`err // BadDeadline`) and the
 * source map `goal clerk compile -m` produces for it. A second source beside
 * ARC-56 sourceInfo; tests/avm/repros.test.js checks that the two agree. Returns an empty map if goal is unavailable.
 */
export function pcErrorsFromTeal(dir, name) {
  const teal = join(dir, `${name}.approval.teal`);
  const goal = join(LAB, ".tools/algorand/bin/goal");
  const map = new Map();
  if (!existsSync(teal) || !existsSync(goal)) return map;
  const tmp = mkdtempSync(join(tmpdir(), "aclab-"));
  const bin = join(tmp, "a.bin");
  execFileSync(goal, ["clerk", "compile", "-m", "-o", bin, teal], { stdio: "ignore" });
  const assembled = readFileSync(bin);
  if (!assembled.equals(readFileSync(join(dir, `${name}.approval.bin`)))) return map; // only trust an identical assembly
  const lines = readFileSync(teal, "utf8").split("\n");
  const { mappings } = JSON.parse(readFileSync(`${bin}.map`, "utf8"));
  let line = 0;
  mappings.split(";").forEach((seg, pc) => {
    if (seg) line += decodeVlq(seg)[2];
    const m = /^\s*err\s*\/\/\s*(.+?)\s*$/.exec(lines[line] ?? "");
    if (m) map.set(pc, m[1]);
  });
  return map;
}

const MIN_FEE = 1000;
const MAX_GROUP = 16;
const ASSET_MIN_BALANCE = 100_000;
const PAGE = 2048;
const RETURN_PREFIX = Buffer.from("151f7c75", "hex");

/** `bzero24 ++ itob(appId)`: an application's Solidity address in puya-sol's ARC-4 profile. */
export function solidityAppAddress(appId) {
  const b = Buffer.alloc(32);
  b.writeBigUInt64BE(BigInt(appId), 24);
  return algosdk.encodeAddress(b);
}
export const ZERO_ADDRESS = algosdk.encodeAddress(Buffer.alloc(32));

async function confirm(algod, txid) {
  return algosdk.waitForConfirmation(algod, txid, 8);
}

function countInner(result) {
  const inner = result?.txnResult?.innerTxns ?? result?.innerTxns ?? [];
  return inner.reduce((n, t) => n + 1 + countInner(t), 0);
}

/** Lowest common denominator for errors: algod message plus the ARC-56 error name at its pc, if any. */
export class AvmCallError extends Error {
  constructor(message, { errorName, pc, raw }) {
    super(message);
    this.errorName = errorName;
    this.pc = pc;
    this.raw = raw;
  }
}

/** The trivial approve-everything program (`#pragma version 13; pushint 1`) used to pool opcode budget. */
export async function deployBudgetApp(algod, sender) {
  await assertLabNetwork(algod);
  const prog = new Uint8Array([0x0d, 0x81, 0x01]);
  const sp = await algod.getTransactionParams().do();
  const txn = algosdk.makeApplicationCreateTxnFromObject({
    sender: sender.addr,
    suggestedParams: sp,
    onComplete: algosdk.OnApplicationComplete.NoOpOC,
    approvalProgram: prog,
    clearProgram: prog,
    numGlobalInts: 0,
    numGlobalByteSlices: 0,
    numLocalInts: 0,
    numLocalByteSlices: 0,
  });
  const { txid } = await algod.sendRawTransaction(signTxn(txn, sender)).do();
  const res = await confirm(algod, txid);
  return Number(res.applicationIndex);
}

export class LabApp {
  constructor({ algod, spec, appId, budgetAppId, name, dir }) {
    this.algod = algod;
    this.spec = spec;
    this.appId = appId;
    this.budgetAppId = budgetAppId;
    this.name = name;
    this.escrowAddress = algosdk.getApplicationAddress(appId).toString();
    this.solidityAddress = solidityAppAddress(appId);
    this.methods = new Map(spec.methods.map((m) => [m.name, new algosdk.ABIMethod(m)]));
    this.pcErrors = new Map();
    for (const item of spec.sourceInfo?.approval?.sourceInfo ?? []) {
      if (item.errorMessage) for (const pc of item.pc) this.pcErrors.set(pc, item.errorMessage);
    }
    if (dir) for (const [pc, err] of pcErrorsFromTeal(dir, name)) if (!this.pcErrors.has(pc)) this.pcErrors.set(pc, err);
  }

  /** Creates the application from build/avm/<attempt>/<name>.*, funds it, and runs __postInit. */
  static async deploy({ algod, dir, name, creator, budgetAppId, fundMicroAlgos = 1_000_000, postInitArgs, autoStorage = [] }) {
    await assertLabNetwork(algod);
    const approval = readFileSync(join(dir, `${name}.approval.bin`));
    const clear = readFileSync(join(dir, `${name}.clear.bin`));
    const spec = JSON.parse(readFileSync(join(dir, `${name}.arc56.json`), "utf8"));
    const g = spec.state.schema.global;
    const l = spec.state.schema.local;
    const extraPages = Math.max(0, Math.ceil((approval.length + clear.length) / PAGE) - 1);
    if (extraPages > 3) throw new Error(`${name} needs ${extraPages} extra pages; the AVM allows 3`);
    const sp = await algod.getTransactionParams().do();
    const create = algosdk.makeApplicationCreateTxnFromObject({
      sender: creator.addr,
      suggestedParams: sp,
      onComplete: algosdk.OnApplicationComplete.NoOpOC,
      approvalProgram: approval,
      clearProgram: clear,
      numGlobalInts: g.ints,
      numGlobalByteSlices: g.bytes,
      numLocalInts: l.ints,
      numLocalByteSlices: l.bytes,
      extraPages,
    });
    const { txid } = await algod.sendRawTransaction(signTxn(create, creator)).do();
    const res = await confirm(algod, txid);
    const app = new LabApp({ algod, spec, appId: Number(res.applicationIndex), budgetAppId, name, dir });
    app.autoStorage = new Set(autoStorage);
    app.deployment = { createTxId: txid, createRound: Number(res.confirmedRound), extraPages, approvalBytes: approval.length };
    if (fundMicroAlgos > 0) {
      const pay = algosdk.makePaymentTxnWithSuggestedParamsFromObject({
        sender: creator.addr,
        receiver: app.escrowAddress,
        amount: fundMicroAlgos,
        suggestedParams: await algod.getTransactionParams().do(),
      });
      const p = await algod.sendRawTransaction(signTxn(pay, creator)).do();
      await confirm(algod, p.txid);
      app.deployment.fundTxId = p.txid;
    }
    if (app.methods.has("__postInit")) {
      const r = await app.call(creator, "__postInit", postInitArgs ?? []);
      app.deployment.postInitTxId = r.txId;
    }
    return app;
  }

  method(name) {
    const m = this.methods.get(name);
    if (!m) throw new Error(`${this.name} has no method ${name}`);
    return m;
  }

  appCallTxn(sender, name, args, sp, extra = {}) {
    const m = this.method(name);
    const appArgs = [m.getSelector(), ...m.args.map((a, i) => a.type.encode(args[i]))];
    return algosdk.makeApplicationNoOpTxnFromObject({
      sender: sender.addr,
      suggestedParams: { ...sp, flatFee: true, fee: BigInt(extra.fee ?? MIN_FEE) },
      appIndex: this.appId,
      appArgs,
      ...extra.refs,
    });
  }

  budgetTxn(sender, sp, i, refs = {}) {
    return algosdk.makeApplicationNoOpTxnFromObject({
      sender: sender.addr,
      suggestedParams: { ...sp, flatFee: true, fee: BigInt(MIN_FEE) },
      appIndex: this.budgetAppId,
      appArgs: [new Uint8Array([i])],
      ...refs,
    });
  }

  /**
   * The principal of a call, in the order a contract can read it: the asset
   * transfer first, then the payment right before the call (msg.value). `note` tells
   * two otherwise identical transactions in one group apart.
   */
  principalTxns(sender, sp, { payment, assetTransfer, note }) {
    const suggestedParams = { ...sp, flatFee: true, fee: BigInt(MIN_FEE) };
    const txns = [];
    if (assetTransfer) {
      txns.push(
        algosdk.makeAssetTransferTxnWithSuggestedParamsFromObject({
          sender: (assetTransfer.from ?? sender).addr,
          receiver: assetTransfer.receiver ?? this.escrowAddress,
          assetIndex: assetTransfer.assetId,
          amount: assetTransfer.amount,
          closeRemainderTo: assetTransfer.closeTo,
          assetSender: assetTransfer.clawbackOf,
          rekeyTo: assetTransfer.rekeyTo,
          note,
          suggestedParams,
        }),
      );
    }
    if (payment !== undefined) {
      txns.push(algosdk.makePaymentTxnWithSuggestedParamsFromObject({ sender: sender.addr, receiver: this.escrowAddress, amount: payment, note, suggestedParams }));
    }
    return txns;
  }

  decodeError(message) {
    const pcMatch = /pc=(\d+)/.exec(message ?? "");
    const pc = pcMatch ? Number(pcMatch[1]) : undefined;
    // Only trust the pc mapping when the failure is in this app's own program.
    const own = new RegExp(`app=${this.appId}\\b`).test(message ?? "") || !/app=\d+/.test(message ?? "");
    const errorName = pc !== undefined && own ? this.pcErrors.get(pc) : undefined;
    return { pc, errorName };
  }

  /**
   * How much this call would raise the application's minimum balance (box
   * deposits), from a simulate run with an execution trace of state changes.
   * Every box the program writes or deletes is priced from its final length and
   * the length it has on the ledger now: 2,500 + 400 per name and content byte.
   * `payment` and `assetTransfer` are the principal to send with the probe, as in
   * call(). `headroom` is extra microAlgos for the probe only, for a program that
   * cannot get as far as its writes without them. Opting the application into an
   * asset is not a box: `newAssets` counts those, at 100,000 each.
   */
  async quoteStorage(sender, name, args = [], { payment, assetTransfer, headroom = 0, newAssets = 0 } = {}) {
    const { algod } = this;
    await assertLabNetwork(algod);
    const sp = await algod.getTransactionParams().do();
    const probePayment = payment === undefined && !headroom ? undefined : BigInt(payment ?? 0) + BigInt(headroom);
    const pre = this.principalTxns(sender, sp, { payment: probePayment, assetTransfer });
    const pads = Array.from({ length: MAX_GROUP - pre.length - 1 }, (_, i) => this.budgetTxn(sender, sp, i));
    const group = [...pre, this.appCallTxn(sender, name, args, sp, { fee: MIN_FEE * 21 }), ...pads];
    algosdk.assignGroupID(group);
    const res = await algod
      .simulateTransactions(
        new algosdk.modelsv2.SimulateRequest({
          txnGroups: [new algosdk.modelsv2.SimulateRequestTransactionGroup({ txns: group.map((t) => algosdk.decodeSignedTransaction(signTxn(t, sender))) })],
          allowUnnamedResources: true,
          execTraceConfig: new algosdk.modelsv2.SimulateTraceConfig({ enable: true, stateChange: true }),
        }),
      )
      .do();
    const finalLen = new Map(); // hex name -> length, or -1 when deleted
    const walk = (trace) => {
      if (!trace) return;
      for (const step of trace.approvalProgramTrace ?? []) {
        for (const c of step.stateChanges ?? []) {
          if (c.appStateType !== "b") continue;
          const key = Buffer.from(c.key).toString("hex");
          finalLen.set(key, c.operation === "d" ? -1 : Buffer.from(c.newValue?.bytes ?? []).length);
        }
      }
      for (const t of trace.innerTrace ?? []) if (t.approvalProgramTrace) {/* other apps' boxes are not ours */}
    };
    walk(res.txnGroups[0].txnResults[pre.length].execTrace);
    let delta = newAssets * ASSET_MIN_BALANCE;
    const boxes = [];
    for (const [key, len] of finalLen) {
      const nameLen = key.length / 2;
      let before = -1;
      try {
        const b = await algod.getApplicationBoxByName(this.appId, Buffer.from(key, "hex")).do();
        before = b.value.length;
      } catch {
        before = -1;
      }
      const cost = (l) => (l < 0 ? 0 : 2500 + 400 * (nameLen + l));
      delta += cost(len) - cost(before);
      boxes.push({ name: key, before, after: len });
    }
    return { microAlgos: delta, boxes, failure: res.txnGroups[0].failureMessage ?? null };
  }

  /**
   * Calls `name` with `args` from `sender`. Options:
   *   payment: microAlgos to pay this app's escrow in the transaction right before the call (msg.value)
   *   assetTransfer: { assetId, amount } to send to this app's escrow, before the payment.
   *     Tests may also set from, receiver, closeTo, clawbackOf and rekeyTo.
   *   before: (suggestedParams) => transactions, replacing the payment and asset transfer
   *     entirely. Called more than once, so it must build fresh objects each time.
   *   cosigners: accounts that sign their own transactions in the group
   *   quote: options for quoteStorage when the method is in autoStorage
   *   dryRun: simulate only
   * Returns { txId, round, returnValue, fees, innerTxns, budgetConsumed, logs }.
   * Throws AvmCallError when the call is rejected.
   */
  async call(sender, name, args = [], { payment, dryRun = false, noBudgetPadding = false, extraInnerFees = 0, noAutoStorage = false, assetTransfer, before, cosigners = [], quote = {} } = {}) {
    const { algod } = this;
    await assertLabNetwork(algod);
    // Methods in autoStorage (C2.2's deposit) take the box deposits they create
    // in msg.value: quote them and add them to the payment.
    let storagePaid = 0;
    if (this.autoStorage?.has(name) && !noAutoStorage) {
      storagePaid = (await this.quoteStorage(sender, name, args, { payment, assetTransfer, ...quote })).microAlgos;
      if (storagePaid > 0) payment = (payment ?? 0) + storagePaid;
    }
    const sp = await algod.getTransactionParams().do();
    // A factory, not a list: assignGroupID writes the group into a transaction,
    // so the probe and the real group must each get fresh objects.
    const makePre = () => (before ? before(sp) : this.principalTxns(sender, sp, { payment, assetTransfer }));
    const signers = new Map(cosigners.map((a) => [a.addr.toString(), a]));
    const sign = (t) => signTxn(t, signers.get(t.sender.toString()) ?? sender);
    const pre = makePre();

    // 1. Probe: generous fee, maximum padding, unnamed resources allowed.
    const probePad = MAX_GROUP - pre.length - 1;
    // Enough pooled fee for 20 inner transactions, and small enough that a
    // lightly funded sender is not refused for overspending before the program runs.
    const probeMain = this.appCallTxn(sender, name, args, sp, { fee: MIN_FEE * 21 });
    const probeGroup = [...pre, probeMain, ...Array.from({ length: probePad }, (_, i) => this.budgetTxn(sender, sp, i))];
    algosdk.assignGroupID(probeGroup);
    const probe = await algod
      .simulateTransactions(
        new algosdk.modelsv2.SimulateRequest({
          txnGroups: [
            new algosdk.modelsv2.SimulateRequestTransactionGroup({
              txns: probeGroup.map((t) => algosdk.decodeSignedTransaction(sign(t))),
            }),
          ],
          allowUnnamedResources: true,
        }),
      )
      .do();
    const pg = probe.txnGroups[0];
    const mainIdx = pre.length;
    const mainResult = pg.txnResults[mainIdx];
    const innerTxns = countInner(mainResult);
    const budgetConsumed = Number(pg.appBudgetConsumed ?? 0);

    // 2. Collect the resources the probe touched (group level and per transaction).
    const boxes = new Map();
    const apps = new Set();
    const accounts = new Set();
    const assets = new Set();
    const holdings = new Map(); // an account and an asset that one transaction must name together
    const collect = (u) => {
      if (!u) return;
      for (const b of u.boxes ?? []) boxes.set(`${b.app}:${Buffer.from(b.name).toString("hex")}`, { app: Number(b.app), name: b.name });
      for (const a of u.apps ?? []) apps.add(Number(a));
      for (const a of u.accounts ?? []) accounts.add(a.toString());
      for (const a of u.assets ?? []) assets.add(Number(a));
      for (const h of u.assetHoldings ?? []) holdings.set(`${h.account}:${h.asset}`, { account: h.account.toString(), asset: Number(h.asset) });
    };
    collect(pg.unnamedResourcesAccessed);
    for (const r of pg.txnResults) collect(r.unnamedResourcesAccessed);
    apps.delete(this.budgetAppId);

    // 3. Spread the references over padding transactions (at most 8 per transaction, 4 accounts).
    const refSlots = [];
    for (const h of holdings.values()) {
      accounts.delete(h.account);
      assets.delete(h.asset);
      refSlots.push({ kind: "holding", h });
    }
    for (const a of accounts) refSlots.push({ kind: "account", a });
    for (const a of assets) refSlots.push({ kind: "asset", a });
    for (const a of apps) refSlots.push({ kind: "app", a });
    for (const b of boxes.values()) refSlots.push({ kind: "box", b });
    const pads = [];
    let cur = null;
    for (const r of refSlots) {
      if (!cur || cur.count >= (r.kind === "holding" ? 7 : 8) || ((r.kind === "account" || r.kind === "holding") && cur.accounts.length >= 4)) {
        cur = { count: 0, accounts: [], foreignApps: [], foreignAssets: [], boxes: [] };
        pads.push(cur);
      }
      if (r.kind === "account") cur.accounts.push(r.a);
      if (r.kind === "asset") cur.foreignAssets.push(r.a);
      if (r.kind === "holding") {
        cur.accounts.push(r.h.account);
        cur.foreignAssets.push(r.h.asset);
        cur.count++;
      }
      if (r.kind === "app") cur.foreignApps.push(r.a);
      if (r.kind === "box") {
        cur.boxes.push({ appIndex: r.b.app, name: r.b.name });
        // A padding transaction calls the budget app, so the box's own app must be named too.
        if (!cur.foreignApps.includes(r.b.app)) {
          cur.foreignApps.push(r.b.app);
          cur.count++;
        }
      }
      cur.count++;
    }
    const callsNeeded = Math.ceil(budgetConsumed / 700);
    const appCallsWithoutPads = 1;
    // noBudgetPadding: name the resources but add no calls for opcode budget, to test a budget failure.
    while (!noBudgetPadding && pads.length + appCallsWithoutPads < callsNeeded) pads.push({ accounts: [], foreignApps: [], foreignAssets: [], boxes: [] });
    if (pre.length + 1 + pads.length > MAX_GROUP) {
      throw new Error(`${name} needs ${pre.length + 1 + pads.length} transactions; a group holds ${MAX_GROUP}`);
    }

    // 4. The real group. Large transactions (a Falcon key and signature are
    // ~3 KB) cost more than the minimum fee; algod names the group's required
    // fee when it refuses one. A refusal commits nothing, so the group is
    // rebuilt with the difference and sent again, on the success and the
    // failure path alike (a fee refusal must not mask the program's own error).
    // extraInnerFees: inner calls a failing probe never reached (they ran after the
    // failure point) are not counted, so a test can pay for them up front and
    // see the program's own refusal rather than a fee refusal.
    const mainFee = MIN_FEE * (1 + innerTxns + extraInnerFees);
    const build = (topUp) => {
      const g = [
        ...makePre(),
        this.appCallTxn(sender, name, args, sp, { fee: mainFee + topUp }),
        ...pads.map((p, i) => this.budgetTxn(sender, sp, i, { accounts: p.accounts, foreignApps: p.foreignApps, foreignAssets: p.foreignAssets, boxes: p.boxes })),
      ];
      if (g.length > 1) algosdk.assignGroupID(g);
      return g;
    };
    let group = build(0);
    let feeTopUp = 0;
    const send = async (g) => {
      try {
        await algod.sendRawTransaction(g.map(sign)).do();
        return null;
      } catch (e) {
        return e?.response?.body?.message ?? e.message;
      }
    };
    let refusal = dryRun ? null : await send(group);
    const need = refusal && /txgroup with ([\d.]+)mA fees is less than ([\d.]+)mA/.exec(refusal);
    if (need) {
      feeTopUp = Math.ceil(Number(need[2]) * 1000) - Math.round(Number(need[1]) * 1000);
      group = build(feeTopUp);
      refusal = await send(group);
    }
    const signed = group.map(sign);
    const signedBytes = signed.reduce((n, b) => n + b.length, 0);
    const mainSignedBytes = signed[pre.length].length;
    const txId = group[pre.length].txID();
    const fees = group.reduce((s, t) => s + Number(t.fee), 0);

    if (dryRun) return { txId, simulated: true, failure: pg.failureMessage, innerTxns, budgetConsumed, fees };
    if (refusal) {
      const { pc, errorName } = this.decodeError(refusal);
      throw new AvmCallError(refusal, { errorName, pc, raw: { simulateFailure: pg.failureMessage, failedAt: pg.failedAt, feeTopUp } });
    }
    if (pg.failureMessage) throw new Error(`simulate said ${name} fails (${pg.failureMessage}) but algod accepted it`);

    const res = await confirm(algod, txId);
    const info = await algod.pendingTransactionInformation(txId).do();
    const logs = (info.logs ?? []).map((l) => Buffer.from(l));
    let returnValue;
    const m = this.method(name);
    const last = logs.at(-1);
    if (m.returns.type !== "void" && last && last.subarray(0, 4).equals(RETURN_PREFIX)) {
      // A fresh Uint8Array: algosdk 3.9.0 mis-decodes dynamic types from a Buffer view with a byteOffset.
      returnValue = m.returns.type.decode(new Uint8Array(last).slice(4));
    }
    return {
      txId,
      round: Number(res.confirmedRound),
      returnValue,
      fees,
      feeTopUp,
      groupSize: group.length,
      signedBytes,
      mainSignedBytes,
      innerTxns,
      budgetConsumed,
      logs,
      storagePaid,
    };
  }

  /** A read-only call: simulated, never sent. */
  async read(sender, name, args = []) {
    const { algod } = this;
    const sp = await algod.getTransactionParams().do();
    const main = this.appCallTxn(sender, name, args, sp, { fee: MIN_FEE * 16 });
    const pads = Array.from({ length: 4 }, (_, i) => this.budgetTxn(sender, sp, i));
    const group = [main, ...pads];
    algosdk.assignGroupID(group);
    const res = await algod
      .simulateTransactions(
        new algosdk.modelsv2.SimulateRequest({
          txnGroups: [
            new algosdk.modelsv2.SimulateRequestTransactionGroup({
              txns: group.map((t) => algosdk.decodeSignedTransaction(signTxn(t, sender))),
            }),
          ],
          allowUnnamedResources: true,
        }),
      )
      .do();
    const g = res.txnGroups[0];
    if (g.failureMessage) {
      const { pc, errorName } = this.decodeError(g.failureMessage);
      throw new AvmCallError(g.failureMessage, { pc, errorName, raw: {} });
    }
    const logs = g.txnResults[0].txnResult.logs ?? [];
    return this.method(name).returns.type.decode(new Uint8Array(logs.at(-1)).slice(4));
  }
}

/** Account balance and minimum balance in microAlgos. */
export async function accountAlgo(algod, address) {
  const info = await algod.accountInformation(address).do();
  return { amount: BigInt(info.amount), minBalance: BigInt(info.minBalance) };
}
