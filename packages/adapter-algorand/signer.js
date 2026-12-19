// Signing for the two kinds of account the lab uses: ordinary algosdk accounts
// ({ addr, sk }) and HD accounts (ARC-52, BIP32-Ed25519), whose extended key
// has no 32-byte seed and so cannot go through algosdk's own signing.
import { createHash } from "node:crypto";
import algosdk from "algosdk";
import { ed25519 } from "@noble/curves/ed25519.js";

const ORDER = 2n ** 252n + 27742317777372353535851937790883648493n;
const le = (b) => BigInt(`0x${Buffer.from(b).reverse().toString("hex")}`);
const toLe = (n) => Buffer.from(n.toString(16).padStart(64, "0"), "hex").reverse();
const hashToScalar = (...parts) => le(createHash("sha512").update(Buffer.concat(parts)).digest()) % ORDER;

/** An account from kL || kR || chain code (hex). It signs through `signTxn`, not `sk`. */
export function xhdAccount(extendedKeyHex) {
  const ext = Buffer.from(extendedKeyHex, "hex");
  if (ext.length !== 96) throw new Error("an extended key is 96 bytes");
  const scalar = le(ext.subarray(0, 32)) % ORDER;
  const prefix = ext.subarray(32, 64);
  const pub = Buffer.from(ed25519.Point.BASE.multiply(scalar).toBytes());
  const addr = algosdk.Address.fromString(algosdk.encodeAddress(new Uint8Array(pub)));
  const sign = (message) => {
    const m = Buffer.from(message);
    const r = hashToScalar(prefix, m);
    const R = Buffer.from(ed25519.Point.BASE.multiply(r).toBytes());
    const sig = new Uint8Array(Buffer.concat([R, toLe((r + hashToScalar(R, pub, m) * scalar) % ORDER)]));
    if (!ed25519.verify(sig, new Uint8Array(m), new Uint8Array(pub))) throw new Error("the signature does not verify");
    return sig;
  };
  return { addr, signTxn: (txn) => txn.attachSignature(addr, sign(txn.bytesToSign())) };
}

/** Signed transaction bytes, whichever kind of account `acct` is. */
export const signTxn = (txn, acct) => (acct.signTxn ? acct.signTxn(txn) : txn.signTxn(acct.sk));
