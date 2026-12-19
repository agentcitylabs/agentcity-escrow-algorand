// Seeded random state-machine traces against the escrow on the AVM, LocalNet.
//
// The AVM counterpart of a stateful fuzz test. A seeded generator picks
// actions (deposit, accept, release, cancel, refund, withdraw, time warps) with
// random actors, deals, tokens, amounts and deadlines, valid and invalid
// alike. A plain JavaScript model of the escrow's rules predicts each outcome
// (success or the exact error name). After every step the trace compares the
// model with the application's real state: every deal's status, held[] for
// both tracks, every credit, token balances, and two invariants:
//   token balance of the escrow >= held[token]
//   spendable Algo of the escrow >= held[native]
//
// Reproduce a run with TRACE_SEED and TRACE_STEPS; ESCROW_ATTEMPT picks the build.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { algodClient, assertLabNetwork, freezeClock, freshAccount, latestTimestamp, warpTo, LAB } from "../../packages/adapter-algorand/localnet.js";
import { LabApp, deployBudgetApp, accountAlgo, ZERO_ADDRESS } from "../../packages/adapter-algorand/app.js";
import { record, flush } from "../../packages/adapter-algorand/evidence.js";

const SEED = Number(process.env.TRACE_SEED ?? 20261218) >>> 0;
const STEPS = Number(process.env.TRACE_STEPS ?? 80);
const ATTEMPT = process.env.ESCROW_ATTEMPT ?? "C2.2-escrow-arc4-depositor-storage";
const TRACK = ATTEMPT.split("-")[0];
// C2.2 takes the box deposits a deposit creates in msg.value; the harness quotes and pays them.
const AUTO_STORAGE = TRACK === "C2.2" ? ["deposit"] : [];
const ESCROW_DIR = join(LAB, "build/avm", ATTEMPT);
const TOKENS_DIR = join(LAB, "build/avm/FX-lab-tokens-arc4-evm-routes");

const DAY = 86400;
const BDAY = BigInt(DAY);
const FEE_BPS = 250n;
const ETH = ZERO_ADDRESS;
const S = { None: 0n, Funded: 1n, Accepted: 2n, Released: 3n, Refunded: 4n };
const MINTED = 50_000_000n;

/** mulberry32: small, well known, deterministic from a 32-bit seed. */
function rng(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (lo, hi) => lo + Math.floor(next() * (hi - lo + 1));
  const pick = (xs) => xs[Math.floor(next() * xs.length)];
  const bytes = (n) => Buffer.from(Array.from({ length: n }, () => int(0, 255)));
  const weighted = (table) => {
    const total = table.reduce((s, [, w]) => s + w, 0);
    let r = next() * total;
    for (const [v, w] of table) if ((r -= w) < 0) return v;
    return table[table.length - 1][0];
  };
  return { next, int, pick, bytes, weighted };
}

let algod, net, budgetAppId, escrow, token;
let people; // name -> account
const A = (acct) => acct.addr.toString();

before(async () => {
  algod = algodClient();
  net = await assertLabNetwork(algod);
  await freezeClock();
  const names = ["owner", "arbiter", "treasury", "alice", "bob", "carol"];
  const accts = await Promise.all(names.map(() => freshAccount(algod, 100_000_000)));
  people = Object.fromEntries(names.map((n, i) => [n, accts[i]]));
  budgetAppId = await deployBudgetApp(algod, people.owner);
  token = await LabApp.deploy({ algod, dir: TOKENS_DIR, name: "LabToken", creator: people.owner, budgetAppId, fundMicroAlgos: 3_000_000 });
  // Enough Algo reserve for every box the trace can create, so no step is refused for storage.
  escrow = await LabApp.deploy({
    algod,
    dir: ESCROW_DIR,
    name: "AgentcityProjectEscrow",
    autoStorage: AUTO_STORAGE,
    creator: people.owner,
    budgetAppId,
    fundMicroAlgos: 30_000_000,
    postInitArgs: [A(people.owner), A(people.arbiter), A(people.treasury), FEE_BPS],
  });
  await escrow.call(people.owner, "setToken", [token.solidityAddress, true, 0n]);
  await escrow.call(people.owner, "setToken", [ETH, true, 0n]);
  for (const n of ["alice", "bob", "carol"]) await token.call(people.owner, "mint", [A(people[n]), MINTED]);
});
after(() => console.log(`evidence: ${flush(`escrow-traces-avm-${TRACK}`)}`));

/** The escrow's rules, as the Solidity source states them. */
class Model {
  constructor() {
    this.deals = new Map(); // idHex -> { client, payee, token, amount, status, feeBps, acceptBy, deliverBy }
    this.held = { [ETH]: 0n, tok: 0n };
    this.credits = new Map(); // `${name}|${tokKey}` -> bigint
    this.tokenBal = { alice: MINTED, bob: MINTED, carol: MINTED };
    this.refs = new Map(); // `${client}|${refHex}` -> idHex
  }
  credit(name, tk) {
    return this.credits.get(`${name}|${tk}`) ?? 0n;
  }
  addCredit(name, tk, v) {
    this.credits.set(`${name}|${tk}`, this.credit(name, tk) + v);
  }
  deal(id) {
    return this.deals.get(id) ?? { client: null, status: S.None };
  }
  deposit(now, sender, { payee, tk, amount, acceptBy, deliverBy, refKey }) {
    if (payee === sender) return "BadAddress";
    if (amount === 0n) return "BadAmount";
    if (acceptBy <= now || acceptBy > now + 30n * BDAY) return "BadDeadline";
    if (deliverBy < acceptBy + BDAY || deliverBy > acceptBy + 90n * BDAY) return "BadDeadline";
    if (this.refs.has(`${sender}|${refKey}`)) return "DealExists";
    return null;
  }
  accept(now, sender, id) {
    if (sender !== "arbiter") return "NotAllowed";
    const d = this.deal(id);
    if (d.status !== S.Funded) return "WrongStatus";
    if (now > d.acceptBy) return "TooLate";
    return null;
  }
  release(now, sender, id) {
    const d = this.deal(id);
    if (d.status !== S.Accepted) return "WrongStatus";
    if (sender === "arbiter") {
      if (now > d.deliverBy) return "TooLate";
    } else if (sender !== d.client) return "NotAllowed";
    return null;
  }
  cancel(now, sender, id) {
    const d = this.deal(id);
    if (sender !== d.client) return "NotAllowed";
    if (d.status === S.Accepted) {
      if (now <= d.deliverBy) return "TooEarly";
    } else if (d.status !== S.Funded) return "WrongStatus";
    return null;
  }
  refund(now, sender, id) {
    const d = this.deal(id);
    if (sender !== "arbiter" && sender !== d.payee) return "NotAllowed";
    if (d.status !== S.Funded && d.status !== S.Accepted) return "WrongStatus";
    return null;
  }
  withdraw(now, sender, tk) {
    return this.credit(sender, tk) === 0n ? "NothingToWithdraw" : null;
  }
  // Effects, applied only when the call succeeded.
  applyDeposit(sender, p, idHex) {
    this.deals.set(idHex, { client: sender, payee: p.payee, token: p.tk, amount: p.amount, status: S.Funded, feeBps: FEE_BPS, acceptBy: p.acceptBy, deliverBy: p.deliverBy });
    this.refs.set(`${sender}|${p.refKey}`, idHex);
    this.held[p.tk] += p.amount;
    if (p.tk === "tok") this.tokenBal[sender] -= p.amount;
  }
  applyRefund(id) {
    const d = this.deals.get(id);
    d.status = S.Refunded;
    this.addCredit(d.client, d.token, d.amount);
  }
  applyRelease(id) {
    const d = this.deals.get(id);
    d.status = S.Released;
    const fee = (d.amount * d.feeBps) / 10_000n;
    this.addCredit(d.payee, d.token, d.amount - fee);
    if (fee !== 0n) this.addCredit("treasury", d.token, fee);
  }
  applyWithdraw(sender, tk) {
    const v = this.credit(sender, tk);
    this.credits.set(`${sender}|${tk}`, 0n);
    this.held[tk] -= v;
    if (tk === "tok" && sender in this.tokenBal) this.tokenBal[sender] += v;
    else if (tk === "tok") this.tokenBal[sender] = v;
  }
}

const tokAddr = (tk) => (tk === "tok" ? token.solidityAddress : ETH);

async function compareState(model, step) {
  for (const [id, d] of model.deals) {
    const onchain = await escrow.read(people.owner, "deals", [Buffer.from(id, "hex")]);
    assert.equal(onchain[1], d.status, `step ${step}: deal ${id.slice(0, 8)} status`);
  }
  for (const tk of ["tok", ETH]) {
    assert.equal(await escrow.read(people.owner, "held", [tokAddr(tk)]), model.held[tk], `step ${step}: held[${tk === "tok" ? "token" : "native"}]`);
    for (const n of ["arbiter", "treasury", "alice", "bob", "carol"]) {
      assert.equal(await escrow.read(people.owner, "credits", [A(people[n]), tokAddr(tk)]), model.credit(n, tk), `step ${step}: credits[${n}][${tk === "tok" ? "token" : "native"}]`);
    }
  }
  for (const [n, v] of Object.entries(model.tokenBal)) {
    assert.equal(await token.read(people.owner, "balanceOf", [A(people[n])]), v, `step ${step}: token balance of ${n}`);
  }
  const escrowTok = await token.read(people.owner, "balanceOf", [escrow.solidityAddress]);
  assert.ok(escrowTok >= model.held.tok, `step ${step}: token invariant ${escrowTok} < ${model.held.tok}`);
  const acct = await accountAlgo(algod, escrow.escrowAddress);
  const spendable = acct.amount - acct.minBalance;
  assert.ok(spendable >= model.held[ETH], `step ${step}: native invariant ${spendable} < ${model.held[ETH]}`);
  return { escrowTok, spendable };
}

test(`TRACE-01 seeded random state-machine trace (seed ${SEED}, ${STEPS} steps)`, async () => {
  const r = rng(SEED);
  const model = new Model();
  const clients = ["alice", "bob", "carol"];
  const everyone = ["arbiter", "treasury", "alice", "bob", "carol"];
  const tally = {};
  const log = [];
  let now = await latestTimestamp(algod);
  let last;

  for (let step = 1; step <= STEPS; step++) {
    const ids = [...model.deals.keys()];
    const action = ids.length === 0 ? "deposit" : r.weighted([["deposit", 28], ["accept", 16], ["release", 14], ["cancel", 10], ["refund", 10], ["withdraw", 16], ["warp", 6]]);
    // Mostly a deal whose status fits the action, otherwise any deal, now and then one that does not exist.
    const fits = { accept: [S.Funded], release: [S.Accepted], cancel: [S.Funded, S.Accepted], refund: [S.Funded, S.Accepted] }[action] ?? [];
    const fittingIds = ids.filter((k) => fits.includes(model.deals.get(k).status));
    const roll = r.next();
    const id = roll < 0.05 ? r.bytes(32).toString("hex") : roll < 0.8 && fittingIds.length ? r.pick(fittingIds) : r.pick(ids.length ? ids : [r.bytes(32).toString("hex")]);
    const d = model.deal(id);
    // Mostly the actor whose role fits, sometimes anyone.
    const fitting = { accept: "arbiter", release: r.next() < 0.5 ? "arbiter" : d.client, cancel: d.client, refund: r.next() < 0.5 ? "arbiter" : d.payee }[action];
    const sender = action === "deposit" ? r.pick(clients) : r.next() < 0.65 && fitting ? fitting : r.pick(everyone);
    let expected = null;
    let entry = { step, action, sender };

    if (action === "warp") {
      const by = r.int(3600, 4 * DAY);
      now = await warpTo(algod, now + by, people.owner);
      entry = { ...entry, by, outcome: "ok" };
      log.push(entry);
      tally.warp = (tally.warp ?? 0) + 1;
      continue;
    }

    let call;
    if (action === "deposit") {
      const tk = r.next() < 0.6 ? "tok" : ETH;
      const payee = r.next() < 0.08 ? sender : r.pick(everyone.filter((n) => n !== sender));
      const amount = r.next() < 0.04 ? 0n : BigInt(r.int(1, 2_000_000));
      const reuse = [...model.refs.keys()].filter((k) => k.startsWith(`${sender}|`));
      const refKey = r.next() < 0.06 && reuse.length ? r.pick(reuse).split("|")[1] : r.bytes(32).toString("hex");
      const acceptBy = BigInt(now) + BigInt(r.next() < 0.06 ? -r.int(0, DAY) : r.int(60, 5 * DAY));
      const deliverBy = acceptBy + BigInt(r.next() < 0.06 ? r.int(0, DAY - 1) : r.int(DAY, 20 * DAY));
      const p = { payee, tk, amount, acceptBy, deliverBy, refKey };
      expected = model.deposit(BigInt(now), sender, p);
      entry = { ...entry, token: tk === "tok" ? "token" : "native", payee, amount: String(amount), expected };
      call = async () => {
        if (tk === "tok") await token.call(people[sender], "approve", [escrow.solidityAddress, amount]);
        const res = await escrow.call(people[sender], "deposit", [Buffer.from(refKey, "hex"), A(people[payee]), tokAddr(tk), amount, acceptBy, deliverBy], tk === ETH ? { payment: Number(amount) } : {});
        return { res, apply: () => model.applyDeposit(sender, p, Buffer.from(res.returnValue).toString("hex")) };
      };
    } else if (action === "withdraw") {
      const tk = r.next() < 0.6 ? "tok" : ETH;
      const who = r.next() < 0.7 ? r.pick(everyone.filter((n) => model.credit(n, tk) > 0n).concat([sender])) : sender;
      expected = model.withdraw(BigInt(now), who, tk);
      entry = { ...entry, sender: who, token: tk === "tok" ? "token" : "native", expected };
      call = async () => ({ res: await escrow.call(people[who], "withdraw", [tokAddr(tk)]), apply: () => model.applyWithdraw(who, tk) });
    } else {
      expected = model[action](BigInt(now), sender, id);
      entry = { ...entry, deal: id.slice(0, 8), status: String(d.status), expected };
      const apply = { accept: () => (model.deals.get(id).status = S.Accepted), release: () => model.applyRelease(id), cancel: () => model.applyRefund(id), refund: () => model.applyRefund(id) }[action];
      call = async () => ({ res: await escrow.call(people[sender], action, [Buffer.from(id, "hex")]), apply });
    }

    let observed;
    try {
      const { res, apply } = await call();
      apply();
      observed = null;
      entry.txId = res.txId;
    } catch (e) {
      if (!e.pc && !e.errorName) throw e; // not a program refusal: a harness problem, stop
      observed = e.errorName ?? `unmapped pc ${e.pc}`;
    }
    entry.outcome = observed ?? "ok";
    log.push(entry);
    const key = `${action}:${observed ?? "ok"}`;
    tally[key] = (tally[key] ?? 0) + 1;
    assert.equal(observed, expected, `step ${step} ${action} by ${entry.sender}: model expected ${expected ?? "success"}, chain said ${observed ?? "success"}`);
    last = await compareState(model, step);
  }

  const statuses = {};
  for (const d of model.deals.values()) statuses[d.status] = (statuses[d.status] ?? 0) + 1;
  record("TRACE-01", "PASS", {
    track: `AVM_${TRACK}_BOTH`,
    network: net,
    appId: escrow.appId,
    tokenAppId: token.appId,
    txIds: log.filter((x) => x.txId).map((x) => x.txId),
    expected: { model: "every outcome and every state read equals the model; both solvency invariants hold after every step" },
    observed: {
      seed: SEED,
      steps: STEPS,
      tally,
      dealsByStatus: Object.fromEntries(Object.entries(statuses).map(([k, v]) => [Object.keys(S).find((n) => String(S[n]) === k), v])),
      finalHeld: { token: String(model.held.tok), native: String(model.held[ETH]) },
      finalEscrow: { tokenBalance: String(last?.escrowTok ?? 0n), spendableMicroAlgos: String(last?.spendable ?? 0n) },
      log,
    },
    limitations: [
      "One seed per run. The escrow is funded so that no step is refused for storage; the reserve guard itself is covered by AVM-05 and AVM-05b.",
      "Owner actions (pause, setFee, setToken, recoverSurplus, ownership) are not in the action set.",
    ],
  });
});
