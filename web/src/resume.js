// Resume an in-progress escrow on the open page: paste an escrow
// component address or a creation transaction hash, and the page
// picks the flow up at the right step. Everything is read live
// from the public indexer, so the resumed state is real, never a
// saved flag. Pure logic with injected fetchers, so the Node test
// suite drives it with stubs; the browser passes the real indexer
// functions from live-client.js.

import {
  COURT_COMPONENT,
  MILESTONE_ESCROW_TEMPLATE,
  PAYMENT_ESCROW_TEMPLATE,
} from "./live.js";

// A transaction hash only resolves while the indexer still holds
// the result. The indexer drops transactions entirely after a short
// while (a transaction from two days earlier is already unknown to
// it), and the Veil explorer reads from the same indexer with no
// public lookup of its own. An escrow address always resolves.
export const RESUME_TX_NOTE =
  "A transaction hash only works while it is recent. The indexer keeps transaction results for a short while, then drops them, so an older hash cannot be resolved. An escrow address always works.";

export function isEscrowAddress(value) {
  return typeof value === "string" && /^component_[0-9a-fA-F]{64}$/.test(value.trim());
}

export function isTxHash(value) {
  return typeof value === "string" && /^[0-9a-fA-F]{64}$/.test(value.trim());
}

export function classifyResumeInput(raw) {
  const value = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (/^component_[0-9a-f]{64}$/.test(value)) return { kind: "escrow", value };
  if (/^[0-9a-f]{64}$/.test(value)) return { kind: "tx", value };
  return { kind: "invalid", value };
}

// Funding math for a live escrow state: payment escrows carry
// amount, milestone escrows carry total. Funding can be partial on
// chain, so the amount left to fund is the total minus what is
// already in the vault.
export function escrowFunding(state) {
  const total = state.kind === "milestone" ? state.total : state.amount;
  const funded = state.funded;
  const totalNum = typeof total === "bigint" ? Number(total) : total;
  const fundedNum = typeof funded === "bigint" ? Number(funded) : funded;
  return {
    total: totalNum,
    funded: fundedNum,
    remaining: Math.max(0, totalNum - fundedNum),
    isFunded: fundedNum >= totalNum,
  };
}

// Read one escrow live and check it is one of ours: the template
// must be one of the two Verdict escrow templates and the
// arbitrator must be the Verdict court. Returns the resume record:
// the escrow address, its kind, the live funding state, the
// deadline, and the dispute already opened on it, if any.
export async function checkEscrowLive(address, { fetchEscrowState, disputes = [] }) {
  let state;
  try {
    state = await fetchEscrowState(address);
  } catch (error) {
    const message = error && error.message ? error.message : String(error);
    if (/indexer 404/.test(message)) {
      throw new Error("No escrow exists at that address on mainnet.");
    }
    if (/unknown escrow template/.test(message)) {
      throw new Error("That component is not a Verdict escrow.");
    }
    throw error;
  }
  if (state.template !== PAYMENT_ESCROW_TEMPLATE && state.template !== MILESTONE_ESCROW_TEMPLATE) {
    throw new Error("That component is not a Verdict escrow.");
  }
  if (state.arbitrator !== COURT_COMPONENT) {
    throw new Error("That escrow does not use the Verdict court as arbitrator, so it cannot be opened here.");
  }
  const funding = escrowFunding(state);
  const dispute = Array.isArray(disputes)
    ? disputes.find((d) => d.escrow === address)
    : undefined;
  return {
    escrow: address,
    kind: state.kind,
    ...funding,
    deadline: state.deadline,
    disputeId: dispute ? dispute.id : null,
  };
}

// Resolve a creation transaction hash through the indexer result
// endpoint. The result holds the created component address in its
// execution result. A null result means the indexer no longer
// holds the transaction (pruned), which is reported plainly
// instead of pretending the hash is wrong.
export async function resolveTxHash(txId, deps) {
  const result = await deps.fetchTxResult(txId);
  if (result === null) {
    throw new Error(
      "The indexer no longer holds that transaction. Transaction results are only kept for a short while, so an older hash cannot be resolved. Paste the escrow address instead.",
    );
  }
  if (typeof result === "string") {
    throw new Error("That transaction is still pending on the indexer. Wait a moment and try again.");
  }
  if (result.Rejected) {
    const detail = result.Rejected.details
      ? JSON.stringify(result.Rejected.details).slice(0, 200)
      : "the transaction was rejected";
    throw new Error(`That transaction was rejected on chain: ${detail}. It created no escrow.`);
  }
  if (!result.Finalized) {
    throw new Error("The indexer returned no final result for that transaction yet. Try again in a moment.");
  }
  const created = deps.decodeExecutionResult(result.Finalized.execution_result);
  if (typeof created !== "string" || !created.startsWith("component_")) {
    throw new Error("That transaction did not create an escrow component.");
  }
  const record = await checkEscrowLive(created, deps);
  return { ...record, createTx: txId };
}

// Resolve whatever the user pasted: an escrow address or a
// transaction hash. Anything else is a plain error.
export async function resolveResumeInput(raw, deps) {
  const input = classifyResumeInput(raw);
  if (input.kind === "escrow") return checkEscrowLive(input.value, deps);
  if (input.kind === "tx") return resolveTxHash(input.value, deps);
  throw new Error("Paste an escrow address (component_…) or a transaction hash (64 hex characters).");
}

// Build the saved open flow for a resumed escrow. The amount to
// fund is what is still missing, not the full principal, so the
// Fund button sends the right bucket when funding was partial.
// No funding transaction is recorded: the live read is the proof,
// and a hash is never invented. A dispute already opened on the
// escrow is kept, so Step 3 links straight to it. A previous
// flow for a different escrow is dropped whole, so no stale
// funding or dispute flag leaks across.
export function flowFromResume(record, previous = {}) {
  const flow = {
    escrow: record.escrow,
    amount: record.remaining,
    type: record.kind,
    deadline: record.deadline,
  };
  if (record.createTx) {
    flow.createTx = record.createTx;
  } else if (previous.escrow === record.escrow && previous.createTx) {
    flow.createTx = previous.createTx;
  }
  if (record.isFunded) flow.fundedLive = true;
  if (record.disputeId !== null && record.disputeId !== undefined) {
    flow.disputeId = record.disputeId;
  }
  return flow;
}
