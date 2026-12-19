#!/usr/bin/env node
// Creates an Algorand account from a new 12-word BIP-39 phrase.
//
//   node scripts/new-wallet.js              run it in your own terminal
//   node scripts/new-wallet.js --self-test  published test vectors only, no new wallet
//
// Derivation: BIP-39 seed (no passphrase), then SLIP-0010 ed25519 at
// m/44'/283'/0'/0'/0'. The same account is also shown as Algorand's native
// 25-word mnemonic. Wallets may derive differently: compare the address after
// importing and before sending funds.
//
// Nothing is saved or sent. It refuses to print when stdout is not a terminal,
// so the phrase cannot end up in a log, a pipe or a chat transcript.
import assert from "node:assert/strict";
import algosdk from "algosdk";
import { generateMnemonic, mnemonicToSeedSync } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";
import { derive, nativeFromBip39 } from "../packages/adapter-algorand/deployer.js";

function account(phrase) {
  const native = nativeFromBip39(phrase);
  return { native, address: algosdk.mnemonicToSecretKey(native).addr.toString() };
}

if (process.argv.includes("--self-test")) {
  const hex = (b) => Buffer.from(b).toString("hex");
  const known = `${"abandon ".repeat(11)}about`;
  assert.equal(hex(mnemonicToSeedSync(known)), "5eb00bbddcf069084889a8ab9155568165f5c453ccb85e70811aaed6f6da5fc19a5ac40b389cd370d086206dec8aa6c43daea6690f20ad3d8d48b2d2ce9e38e4");
  const seed = Buffer.from("000102030405060708090a0b0c0d0e0f", "hex"); // SLIP-0010 ed25519 vector 1
  assert.equal(hex(derive(seed, [0])), "68e0fe46dfb67e368c75379acec591dad19df3cde26e63b93a8e704f1dade7a3");
  assert.equal(hex(derive(seed, [0, 1])), "b1d0bad404bf35da785a64ca1ac54b2617211d2777696fbffaf208f746ae84f2");
  const a = account(known);
  assert.ok(algosdk.isValidAddress(a.address));
  assert.equal(a.native.split(" ").length, 25);
  assert.equal(generateMnemonic(wordlist, 128).split(" ").length, 12);
  console.log("self-test PASS");
  process.exit(0);
}

if (!process.stdout.isTTY) {
  console.error("Run this directly in a terminal: it prints a secret phrase.");
  process.exit(1);
}
const phrase = generateMnemonic(wordlist, 128);
const { native, address } = account(phrase);
console.log(`
Address (safe to share)
  ${address}

12 words (SECRET)
  ${phrase}

Same account as 25 words, for Pera or Defly (SECRET)
  ${native}

Write the words down now: they are not saved anywhere. Then clear the screen.
`);
