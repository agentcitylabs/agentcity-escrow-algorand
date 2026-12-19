// The public repros (contracts/repros): what compiles, what is refused and why,
// and which `err` instructions ARC-56 sourceInfo leaves out. Needs no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { LAB } from "../../packages/adapter-algorand/localnet.js";
import { pcErrorsFromTeal } from "../../packages/adapter-algorand/app.js";

const compiled = (id) => JSON.parse(readFileSync(join(LAB, "evidence/raw/compile", `${id}.json`), "utf8"));
const PACKED = /an address packed beside other fields in one storage slot/g;

for (const [id, field] of [["R-PackedAddress", "client"], ["R-OzPacked", "_pendingOwner"], ["R-OzReordered", "_owner"]]) {
  test(`${id} is refused for \`${field}\` and nothing else`, () => {
    const { exitCode, stderr, stdout } = compiled(id);
    const out = stderr + stdout;
    assert.notEqual(exitCode, 0);
    assert.equal(out.match(PACKED)?.length, 1);
    assert.ok(out.includes(`\`${field}\``));
  });
}

for (const id of ["R-PackedAddressFixed", "R-OzSeparated", "R-ErrorPc"]) {
  test(`${id} compiles`, () => assert.equal(compiled(id).exitCode, 0));
}

/** pcs of named `err` instructions in the TEAL that the ARC-56 sourceInfo does not list. */
export function unlistedErrorPcs(dir, name) {
  const spec = JSON.parse(readFileSync(join(dir, `${name}.arc56.json`), "utf8"));
  const listed = new Set((spec.sourceInfo?.approval?.sourceInfo ?? []).filter((i) => i.errorMessage).flatMap((i) => i.pc));
  const fromTeal = pcErrorsFromTeal(dir, name);
  return { total: fromTeal.size, unlisted: [...fromTeal].filter(([pc]) => !listed.has(pc)) };
}

test("sourceInfo coverage of error pcs, reported for the repro and the escrow", () => {
  for (const [id, name] of [["R-ErrorPc", "ErrorPc"], ["C2.2-escrow-arc4-depositor-storage", "AgentcityProjectEscrow"]]) {
    const dir = join(LAB, "build/avm", id);
    if (!existsSync(dir)) continue;
    const { total, unlisted } = unlistedErrorPcs(dir, name);
    assert.ok(total > 0);
    console.log(`${id}: ${unlisted.length} of ${total} named err pcs are not in sourceInfo: ${unlisted.map(([pc, e]) => `${pc} ${e}`).join(", ") || "none"}`);
  }
});
