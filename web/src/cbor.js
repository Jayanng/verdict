// CBOR encoding for Ootle instruction arguments.
//
// Every instruction arg the Verdict court and escrows take is passed as
// {"Literal": "<CBOR hex>"} or {"Workspace": {"id": n}}. The encodings
// here are the ground truth from the proven mainnet run: 500,000 encodes
// as "1a0007a120", 30,000 as "197530", the TARI resource as
// "d8835820" + "01" repeated 32 times, a component address as
// "d8805820" + its 32 bytes, a resource address as "d8835820" + its
// 32 bytes, and a raw 32-byte value as "5820" + its bytes.
//
// Pure logic, no DOM and no network, so the Node test suite imports it
// directly. Amounts are BigInt end to end where they can exceed the
// safe integer range; a Number amount must be a safe integer.

export function cborU64(value) {
  let v;
  if (typeof value === "bigint") {
    v = value;
  } else if (typeof value === "number" && Number.isSafeInteger(value)) {
    v = BigInt(value);
  } else {
    throw new Error("u64 value must be a whole number within the safe integer range");
  }
  if (v < 0n || v > 0xffffffffffffffffn) throw new Error("u64 value out of range");
  if (v < 24n) return v.toString(16).padStart(2, "0");
  if (v < 256n) return `18${v.toString(16).padStart(2, "0")}`;
  if (v < 65536n) return `19${v.toString(16).padStart(4, "0")}`;
  if (v < 4294967296n) return `1a${v.toString(16).padStart(8, "0")}`;
  return `1b${v.toString(16).padStart(16, "0")}`;
}

// A raw byte string of exactly 32 bytes: 0x58 (one-byte length) 0x20 (32)
// followed by the bytes. Used for hashes, salts, commitments, and keys.
export function cborBytes32(hex) {
  const clean = strip0x(hex);
  if (!/^[0-9a-fA-F]*$/.test(clean)) throw new Error("bytes must be hex");
  if (clean.length !== 64) throw new Error("32-byte value must be 64 hex characters");
  return `5820${clean.toLowerCase()}`;
}

// A byte string of any length: 0x40 + length for under 24 bytes,
// 0x58 + one length byte for 24..255, 0x59 + two length bytes after that.
export function cborBytes(hex) {
  const clean = strip0x(hex);
  if (!/^[0-9a-fA-F]*$/.test(clean) || clean.length % 2 !== 0) {
    throw new Error("bytes must be an even-length hex string");
  }
  const len = clean.length / 2;
  if (len < 24) return `${(0x40 + len).toString(16).padStart(2, "0")}${clean.toLowerCase()}`;
  if (len < 256) return `58${len.toString(16).padStart(2, "0")}${clean.toLowerCase()}`;
  return `59${len.toString(16).padStart(4, "0")}${clean.toLowerCase()}`;
}

// A UTF-8 text string: 0x60 + length for under 24 bytes, 0x78 + one
// length byte for 24..255, 0x79 + two length bytes after that.
export function cborText(value) {
  if (typeof value !== "string") throw new Error("text value must be a string");
  const bytes = new TextEncoder().encode(value);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  const len = bytes.length;
  if (len < 24) return `${(0x60 + len).toString(16).padStart(2, "0")}${hex}`;
  if (len < 256) return `78${len.toString(16).padStart(2, "0")}${hex}`;
  return `79${len.toString(16).padStart(4, "0")}${hex}`;
}

// A CBOR array of already-encoded items, given as hex strings.
export function cborArray(items) {
  if (!Array.isArray(items)) throw new Error("array items must be an array");
  if (items.length < 24) {
    return `${(0x80 + items.length).toString(16).padStart(2, "0")}${items.join("")}`;
  }
  if (items.length < 256) {
    return `98${items.length.toString(16).padStart(2, "0")}${items.join("")}`;
  }
  throw new Error("array too long to encode here");
}

export function cborBool(value) {
  if (value === true) return "f5";
  if (value === false) return "f4";
  throw new Error("bool value must be true or false");
}

export function cborNull() {
  return "f6";
}

// A component address: CBOR tag 128 around the 32-byte address.
// Accepts "component_<64 hex>" or a bare 64-hex string.
export function cborComponentAddress(address) {
  return `d8805820${addressBytes(address, "component_")}`;
}

// A resource address: CBOR tag 131 around the 32-byte address.
// Accepts "resource_<64 hex>" or a bare 64-hex string.
export function cborResourceAddress(address) {
  return `d8835820${addressBytes(address, "resource_")}`;
}

function addressBytes(address, prefix) {
  if (typeof address !== "string") throw new Error("address must be a string");
  const clean = address.startsWith(prefix) ? address.slice(prefix.length) : strip0x(address);
  if (!/^[0-9a-fA-F]{64}$/.test(clean)) {
    throw new Error(`address must be ${prefix}<64 hex> or a bare 64-hex string`);
  }
  return clean.toLowerCase();
}

function strip0x(value) {
  return value.startsWith("0x") ? value.slice(2) : value;
}

// Instruction argument wrappers, exactly as the transaction submitter
// expects them.
export function literal(cborHex) {
  if (typeof cborHex !== "string" || !/^[0-9a-fA-F]*$/.test(cborHex) || cborHex.length % 2 !== 0) {
    throw new Error("literal argument must be an even-length hex string");
  }
  return { Literal: cborHex.toLowerCase() };
}

export function workspace(id) {
  if (!Number.isSafeInteger(id) || id < 0) {
    throw new Error("workspace id must be a non-negative whole number");
  }
  return { Workspace: { id, offset: null } };
}

// Convenience: a Literal u64 argument, a Literal 32-byte argument, a
// Literal component-address argument, and a Literal resource-address
// argument, the four shapes the court and escrow calls use.
export const litU64 = (value) => literal(cborU64(value));
export const litBytes32 = (hex) => literal(cborBytes32(hex));
export const litComponent = (address) => literal(cborComponentAddress(address));
export const litResource = (address) => literal(cborResourceAddress(address));
export const litText = (value) => literal(cborText(value));
export const litTuple = (items) => literal(cborArray(items));
