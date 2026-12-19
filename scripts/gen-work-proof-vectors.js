// Regenerates tests/vectors/work-proof-lab-v1.json from the Node encoder.
// Every identity below is a synthetic lab fixture, not a claim of ownership.
import { writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { canonicalize, digestHex, SCHEMA } from "../packages/work-proof/index.js";

const sha = (s) => createHash("sha256").update(s, "utf8").digest("hex");
const base = {
  schema: SCHEMA,
  jobId: "lab-job-001",
  agentIdentity: {
    namespace: "lab",
    chainId: "0",
    registryAddress: "LAB-FIXTURE-REGISTRY",
    agentId: "LAB-FIXTURE-AGENT-1",
  },
  deliverableSha256: sha("synthetic deliverable for lab-job-001"),
  policySha256: sha("synthetic policy v1"),
  settlement: { kind: "lab-only", reference: "fixture-001" },
  nonce: "1",
};
const variants = [
  ["base", base],
  ["nonce-2", { ...base, nonce: "2" }],
  ["other-job", { ...base, jobId: "lab-job-002" }],
  ["deliverable-one-byte-changed", { ...base, deliverableSha256: base.deliverableSha256.replace(/^./, (c) => (c === "0" ? "1" : "0")) }],
  ["unicode-job-id", { ...base, jobId: "lab-job-ümlaut-日本" }],
  ["large-nonce", { ...base, nonce: "340282366920938463463374607431768211455" }],
];
const vectors = variants.map(([name, envelope]) => ({
  name,
  envelope,
  canonical: canonicalize(envelope),
  digestSha256: digestHex(envelope),
}));
writeFileSync(
  new URL("../tests/vectors/work-proof-lab-v1.json", import.meta.url),
  JSON.stringify({ schema: SCHEMA, domainPrefix: `${SCHEMA}\\n`, vectors }, null, 2) + "\n",
);
console.log(vectors.map((v) => `${v.name} ${v.digestSha256}`).join("\n"));
