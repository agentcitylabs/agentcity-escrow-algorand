// The owner's deployer account for public-network runs, and phrase handling.
// The key lives only in DEPLOYER_FILE (mode 600, outside the repository),
// written by scripts/set-deployer.js. Only the public address is in the repo.
import { createHmac } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import algosdk from "algosdk";
import { mnemonicToSeedSync, validateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";
import { xhdAccount } from "./signer.js";

export const DEPLOYER_ADDRESS = "2JTTO7FMBII2KUCD7SFG7OMB6GQDXEWV4MX72DSGFESYLGA7SCPGN54OCI";
export const DEPLOYER_FILE = join(homedir(), ".agentcity-algorand-lab", "deployer.json");

/** SLIP-0010 ed25519 private key; every level of `path` is hardened. */
export function derive(seed, path) {
  let node = createHmac("sha512", "ed25519 seed").update(seed).digest();
  for (const index of path) {
    const i = Buffer.alloc(4);
    i.writeUInt32BE(index + 0x80000000);
    node = createHmac("sha512", node.subarray(32)).update(Buffer.concat([Buffer.from([0]), node.subarray(0, 32), i])).digest();
  }
  return node.subarray(0, 32);
}

/** 12-word BIP-39 phrase -> Algorand's native 25 words, at m/44'/283'/0'/0'/0'. */
export function nativeFromBip39(phrase) {
  if (!validateMnemonic(phrase, wordlist)) throw new Error("not a valid BIP-39 phrase");
  return algosdk.mnemonicFromSeed(new Uint8Array(derive(mnemonicToSeedSync(phrase), [44, 283, 0, 0, 0])));
}

/** The deployer account, or null when its key has not been set yet. */
export function loadDeployer() {
  if (!existsSync(DEPLOYER_FILE)) return null;
  const saved = JSON.parse(readFileSync(DEPLOYER_FILE, "utf8"));
  const acct = saved.extendedKey ? xhdAccount(saved.extendedKey) : algosdk.mnemonicToSecretKey(saved.mnemonic);
  if (acct.addr.toString() !== DEPLOYER_ADDRESS) throw new Error(`${DEPLOYER_FILE} does not hold the key of ${DEPLOYER_ADDRESS}`);
  return acct;
}
