// Transaction progress and result modals.
//
// The progress modal opens the moment an action is tapped and
// narrates each step, so the user never stares at a still screen.
// The result modal replaces it when the transaction confirms, is
// declined, is interrupted, or fails, and always shows the full
// transaction hash with a link to the public explorer.
//
// The DOM functions take the document, so the state machine is
// testable without a browser. The explorer is Veil, the public
// Tari Ootle explorer at https://explorer.tari.mw, which reads the
// same public mainnet indexer the app reads.

export const EXPLORER_URL = "https://explorer.tari.mw";

// The public page for one mainnet transaction.
export function txExplorerUrl(txId) {
  return `${EXPLORER_URL}/tx/${txId}`;
}

const TX_HASH_RE = /\b[0-9a-f]{64}\b/;

// The transaction hash inside a status string, or null.
export function extractTxId(text) {
  if (typeof text !== "string") return null;
  const match = TX_HASH_RE.exec(text);
  return match ? match[0] : null;
}

// Map a submitAndFinalize status string to a plain progress step.
// Returns { step, txId } where step is "approval", "submitting",
// "finalizing", or "slow".
export function progressStepFor(statusText) {
  const txId = extractTxId(statusText);
  if (/indexer is slow/i.test(statusText)) return { step: "slow", txId };
  if (/waiting for approval/i.test(statusText)) return { step: "approval", txId: null };
  if (/approved, submitting/i.test(statusText)) return { step: "submitting", txId: null };
  if (/submitted/i.test(statusText) || /waiting for finalization/i.test(statusText)) {
    return { step: "finalizing", txId };
  }
  return { step: "finalizing", txId };
}

export const TX_STEP_TEXT = {
  approval:
    "Waiting for your wallet approval. Check Sapient and approve the transaction.",
  submitting: "Approved. Submitting to the chain…",
  finalizing:
    "Transaction submitted. Waiting for the chain to confirm it. This is normally well under a minute.",
  slow: "The indexer is slow, still waiting. The transaction may already be confirmed; check the link below.",
};

const TX_RESULT_META = {
  done: { title: "Confirmed on chain", badge: "Confirmed", badgeClass: "badge badge-success" },
  declined: { title: "Declined in the wallet", badge: "Declined", badgeClass: "badge badge-neutral" },
  interrupted: { title: "Submitted, waiting for confirmation", badge: "Submitted", badgeClass: "badge badge-warning" },
  failed: { title: "The transaction did not go through", badge: "Failed", badgeClass: "badge badge-error" },
};

function el(doc, id) {
  return doc.getElementById(id);
}

function setText(node, text) {
  if (node) node.textContent = text;
}

// Show or hide a hash row, and fill in the full hash and the
// explorer link when a hash is given.
function showHashRow(doc, prefix, txId) {
  const row = el(doc, `${prefix}Hash`);
  const text = el(doc, `${prefix}HashText`);
  const link = el(doc, `${prefix}Link`);
  if (row) row.classList.toggle("hidden", !txId);
  if (text) text.textContent = txId || "";
  if (link && txId) link.href = txExplorerUrl(txId);
}

// Open the progress modal for an action. Call this the moment the
// user taps, before anything else happens.
export function openTxProgress(doc, label) {
  const modal = el(doc, "txProgressModal");
  if (!modal) return;
  setText(el(doc, "txProgressTitle"), label);
  setText(el(doc, "txProgressStep"), TX_STEP_TEXT.approval);
  showHashRow(doc, "txProgress", null);
  if (typeof modal.showModal === "function" && !modal.open) modal.showModal();
}

// Move the progress modal to the step a status string describes,
// and show the transaction hash and link as soon as it exists.
export function updateTxProgress(doc, statusText) {
  const { step, txId } = progressStepFor(statusText);
  setText(el(doc, "txProgressStep"), TX_STEP_TEXT[step]);
  if (txId) showHashRow(doc, "txProgress", txId);
}

// Close the progress modal and open the result modal for an
// outcome: "done", "declined", "interrupted", or "failed".
// followUp is an optional { label, href } for a button to view the
// updated record; it is only shown when given.
export function showTxResult(doc, { kind, label, txId = null, reason = "", followUp = null }) {
  closeTxProgress(doc);
  const modal = el(doc, "txResultModal");
  if (!modal) return;
  const meta = TX_RESULT_META[kind] || TX_RESULT_META.done;
  setText(el(doc, "txResultTitle"), meta.title);
  const badge = el(doc, "txResultBadge");
  if (badge) {
    badge.textContent = meta.badge;
    badge.className = meta.badgeClass;
  }
  const body = el(doc, "txResultBody");
  if (body) {
    if (kind === "done") body.textContent = `${label} is confirmed on chain.`;
    else if (kind === "declined") {
      body.textContent = `${label} was declined in the wallet. Nothing was submitted, and nothing changed on chain. Try again when you are ready.`;
    } else if (kind === "interrupted") {
      body.textContent = `${label} was submitted, but the chain has not confirmed it yet. It may still land. Check the transaction on the explorer.`;
    } else if (kind === "failed") {
      body.textContent = `${label} did not complete: ${reason}. Try the action again. If it keeps failing, check that your wallet has enough TARI for the fee and that you are on mainnet.`;
    }
  }
  showHashRow(doc, "txResult", txId);
  const followUpEl = el(doc, "txResultFollowUp");
  if (followUpEl) {
    const show = Boolean(followUp && followUp.href);
    followUpEl.classList.toggle("hidden", !show);
    if (show) {
      followUpEl.textContent = followUp.label;
      followUpEl.href = followUp.href;
    }
  }
  if (typeof modal.showModal === "function" && !modal.open) modal.showModal();
}

// Set the follow-up button on the open result modal, for when the
// record to view is only known after the transaction returns.
export function setTxResultFollowUp(doc, label, href) {
  const followUpEl = el(doc, "txResultFollowUp");
  if (!followUpEl) return;
  followUpEl.classList.toggle("hidden", !href);
  if (href) {
    followUpEl.textContent = label;
    followUpEl.href = href;
  }
}

export function closeTxProgress(doc) {
  const modal = el(doc, "txProgressModal");
  if (modal && modal.open && typeof modal.close === "function") modal.close();
}

export function closeTxResult(doc) {
  const modal = el(doc, "txResultModal");
  if (modal && modal.open && typeof modal.close === "function") modal.close();
}
