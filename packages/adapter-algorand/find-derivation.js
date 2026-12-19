// Wallets turn the same phrase into different Algorand accounts. This tries the
// schemes known to be in use and returns the one that yields `expected`.
// Everything runs locally; nothing derived here is logged.
import { createHash, createHmac } from "node:crypto";
import algosdk from "algosdk";
import { ed25519 } from "@noble/curves/ed25519.js";
import { mnemonicToSeedSync, validateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";
import { derive } from "./deployer.js";

const ACCOUNTS = 10;
const INDEXES = 10;

// BIP32-Ed25519 as ARC-52 uses it. An extended key is kL || kR || chain code.
const hmac = (key, ...parts) => createHmac("sha512", key).update(Buffer.concat(parts)).digest();
const le = (b) => BigInt(`0x${Buffer.from(b).reverse().toString("hex")}`);
const toLe = (n) => Buffer.from(n.toString(16).padStart(64, "0"), "hex").reverse();
const ORDER = 2n ** 252n + 27742317777372353535851937790883648493n;
const publicKey = (ext) => Buffer.from(ed25519.Point.BASE.multiply(le(ext.subarray(0, 32)) % ORDER).toBytes());

function xhdRoot(seed) {
  let k = createHash("sha512").update(seed).digest();
  while (k[31] & 0x20) k = hmac(k.subarray(0, 32), k.subarray(32));
  k[0] &= 0xf8;
  k[31] = (k[31] & 0x7f) | 0x40;
  return Buffer.concat([k, createHash("sha256").update(Buffer.concat([Buffer.from([1]), seed])).digest()]);
}

/** One private child. `g` is the number of high bits dropped from zL: 9 (Peikert) or 32 (Khovratovich). */
function xhdChild(ext, index, hardened, g) {
  const i = Buffer.alloc(4);
  i.writeUInt32LE(hardened ? index + 0x80000000 : index);
  const cc = ext.subarray(64);
  const body = hardened ? ext.subarray(0, 64) : publicKey(ext);
  const z = hmac(cc, Buffer.from([hardened ? 0 : 2]), body, i);
  const next = hmac(cc, Buffer.from([hardened ? 1 : 3]), body, i).subarray(32);
  const zL = le(z.subarray(0, 32)) % 2n ** BigInt(256 - g);
  const kL = le(ext.subarray(0, 32)) + 8n * zL;
  const kR = (le(ext.subarray(32, 64)) + le(z.subarray(32))) % 2n ** 256n;
  return Buffer.concat([toLe(kL), toLe(kR), next]);
}

/** SLIP-0010 ed25519 paths (all hardened) seen across multi-chain wallets. */
function* slip10Paths() {
  yield [];
  yield [44, 283];
  for (let a = 0; a < ACCOUNTS; a++) {
    yield [44, 283, a];
    yield [283, a];
    for (let b = 0; b < INDEXES; b++) {
      yield [44, 283, a, b];
      yield [44, 283, a, 0, b];
      yield [44, 283, a, b, 0];
    }
  }
}

/**
 * @returns {Promise<null | {scheme: string, path: string, native?: string, extendedKey?: string}>}
 *   native: the 25-word form, when the scheme has one (SLIP-0010 does, xHD does not)
 */
export async function findDerivation(words, expected) {
  const fromKey = (key) => {
    const native = algosdk.mnemonicFromSeed(new Uint8Array(key));
    return { native, address: algosdk.mnemonicToSecretKey(native).addr.toString() };
  };
  if (words.length === 25) {
    const native = words.join(" ");
    return algosdk.mnemonicToSecretKey(native).addr.toString() === expected ? { scheme: "native", path: "", native } : null;
  }
  const phrase = words.join(" ");
  if (!validateMnemonic(phrase, wordlist)) throw new Error("not a valid BIP-39 phrase: check spelling and word order");
  const seed = Buffer.from(mnemonicToSeedSync(phrase));

  for (const path of slip10Paths()) {
    const { native, address } = fromKey(derive(seed, path));
    if (address === expected) return { scheme: "slip10", path: ["m", ...path.map((i) => `${i}'`)].join("/"), native };
  }
  const plain = fromKey(seed.subarray(0, 32));
  if (plain.address === expected) return { scheme: "seed32", path: "", native: plain.native };

  // Algorand's HD scheme (ARC-52, BIP32-Ed25519): Pera's newer accounts.
  const root = xhdRoot(seed);
  for (const g of [9, 32]) {
    const coin = xhdChild(xhdChild(root, 44, true, g), 283, true, g);
    for (let account = 0; account < ACCOUNTS; account++) {
      const change = xhdChild(xhdChild(coin, account, true, g), 0, false, g);
      for (let index = 0; index < INDEXES; index++) {
        const ext = xhdChild(change, index, false, g);
        if (algosdk.encodeAddress(new Uint8Array(publicKey(ext))) === expected) {
          return { scheme: "xhd", path: `m/44'/283'/${account}'/0/${index}`, extendedKey: ext.toString("hex") };
        }
      }
    }
  }
  return null;
}
