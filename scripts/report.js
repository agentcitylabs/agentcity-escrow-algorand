// Builds the public-safe evidence bundle from what the runs recorded:
//   evidence/results.json   every test record (latest run of each suite) + compile matrix
//   evidence/test-matrix.csv one row per test id
//   evidence/SHA256SUMS      hashes of every exported evidence file
// Nothing is invented: a test id with no record is absent, not PASS.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { LAB } from "../packages/adapter-algorand/localnet.js";

const runsDir = join(LAB, "evidence/raw/runs");
// Suite names from before the escrow suites were split by build (C2, C2.1); their
// runs stay in evidence/raw for the record but are replaced by escrow-*-C2.
const SUPERSEDED = new Set(["escrow-avm", "escrow-mbr-avm"]);
const latest = new Map();
for (const f of existsSync(runsDir) ? readdirSync(runsDir).sort() : []) {
  const suite = f.replace(/-\d{4}-\d{2}-\d{2}T.*$/, "");
  if (!SUPERSEDED.has(suite)) latest.set(suite, f);
}
const records = [];
for (const [suite, f] of latest) {
  for (const r of JSON.parse(readFileSync(join(runsDir, f), "utf8"))) records.push({ suite, ...r });
}
const compile = JSON.parse(readFileSync(join(LAB, "evidence/compile-matrix.json"), "utf8"));
const counts = records.reduce((m, r) => ((m[r.status] = (m[r.status] ?? 0) + 1), m), {});

writeFileSync(
  join(LAB, "evidence/results.json"),
  JSON.stringify({ generatedAt: new Date().toISOString(), counts, suites: Object.fromEntries(latest), compile: compile.attempts, records }, null, 2) + "\n",
);

const esc = (v) => `"${String(v ?? "").replaceAll('"', '""')}"`;
const rows = [["suite", "testId", "track", "status", "appId", "txIds", "limitations"].join(",")];
for (const r of records) {
  rows.push([r.suite, r.testId, r.track, r.status, r.appId, (r.txIds ?? []).join(" "), (r.limitations ?? []).join(" | ")].map(esc).join(","));
}
for (const [id, a] of Object.entries(compile.attempts)) {
  rows.push(["compile", id, a.track, a.status, "", "", a.description].map(esc).join(","));
}
writeFileSync(join(LAB, "evidence/test-matrix.csv"), rows.join("\n") + "\n");

const exported = ["results.json", "test-matrix.csv", "environment.json", "compile-matrix.json", "oz-cost.json", "e2e-avm-receipt.json", "evm-anchor-receipt.json"].filter((f) => existsSync(join(LAB, "evidence", f)));
const sums = exported.map((f) => `${createHash("sha256").update(readFileSync(join(LAB, "evidence", f))).digest("hex")}  ${f}`);
writeFileSync(join(LAB, "evidence/SHA256SUMS"), sums.join("\n") + "\n");
console.log(JSON.stringify({ counts, suites: [...latest.keys()], exported }, null, 2));
