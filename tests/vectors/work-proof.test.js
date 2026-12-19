// Lab Work Proof v1: published vectors, cross-language check and validation.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalize, digestHex, validate } from "../../packages/work-proof/index.js";
import { LAB } from "../../packages/adapter-algorand/localnet.js";

const { vectors } = JSON.parse(readFileSync(join(LAB, "tests/vectors/work-proof-lab-v1.json"), "utf8"));
const base = vectors.find((v) => v.name === "base").envelope;

test("every published vector reproduces in Node", () => {
  for (const v of vectors) {
    assert.equal(canonicalize(v.envelope), v.canonical, v.name);
    assert.equal(digestHex(v.envelope), v.digestSha256, v.name);
  }
});

test("the independent Python verifier agrees on every vector", () => {
  const out = execFileSync("python3", ["-I", join(LAB, "packages/work-proof/verify.py")], { encoding: "utf8" });
  assert.match(out, new RegExp(`${vectors.length}/${vectors.length} vectors match`));
});

test("key order does not change the digest", () => {
  const shuffled = Object.fromEntries(Object.entries(base).reverse());
  assert.equal(digestHex(shuffled), digestHex(base));
});

test("each field change changes the digest", () => {
  const d = digestHex(base);
  assert.notEqual(digestHex({ ...base, nonce: "2" }), d);
  assert.notEqual(digestHex({ ...base, jobId: "lab-job-999" }), d);
  assert.notEqual(digestHex({ ...base, settlement: { ...base.settlement, reference: "x" } }), d);
});

test("invalid envelopes are refused", () => {
  const bad = [
    { ...base, nonce: 1 },
    { ...base, nonce: "01" },
    { ...base, schema: "agentcity.work-proof.lab.v2" },
    { ...base, deliverableSha256: base.deliverableSha256.toUpperCase() },
    { ...base, deliverableSha256: base.deliverableSha256.slice(2) },
    { ...base, extra: "x" },
    { ...base, agentIdentity: { ...base.agentIdentity, chainId: "0x1" } },
    { ...base, settlement: { kind: "lab-only" } },
  ];
  for (const env of bad) assert.throws(() => validate(env), /invalid lab Work Proof/);
  assert.throws(() => canonicalize({ a: null }), /null/);
});
