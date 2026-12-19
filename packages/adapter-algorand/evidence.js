// Collects machine-readable evidence records for a test file and writes them
// to evidence/raw/runs/<name>-<runId>.json (or LAB_EVIDENCE_DIR). Only observed values go in.
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { LAB } from "./localnet.js";

const runId = new Date().toISOString().replace(/[:.]/g, "-");
const records = [];

export function record(testId, status, fields = {}) {
  records.push({ runId, testId, status, timestamp: new Date().toISOString(), ...fields });
}

/** LAB_EVIDENCE_DIR redirects a run (the smoke test) away from the evidence the report reads. */
export const RUNS_DIR = process.env.LAB_EVIDENCE_DIR ? resolve(LAB, process.env.LAB_EVIDENCE_DIR) : join(LAB, "evidence/raw/runs");

export function flush(name) {
  const dir = RUNS_DIR;
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${name}-${runId}.json`);
  writeFileSync(path, JSON.stringify(records, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2) + "\n");
  return path;
}
