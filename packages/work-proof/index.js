// AgentCity Work Proof — lab envelope v1.
//
// This is an isolated, versioned lab schema. It does NOT change how the
// production server hashes anything (see server/evidence.js in the main repo,
// which seals evidence manifests without domain separation). Production and
// lab digests are intentionally different.
//
// Digest = SHA-256( UTF8("agentcity.work-proof.lab.v1\n") || canonicalBytes )
//
// canonicalBytes is RFC 8785 (JCS) canonical JSON restricted to the value
// types this schema allows: objects, strings and booleans. Numbers are not
// allowed at all — every integer is a decimal string — so no float
// serialisation rules are involved and JavaScript rounding cannot occur.
import { createHash } from "node:crypto";

export const SCHEMA = "agentcity.work-proof.lab.v1";
export const DOMAIN = Buffer.from(`${SCHEMA}\n`, "utf8");

const HEX64 = /^[0-9a-f]{64}$/;
const DECIMAL = /^(0|[1-9][0-9]*)$/;

/**
 * Canonical JSON for the subset this schema allows. Object keys are sorted by
 * UTF-16 code units, as RFC 8785 requires. Anything outside the subset throws
 * instead of being silently coerced.
 */
export function canonicalize(value) {
  if (typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (value === null) throw new Error("null is not allowed in a lab Work Proof");
  if (typeof value === "number") throw new Error("numbers are not allowed: encode integers as decimal strings");
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(",")}]`;
  if (typeof value === "object") {
    const keys = Object.keys(value).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalize(value[k])}`).join(",")}}`;
  }
  throw new Error(`unsupported value type: ${typeof value}`);
}

/** Validates an envelope against the lab v1 shape. Throws with the first problem found. */
export function validate(env) {
  const fail = (msg) => {
    throw new Error(`invalid lab Work Proof: ${msg}`);
  };
  if (!env || typeof env !== "object" || Array.isArray(env)) fail("not an object");
  const allowed = ["schema", "jobId", "agentIdentity", "deliverableSha256", "policySha256", "settlement", "nonce"];
  for (const k of Object.keys(env)) if (!allowed.includes(k)) fail(`unexpected field ${k}`);
  for (const k of allowed) if (!(k in env)) fail(`missing field ${k}`);
  if (env.schema !== SCHEMA) fail(`schema must be ${SCHEMA}`);
  if (typeof env.jobId !== "string" || env.jobId.length === 0 || env.jobId.length > 128) fail("jobId must be 1-128 chars");
  const id = env.agentIdentity;
  if (!id || typeof id !== "object") fail("agentIdentity must be an object");
  for (const k of ["namespace", "chainId", "registryAddress", "agentId"]) {
    if (typeof id[k] !== "string" || id[k].length === 0) fail(`agentIdentity.${k} must be a non-empty string`);
  }
  if (Object.keys(id).length !== 4) fail("agentIdentity has unexpected fields");
  if (!DECIMAL.test(id.chainId)) fail("agentIdentity.chainId must be a decimal string");
  if (!HEX64.test(env.deliverableSha256)) fail("deliverableSha256 must be 64 lowercase hex chars");
  if (!HEX64.test(env.policySha256)) fail("policySha256 must be 64 lowercase hex chars");
  const s = env.settlement;
  if (!s || typeof s !== "object" || typeof s.kind !== "string" || typeof s.reference !== "string") {
    fail("settlement must be { kind, reference }");
  }
  if (Object.keys(s).length !== 2) fail("settlement has unexpected fields");
  if (typeof env.nonce !== "string" || !DECIMAL.test(env.nonce)) fail("nonce must be a decimal string");
  return env;
}

/** The canonical UTF-8 bytes of a validated envelope (without the domain prefix). */
export function canonicalBytes(env) {
  return Buffer.from(canonicalize(validate(env)), "utf8");
}

/** The 32-byte lab digest of an envelope. */
export function digest(env) {
  return createHash("sha256").update(DOMAIN).update(canonicalBytes(env)).digest();
}

export const digestHex = (env) => digest(env).toString("hex");
