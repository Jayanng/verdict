// Tari Ootle wallet address decoding.
//
// A wallet address is bech32m: <hrp>1<data>, where the hrp carries the
// network ("otl_" on mainnet, "otl_esm_" on Esmeralda) and the payload
// is 64 bytes: the owner public key first, then the view key. The
// template needs the owner key: it is the payee identity in escrow
// creation, the juror identity at registration, and the key the
// account-address derivation uses.
//
// Verified against the live mainnet accounts: otl_12qsec87... decodes
// to owner key 50219c1fcc63ad6fd00f30f27d6e3f58c32bb66583fdb54c8c1db6794ca7445a
// and otl_1emjzdplk... decodes to cee42687f686ceaa8e6381c54f3ac21fd2f3cf418502dddccdd746d09f224743.
// Pure logic, no DOM and no network, so the Node test suite imports it.

import { bytesToHex } from "./verdict.js";

const CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const BECH32M_CONST = 0x2bc830a3;
const GENERATOR = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];

function polymod(values) {
  let chk = 1;
  for (const v of values) {
    const b = chk >> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i += 1) {
      if ((b >> i) & 1) chk ^= GENERATOR[i];
    }
  }
  return chk;
}

function hrpExpand(hrp) {
  const out = [];
  for (const ch of hrp) out.push(ch.charCodeAt(0) >> 5);
  out.push(0);
  for (const ch of hrp) out.push(ch.charCodeAt(0) & 31);
  return out;
}

// Decode a bech32m address into {hrp, payload}. Throws on a bad
// checksum, a bad character, or a payload that is not 64 bytes.
export function decodeOotleAddress(address) {
  if (typeof address !== "string") throw new Error("wallet address must be a string");
  const lower = address.toLowerCase();
  const pos = lower.lastIndexOf("1");
  if (pos < 1) throw new Error("wallet address has no bech32m separator");
  const hrp = lower.slice(0, pos);
  const data = lower.slice(pos + 1);
  if (data.length < 6) throw new Error("wallet address is too short");
  const values = [];
  for (const ch of data) {
    const idx = CHARSET.indexOf(ch);
    if (idx === -1) throw new Error(`wallet address has an invalid character ${ch}`);
    values.push(idx);
  }
  if (polymod(hrpExpand(hrp).concat(values)) !== BECH32M_CONST) {
    throw new Error("wallet address checksum does not verify");
  }
  const payload5 = values.slice(0, -6);
  let acc = 0;
  let bits = 0;
  const out = [];
  for (const v of payload5) {
    acc = (acc << 5) | v;
    bits += 5;
    while (bits >= 8) {
      bits -= 8;
      out.push((acc >> bits) & 0xff);
    }
  }
  if (bits > 0 && ((acc << (8 - bits)) & 0xff) !== 0) {
    throw new Error("wallet address has non-zero padding bits");
  }
  if (out.length !== 64) {
    throw new Error(`wallet address payload must be 64 bytes, got ${out.length}`);
  }
  const payload = new Uint8Array(out);
  return {
    hrp,
    ownerKey: bytesToHex(payload.slice(0, 32)),
    viewKey: bytesToHex(payload.slice(32, 64)),
  };
}

// The owner public key of a wallet address, as 64 hex characters.
// This is the identity the templates use for payers, payees, and jurors.
export function ownerKeyOf(address) {
  return decodeOotleAddress(address).ownerKey;
}
