// CBOR decoding and Ootle component-state decoding.
//
// The public indexer returns a component's state as base64 CBOR:
//   GET /substates/{id} -> {version, state: {up: {substate: "<base64 CBOR>"}}}
// The CBOR is serde's tuple encoding: structs are arrays in field
// declaration order, enums are [variant_index, ...], Option is null or
// the value, ComponentAddress is CBOR tag 128 over 32 bytes, VaultId is
// tag 132 over 32 bytes, and hashes and keys are raw 32-byte strings.
// The top level is [0, [[header, body]]] and the body is [state].
//
// This module is pure logic with no DOM and no network, so the Node
// test suite imports it directly. The layouts below are the field
// orders in templates/verdict/src/lib.rs, templates/payment-escrow/
// src/lib.rs, and templates/milestone-escrow/src/lib.rs, verified
// against the live mainnet court and payment escrow components.

import { bytesToHex } from "./verdict.js";

export function base64ToBytes(b64) {
  if (typeof Buffer !== "undefined") {
    return new Uint8Array(Buffer.from(b64, "base64"));
  }
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

// A generic CBOR decoder. Returns numbers as Number when they fit the
// safe integer range and as BigInt otherwise, byte strings as
// Uint8Array, text as string, arrays as Array, maps as Map, tags as
// {tag, value}, and true/false/null as themselves.
export function decodeCbor(bytes) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let pos = 0;
  const read = (n) => {
    if (pos + n > data.length) throw new Error("CBOR input is truncated");
    const out = data.slice(pos, pos + n);
    pos += n;
    return out;
  };
  const u8 = () => {
    if (pos >= data.length) throw new Error("CBOR input is truncated");
    return data[pos++];
  };
  function uintValue(ai) {
    if (ai < 24) return BigInt(ai);
    if (ai === 24) return BigInt(u8());
    if (ai === 25) {
      const b = read(2);
      return BigInt((b[0] << 8) | b[1]);
    }
    if (ai === 26) {
      const b = read(4);
      return BigInt(
        (BigInt(b[0]) << 24n) | (BigInt(b[1]) << 16n) | (BigInt(b[2]) << 8n) | BigInt(b[3]),
      );
    }
    if (ai === 27) {
      const b = read(8);
      let v = 0n;
      for (const byte of b) v = (v << 8n) | BigInt(byte);
      return v;
    }
    throw new Error(`unsupported CBOR additional information ${ai}`);
  }
  function numberOrBigInt(v) {
    return v <= BigInt(Number.MAX_SAFE_INTEGER) && v >= BigInt(Number.MIN_SAFE_INTEGER)
      ? Number(v)
      : v;
  }
  function value() {
    const b = u8();
    const mt = b >> 5;
    const ai = b & 0x1f;
    if (mt === 0) return numberOrBigInt(uintValue(ai));
    if (mt === 1) return numberOrBigInt(-1n - uintValue(ai));
    if (mt === 2) return read(Number(uintValue(ai)));
    if (mt === 3) {
      const bytes = read(Number(uintValue(ai)));
      return new TextDecoder().decode(bytes);
    }
    if (mt === 4) {
      const len = Number(uintValue(ai));
      return Array.from({ length: len }, () => value());
    }
    if (mt === 5) {
      const len = Number(uintValue(ai));
      const out = new Map();
      for (let i = 0; i < len; i += 1) out.set(value(), value());
      return out;
    }
    if (mt === 6) {
      const tag = Number(uintValue(ai));
      return { tag, value: value() };
    }
    if (mt === 7) {
      if (ai === 20) return false;
      if (ai === 21) return true;
      if (ai === 22) return null;
      if (ai === 23) return undefined;
      if (ai === 25) {
        const bytes = read(2);
        const view = new DataView(bytes.buffer, bytes.byteOffset, 2);
        return view.getFloat16(0, false);
      }
      if (ai === 26) {
        const bytes = read(4);
        return new DataView(bytes.buffer, bytes.byteOffset, 4).getFloat32(0, false);
      }
      if (ai === 27) {
        const bytes = read(8);
        return new DataView(bytes.buffer, bytes.byteOffset, 8).getFloat64(0, false);
      }
      throw new Error(`unsupported CBOR simple value ${ai}`);
    }
    throw new Error(`unsupported CBOR major type ${mt}`);
  }
  const out = value();
  if (pos !== data.length) throw new Error("trailing bytes after the CBOR value");
  return out;
}

// ----- value helpers -----

function hex(bytes) {
  if (!(bytes instanceof Uint8Array)) throw new Error("expected a CBOR byte string");
  return bytesToHex(bytes);
}

function componentId(tagged) {
  if (!tagged || tagged.tag !== 128 || !(tagged.value instanceof Uint8Array)) {
    throw new Error("expected a CBOR tag 128 component address");
  }
  return `component_${hex(tagged.value)}`;
}

function vaultId(tagged) {
  if (!tagged || tagged.tag !== 132 || !(tagged.value instanceof Uint8Array)) {
    throw new Error("expected a CBOR tag 132 vault id");
  }
  return `vault_${hex(tagged.value)}`;
}

function amount(value) {
  if (typeof value === "number") return value;
  if (typeof value === "bigint") return value;
  throw new Error("expected a CBOR unsigned integer amount");
}

// ----- component state -----

// Navigate the [0, [[header, body]]] wrapper to the state's raw array
// and the header's template address bytes.
export function unwrapSubstate(base64) {
  const decoded = decodeCbor(base64ToBytes(base64));
  if (!Array.isArray(decoded) || decoded.length !== 2) {
    throw new Error("substate value is not a [variant, value] pair");
  }
  const inner = decoded[1];
  if (!Array.isArray(inner) || inner.length !== 1) {
    throw new Error("substate value has no component");
  }
  const component = inner[0];
  if (!Array.isArray(component) || component.length !== 2) {
    throw new Error("component value is not a [header, body] pair");
  }
  const [header, body] = component;
  if (!Array.isArray(header) || header.length < 1) {
    throw new Error("component header is missing");
  }
  if (!Array.isArray(body) || body.length !== 1) {
    throw new Error("component body is missing");
  }
  const template = header[0] instanceof Uint8Array ? hex(header[0]) : null;
  return { template, state: body[0] };
}

const DISPUTE_FIELDS = [
  "escrow", "openEpoch", "openEpochHash", "drawEpoch", "drawHash",
  "revealDeadline", "commitDeadline", "drawn", "settled", "closedNoRuling",
  "outcome", "payeeAmount", "payerAmount", "feesPaid", "round",
  "replacementUsed", "reschedules", "failedJurors", "appealFailedJurors",
  "claims", "eligiblePool", "panel", "payerEvidence", "payeeEvidence",
  "commits", "reveals", "appealed", "appellant", "appellantAccount",
  "appealFee", "appealDrawEpoch", "appealDrawHash", "appealRevealDeadline",
  "appealCommitDeadline", "appealDrawn", "appealReplacementUsed",
  "appealRound", "appealReschedules", "appealPanel", "appealCommits",
  "appealReveals",
];

function decodeEvidenceItem(raw) {
  if (raw === null) return null;
  if (!Array.isArray(raw) || raw.length !== 3) {
    throw new Error("evidence item is not a [sha256, uri, bytes_len] triple");
  }
  return { sha256: hex(raw[0]), uri: raw[1], bytesLen: amount(raw[2]) };
}

function decodeDispute(raw) {
  if (!Array.isArray(raw) || raw.length !== DISPUTE_FIELDS.length) {
    throw new Error(`dispute is not a ${DISPUTE_FIELDS.length}-field array`);
  }
  const d = { id: null };
  DISPUTE_FIELDS.forEach((name, i) => {
    d[name] = raw[i];
  });
  d.escrow = componentId(d.escrow);
  d.openEpochHash = hex(d.openEpochHash);
  d.drawHash = hex(d.drawHash);
  d.payeeAmount = amount(d.payeeAmount);
  d.payerAmount = amount(d.payerAmount);
  d.feesPaid = amount(d.feesPaid);
  d.appealFee = amount(d.appealFee);
  d.appealDrawHash = hex(d.appealDrawHash);
  d.failedJurors = d.failedJurors.map((k) => hex(k));
  d.appealFailedJurors = d.appealFailedJurors.map((k) => hex(k));
  d.claims = d.claims.map((c) => ({
    juror: hex(c[0]),
    amount: amount(c[1]),
    claimed: c[2],
  }));
  d.eligiblePool = d.eligiblePool.map((k) => hex(k));
  d.panel = d.panel.map((k) => hex(k));
  d.payerEvidence = d.payerEvidence.map(decodeEvidenceItem);
  d.payeeEvidence = d.payeeEvidence.map(decodeEvidenceItem);
  d.commits = d.commits.map((c) => ({ juror: hex(c[0]), commitment: hex(c[1]) }));
  d.reveals = d.reveals.map((r) => ({ juror: hex(r[0]), vote: r[1] }));
  d.appellant = d.appellant === null ? null : hex(d.appellant);
  d.appellantAccount = d.appellantAccount === null ? null : componentId(d.appellantAccount);
  d.appealPanel = d.appealPanel.map((k) => hex(k));
  d.appealCommits = d.appealCommits.map((c) => ({ juror: hex(c[0]), commitment: hex(c[1]) }));
  d.appealReveals = d.appealReveals.map((r) => ({ juror: hex(r[0]), vote: r[1] }));
  return d;
}

export function decodeCourtState(base64) {
  const { template, state } = unwrapSubstate(base64);
  if (!Array.isArray(state) || state.length !== 4) {
    throw new Error("court state is not a [disputes, jurors, bond_vault, fee_vault] array");
  }
  const [disputes, jurors, bondVault, feeVault] = state;
  const decoded = disputes.map((raw, i) => {
    const d = decodeDispute(raw);
    d.id = i;
    return d;
  });
  return {
    template: template ? `template_${template}` : null,
    disputes: decoded,
    jurors: jurors.map((j) => ({ key: hex(j[0]), bond: amount(j[1]) })),
    bondVault: vaultId(bondVault),
    feeVault: vaultId(feeVault),
  };
}

function decodeEscrowCommon(raw) {
  return {
    arbitrator: componentId(raw[0]),
    payer: hex(raw[1]),
    payee: hex(raw[2]),
    vault: vaultId(raw[3]),
  };
}

export function decodePaymentEscrowState(base64) {
  const { template, state } = unwrapSubstate(base64);
  if (!Array.isArray(state) || state.length !== 15) {
    throw new Error("payment escrow state is not a 15-field array");
  }
  return {
    template: template ? `template_${template}` : null,
    kind: "payment",
    ...decodeEscrowCommon(state),
    amount: amount(state[4]),
    deadline: state[5],
    funded: amount(state[6]),
    delivered: state[7],
    released: state[8],
    ruledAmount: amount(state[9]),
    frozen: state[10],
    frozenDisputeId: state[11],
    rulingExecuted: state[12],
    cancelled: state[13],
    refunded: state[14],
  };
}

export function decodeMilestoneEscrowState(base64) {
  const { template, state } = unwrapSubstate(base64);
  if (!Array.isArray(state) || state.length !== 14) {
    throw new Error("milestone escrow state is not a 14-field array");
  }
  return {
    template: template ? `template_${template}` : null,
    kind: "milestone",
    ...decodeEscrowCommon(state),
    milestones: state[4].map((m) => ({
      amount: amount(m[0]),
      delivered: m[1],
      released: m[2],
    })),
    total: amount(state[5]),
    deadline: state[6],
    funded: amount(state[7]),
    released: amount(state[8]),
    frozen: state[9],
    frozenDisputeId: state[10],
    rulingExecuted: state[11],
    cancelled: state[12],
    refunded: state[13],
  };
}

// Decode either escrow kind from the template address in the header.
export function decodeEscrowState(base64, milestoneTemplate, paymentTemplate) {
  const { template } = unwrapSubstate(base64);
  if (template === milestoneTemplate) return decodeMilestoneEscrowState(base64);
  if (template === paymentTemplate) return decodePaymentEscrowState(base64);
  throw new Error(`unknown escrow template ${template}`);
}
