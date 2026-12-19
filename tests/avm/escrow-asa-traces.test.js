// STO-03: a seeded random trace over C3 on both tracks, checked against a model
// of the escrow's rules after every step: the outcome of the call, every deal's
// status and what it owes, held, balances, and that no call but a deposit's own
// payment changes what the escrow has spare.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { latestTimestamp, warpTo } from "../../packages/adapter-algorand/localnet.js";
import { assetHolding } from "../../packages/adapter-algorand/asa.js";
import { record, flush } from "../../packages/adapter-algorand/evidence.js";
import { A, ALGO, DAY, FEE_BPS, Status as S, makeLab } from "./c3-lab.js";

const SEED = Number(process.env.TRACE_SEED ?? 20261219);
const STEPS = Number(process.env.TRACE_STEPS ?? 120);
const CLIENTS = ["alice", "bob", "carol"];
const EVERYONE = ["arbiter", "treasury", ...CLIENTS];

let lab, escrow, asset;
before(async () => {
  lab = await makeLab({ names: ["owner", ...EVERYONE] });
  escrow = await lab.newEscrow();
  asset = await lab.newAsset();
  await lab.list(escrow, ALGO);
  await lab.list(escrow, asset.token);
  // Start with nothing spare, so any storage the escrow paid for itself would show.
  await escrow.call(lab.p.owner, "recoverSurplus", [ALGO, A(lab.p.owner)]);
});
after(() => console.log(`evidence: ${flush("escrow-traces-avm-C3")}`));

/** A deterministic stream: sha256(seed, counter). */
function rng(seed) {
  let n = 0;
  const bytes = (len) => createHash("sha256").update(`${seed}:${n++}`).digest().subarray(0, len);
  const next = () => bytes(4).readUInt32BE() / 2 ** 32;
  const int = (lo, hi) => lo + Math.floor(next() * (hi - lo + 1));
  return { bytes: () => Buffer.from(bytes(32)), next, int, pick: (xs) => xs[int(0, xs.length - 1)] };
}

/** What the rules say a call must do: an error name, or null for success. */
const rules = {
  accept: (d, who, now) => (who !== "arbiter" ? "NotAllowed" : d.status !== S.Funded ? "WrongStatus" : now > d.acceptBy ? "TooLate" : null),
  release: (d, who, now) =>
    d.status !== S.Accepted ? "WrongStatus" : who === "arbiter" ? (now > d.deliverBy ? "TooLate" : null) : who !== d.client ? "NotAllowed" : null,
  cancel: (d, who, now) =>
    who !== d.client ? "NotAllowed" : d.status === S.Accepted ? (now <= d.deliverBy ? "TooEarly" : null) : d.status !== S.Funded ? "WrongStatus" : null,
  refund: (d, who) => (who !== "arbiter" && who !== d.payee ? "NotAllowed" : d.status !== S.Funded && d.status !== S.Accepted ? "WrongStatus" : null),
  claim: (d, who) => (who === d.payee ? (d.owed.payee ? null : "NothingToWithdraw") : who === d.client ? (d.owed.client ? null : "NothingToWithdraw") : "NotAllowed"),
  claimFees: (d, who) => (who !== "treasury" || !d.client ? "NotAllowed" : d.owed.fee ? null : "NothingToWithdraw"),
  close: (d, who) =>
    who !== d.client ? "NotAllowed" : d.status !== S.Released && d.status !== S.Refunded ? "WrongStatus" : d.owed.payee || d.owed.client || d.owed.fee ? "Uncollected" : null,
};

test(`STO-03 seeded random trace on both tracks (seed ${SEED}, ${STEPS} steps)`, async () => {
  const r = rng(SEED);
  const deals = new Map();
  const held = { asa: 0n, algo: 0n };
  const units = Object.fromEntries(await Promise.all(EVERYONE.map(async (n) => [n, await assetHolding(lab.algod, lab.p[n], asset.assetId)])));
  const none = () => ({ client: null, payee: null, status: S.None, owed: { payee: 0n, client: 0n, fee: 0n } });
  const tokenOf = (tk) => (tk === "asa" ? asset : null);
  const tally = {};
  const txIds = [];
  let now = BigInt(await latestTimestamp(lab.algod));
  const spare = async () => (await lab.balance(escrow, null)) - (await lab.held(escrow, ALGO));
  let lastSpare = await spare();

  const fits = {
    accept: (d) => d.status === S.Funded, release: (d) => d.status === S.Accepted, cancel: (d) => d.status === S.Funded || d.status === S.Accepted,
    refund: (d) => d.status === S.Funded || d.status === S.Accepted, claim: (d) => d.owed.payee || d.owed.client, claimFees: (d) => d.owed.fee,
    close: (d) => (d.status === S.Released || d.status === S.Refunded) && !d.owed.payee && !d.owed.client && !d.owed.fee,
  };
  const actor = { accept: () => "arbiter", release: (d) => r.pick(["arbiter", d.client]), cancel: (d) => d.client, refund: (d) => r.pick(["arbiter", d.payee]), claim: (d) => (d.owed.payee ? d.payee : d.client), claimFees: () => "treasury", close: (d) => d.client };
  const apply = {
    accept: (d) => (d.status = S.Accepted),
    release: (d) => { d.status = S.Released; d.owed.fee = (d.amount * FEE_BPS) / 10_000n; d.owed.payee = d.amount - d.owed.fee; },
    cancel: (d) => { d.status = S.Refunded; d.owed.client = d.amount; },
    claim: (d, who) => { const k = who === d.payee ? "payee" : "client"; held[d.tk] -= d.owed[k]; if (d.tk === "asa") units[who] += d.owed[k]; d.owed[k] = 0n; },
    claimFees: (d) => { held[d.tk] -= d.owed.fee; if (d.tk === "asa") units.treasury += d.owed.fee; d.owed.fee = 0n; },
    close: (d, _, key) => deals.delete(key),
  };
  apply.refund = apply.cancel;

  for (let step = 1; step <= STEPS; step++) {
    const roll = r.next();
    if (roll < 0.05) {
      now = BigInt(await warpTo(lab.algod, Number(now) + r.int(3600, 4 * DAY), lab.p.owner));
      tally.warp = (tally.warp ?? 0) + 1;
      continue;
    }
    let action, expected, run, commit;
    if (roll < 0.28 || deals.size === 0) {
      action = "deposit";
      const tk = r.pick(["asa", "algo"]);
      const from = r.pick(CLIENTS);
      const to = r.next() < 0.06 ? from : r.pick(EVERYONE.filter((n) => n !== from));
      const amount = r.next() < 0.05 ? 0n : BigInt(r.int(1, 2_000_000));
      const acceptBy = now + BigInt(r.next() < 0.06 ? 0 : r.int(60, 5 * DAY));
      const deliverBy = acceptBy + BigInt(r.int(DAY, 20 * DAY));
      const mine = [...deals.values()].filter((d) => d.client === from);
      const ref = r.next() < 0.08 && mine.length ? r.pick(mine).ref : r.bytes();
      expected = from === to ? "BadAddress" : amount === 0n ? "BadAmount" : acceptBy <= now ? "BadDeadline" : mine.some((d) => d.ref.equals(ref)) ? "DealExists" : null;
      run = () => lab.deposit(escrow, tokenOf(tk), { amount, from: lab.p[from], to: lab.p[to], t: { acceptBy, deliverBy }, ref });
      commit = (res) => {
        deals.set(res.id.toString("hex"), { client: from, payee: to, tk, amount, ref, acceptBy, deliverBy, status: S.Funded, owed: { payee: 0n, client: 0n, fee: 0n } });
        held[tk] += amount;
        if (tk === "asa") units[from] -= amount;
        return res.result;
      };
    } else {
      action = r.pick(["accept", "accept", "release", "release", "cancel", "refund", "claim", "claim", "claimFees", "close", "close"]);
      const good = [...deals].filter(([, d]) => fits[action](d));
      const unknown = r.next() < 0.04;
      const [key, d] = unknown ? [r.bytes().toString("hex"), none()] : good.length && r.next() < 0.85 ? r.pick(good) : r.pick([...deals]);
      const who = !unknown && r.next() < 0.85 ? actor[action](d) : r.pick(EVERYONE);
      expected = rules[action](d, who, now);
      const id = Buffer.from(key, "hex");
      run = () => escrow.call(lab.p[who], action, [action === "claimFees" ? [id] : id]);
      commit = (res) => (apply[action](d, who, key), res);
    }

    let observed = null;
    try {
      txIds.push(commit(await run()).txId);
    } catch (e) {
      if (!e.errorName) throw e;
      observed = e.errorName;
    }
    assert.equal(observed, expected, `step ${step} ${action}`);
    const k = `${action}:${observed ?? "ok"}`;
    tally[k] = (tally[k] ?? 0) + 1;

    for (const [key, d] of deals) {
      const id = Buffer.from(key, "hex");
      assert.equal((await lab.deal(escrow, id)).status, d.status, `step ${step}: status`);
      const { feeTo, ...owed } = await lab.owed(escrow, id);
      assert.deepEqual(owed, d.owed, `step ${step}: owed`);
    }
    assert.equal(await lab.held(escrow, asset.token), held.asa, `step ${step}: held asset`);
    assert.equal(await lab.held(escrow, ALGO), held.algo, `step ${step}: held microAlgos`);
    assert.equal(await lab.balance(escrow, asset), held.asa, `step ${step}: the escrow holds exactly what it owes`);
    for (const n of EVERYONE) assert.equal(await assetHolding(lab.algod, lab.p[n], asset.assetId), units[n], `step ${step}: units of ${n}`);
    const s = await spare();
    assert.ok(s >= lastSpare, `step ${step} ${action}: spare fell from ${lastSpare} to ${s}`);
    lastSpare = s;
  }
  assert.ok(!Object.keys(tally).some((k) => /InsufficientReserve|InsufficientAssets/.test(k)));
  console.log(JSON.stringify(tally));
  record("STO-03", "PASS", { track: "AVM_C3", network: lab.net, appId: escrow.appId, assetId: asset.assetId, txIds, observed: { seed: SEED, steps: STEPS, tally, finalHeld: held, finalSpare: lastSpare } });
});
