#!/usr/bin/env node
// Stores the deployer's key for public-network runs. Run it in a terminal and
// paste the 12-, 24- or 25-word phrase: input is hidden, and the key is saved only
// if it belongs to the expected address. It never overwrites an existing file.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { DEPLOYER_ADDRESS, DEPLOYER_FILE } from "../packages/adapter-algorand/deployer.js";
import { findDerivation } from "../packages/adapter-algorand/find-derivation.js";

const expected = process.argv[2] ?? DEPLOYER_ADDRESS;
if (!process.stdin.isTTY) {
  console.error("Run this directly in a terminal, so the phrase is typed by you and stays hidden.");
  process.exit(1);
}
console.log(`Deployer: ${expected}\nPaste its 12-, 24- or 25-word phrase and press Enter (nothing is shown):`);
const rl = createInterface({ input: process.stdin, output: new Writable({ write: (_c, _e, done) => done() }), terminal: true, historySize: 0 });
rl.on("SIGINT", () => process.exit(130));
rl.question("", async (answer) => {
  rl.close();
  const words = answer.trim().toLowerCase().split(/\s+/);
  try {
    if (![12, 24, 25].includes(words.length)) throw new Error(`expected 12, 24 or 25 words, got ${words.length}`);
    console.log("Checking the derivation schemes wallets use...");
    const found = await findDerivation(words, expected);
    if (!found) throw new Error("the phrase is valid, but no known derivation gives this address");
    const { native, ...how } = found;
    mkdirSync(dirname(DEPLOYER_FILE), { recursive: true, mode: 0o700 });
    writeFileSync(DEPLOYER_FILE, JSON.stringify({ address: expected, ...how, ...(native ? { mnemonic: native } : {}) }, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    console.log(`OK: phrase matches (${found.scheme} ${found.path}), key saved to ${DEPLOYER_FILE}`);
    process.exit(0);
  } catch (e) {
    console.error(`Nothing saved: ${e.message}`);
    process.exit(1);
  }
});
