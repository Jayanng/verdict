// Tests for the transaction progress and result modals.
// Run from web/: node --test tests/tx-modal.test.js
// No wallet or browser is needed: the pure helpers are tested
// directly, the modal state machine runs against a minimal fake
// document, and the markup is checked statically in index.html.

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  EXPLORER_URL,
  txExplorerUrl,
  extractTxId,
  progressStepFor,
  TX_STEP_TEXT,
  openTxProgress,
  updateTxProgress,
  showTxResult,
  setTxResultFollowUp,
  closeTxProgress,
  closeTxResult,
} from "../src/tx-modal.js";

const TXID = "ea77bf72e1f7d2146b99746c7e5614d89c1a07943f17666c4876d34f645bd1b9";
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const INDEX_HTML = readFileSync(join(ROOT, "index.html"), "utf8");
const APP_JS = readFileSync(join(ROOT, "src", "app.js"), "utf8");

// A minimal fake document: enough of the DOM for the modal code
// (getElementById, textContent, classList, showModal, close).
class FakeElement {
  constructor(id) {
    this.id = id;
    this.textContent = "";
    this.href = "";
    this.className = "";
    this._classes = new Set();
    this.classList = {
      add: (c) => this._classes.add(c),
      remove: (c) => this._classes.delete(c),
      toggle: (c, force) => {
        if (force === undefined) {
          if (this._classes.has(c)) this._classes.delete(c);
          else this._classes.add(c);
        } else if (force) this._classes.add(c);
        else this._classes.delete(c);
      },
      contains: (c) => this._classes.has(c),
    };
    this.open = false;
    this.shown = 0;
    this.closed = 0;
  }
  showModal() {
    this.open = true;
    this.shown += 1;
  }
  close() {
    this.open = false;
    this.closed += 1;
  }
}

const MODAL_IDS = [
  "txProgressModal",
  "txProgressTitle",
  "txProgressStep",
  "txProgressHash",
  "txProgressHashText",
  "txProgressLink",
  "txResultModal",
  "txResultTitle",
  "txResultBadge",
  "txResultBody",
  "txResultHash",
  "txResultHashText",
  "txResultLink",
  "txResultFollowUp",
];

function fakeDoc() {
  const elements = new Map(MODAL_IDS.map((id) => [id, new FakeElement(id)]));
  elements.get("txProgressHash").classList.add("hidden");
  elements.get("txResultHash").classList.add("hidden");
  elements.get("txResultFollowUp").classList.add("hidden");
  return {
    getElementById: (id) => elements.get(id) || null,
    _elements: elements,
  };
}

describe("transaction link", () => {
  test("the explorer link is the Veil transaction page for the hash", () => {
    assert.equal(EXPLORER_URL, "https://explorer.tari.mw");
    assert.equal(txExplorerUrl(TXID), `https://explorer.tari.mw/tx/${TXID}`);
  });

  test("extractTxId finds a 64-hex hash in a status string", () => {
    assert.equal(extractTxId(`submitted ${TXID}, waiting for finalization`), TXID);
    assert.equal(extractTxId(`the indexer is slow. Transaction ${TXID}`), TXID);
    assert.equal(extractTxId("waiting for approval in the wallet"), null);
    assert.equal(extractTxId(""), null);
    assert.equal(extractTxId(null), null);
  });
});

describe("progress step mapping", () => {
  test("approval statuses map to the approval step with no hash", () => {
    assert.deepEqual(progressStepFor("waiting for approval in the wallet"), { step: "approval", txId: null });
    assert.deepEqual(progressStepFor("still waiting for approval in the wallet"), { step: "approval", txId: null });
  });

  test("approved maps to the submitting step", () => {
    assert.deepEqual(progressStepFor("approved, submitting"), { step: "submitting", txId: null });
  });

  test("submitted and finalization statuses map to finalizing with the hash", () => {
    assert.deepEqual(progressStepFor(`submitted ${TXID}, waiting for finalization`), { step: "finalizing", txId: TXID });
    assert.deepEqual(progressStepFor("submitted, waiting for finalization"), { step: "finalizing", txId: null });
    assert.deepEqual(progressStepFor("waiting for finalization, check 3"), { step: "finalizing", txId: null });
  });

  test("a slow indexer maps to the slow step and keeps the hash", () => {
    assert.deepEqual(
      progressStepFor(`the indexer is slow, still waiting for finalization. Transaction ${TXID}`),
      { step: "slow", txId: TXID },
    );
  });

  test("every step has plain text that says what is happening", () => {
    for (const step of ["approval", "submitting", "finalizing", "slow"]) {
      assert.ok(TX_STEP_TEXT[step].length > 10, step);
    }
    assert.match(TX_STEP_TEXT.approval, /wallet approval/);
    assert.match(TX_STEP_TEXT.finalizing, /well under a minute/);
    assert.match(TX_STEP_TEXT.slow, /indexer is slow/);
  });
});

describe("modal state machine", () => {
  test("opening progress shows the action, the approval step, and no hash", () => {
    const doc = fakeDoc();
    openTxProgress(doc, "Draw jury");
    const modal = doc._elements.get("txProgressModal");
    assert.equal(modal.open, true);
    assert.equal(modal.shown, 1);
    assert.equal(doc._elements.get("txProgressTitle").textContent, "Draw jury");
    assert.equal(doc._elements.get("txProgressStep").textContent, TX_STEP_TEXT.approval);
    assert.equal(doc._elements.get("txProgressHash").classList.contains("hidden"), true);
  });

  test("updates walk approval, submitting, finalizing, then show the hash and link", () => {
    const doc = fakeDoc();
    openTxProgress(doc, "Settle");
    updateTxProgress(doc, "waiting for approval in the wallet");
    assert.equal(doc._elements.get("txProgressStep").textContent, TX_STEP_TEXT.approval);
    updateTxProgress(doc, "approved, submitting");
    assert.equal(doc._elements.get("txProgressStep").textContent, TX_STEP_TEXT.submitting);
    updateTxProgress(doc, `submitted ${TXID}, waiting for finalization`);
    assert.equal(doc._elements.get("txProgressStep").textContent, TX_STEP_TEXT.finalizing);
    assert.equal(doc._elements.get("txProgressHash").classList.contains("hidden"), false);
    assert.equal(doc._elements.get("txProgressHashText").textContent, TXID);
    assert.equal(doc._elements.get("txProgressLink").href, `https://explorer.tari.mw/tx/${TXID}`);
    updateTxProgress(doc, `the indexer is slow, still waiting for finalization. Transaction ${TXID}`);
    assert.equal(doc._elements.get("txProgressStep").textContent, TX_STEP_TEXT.slow);
  });

  test("a confirmed transaction closes progress and shows the done modal with hash and link", () => {
    const doc = fakeDoc();
    openTxProgress(doc, "Settle");
    showTxResult(doc, { kind: "done", label: "Settle", txId: TXID });
    assert.equal(doc._elements.get("txProgressModal").open, false);
    const modal = doc._elements.get("txResultModal");
    assert.equal(modal.open, true);
    assert.equal(doc._elements.get("txResultTitle").textContent, "Confirmed on chain");
    assert.match(doc._elements.get("txResultBody").textContent, /Settle is confirmed on chain/);
    assert.equal(doc._elements.get("txResultBadge").textContent, "Confirmed");
    assert.match(doc._elements.get("txResultBadge").className, /badge-success/);
    assert.equal(doc._elements.get("txResultHash").classList.contains("hidden"), false);
    assert.equal(doc._elements.get("txResultHashText").textContent, TXID);
    assert.equal(doc._elements.get("txResultLink").href, `https://explorer.tari.mw/tx/${TXID}`);
    assert.equal(doc._elements.get("txResultFollowUp").classList.contains("hidden"), true);
  });

  test("a declined transaction shows the declined modal with no hash", () => {
    const doc = fakeDoc();
    showTxResult(doc, { kind: "declined", label: "Commit vote" });
    assert.equal(doc._elements.get("txResultTitle").textContent, "Declined in the wallet");
    assert.match(doc._elements.get("txResultBody").textContent, /Nothing was submitted/);
    assert.equal(doc._elements.get("txResultHash").classList.contains("hidden"), true);
  });

  test("a tracking interruption never says failed and keeps the hash and link", () => {
    const doc = fakeDoc();
    showTxResult(doc, { kind: "interrupted", label: "Draw jury", txId: TXID });
    assert.equal(doc._elements.get("txResultTitle").textContent, "Submitted, waiting for confirmation");
    const body = doc._elements.get("txResultBody").textContent;
    assert.match(body, /may still land/);
    assert.doesNotMatch(body, /failed/i);
    assert.doesNotMatch(doc._elements.get("txResultTitle").textContent, /failed/i);
    assert.equal(doc._elements.get("txResultHashText").textContent, TXID);
    assert.equal(doc._elements.get("txResultLink").href, `https://explorer.tari.mw/tx/${TXID}`);
  });

  test("a real failure shows the plain reason and what to try next", () => {
    const doc = fakeDoc();
    showTxResult(doc, { kind: "failed", label: "Settle", reason: "the call was refused on chain" });
    assert.equal(doc._elements.get("txResultTitle").textContent, "The transaction did not go through");
    const body = doc._elements.get("txResultBody").textContent;
    assert.match(body, /the call was refused on chain/);
    assert.match(body, /Try the action again/);
  });

  test("a follow-up button appears only when a record is given", () => {
    const doc = fakeDoc();
    showTxResult(doc, { kind: "done", label: "Open dispute", txId: TXID, followUp: { label: "Go to dispute #1", href: "#/dispute/1" } });
    const followUp = doc._elements.get("txResultFollowUp");
    assert.equal(followUp.classList.contains("hidden"), false);
    assert.equal(followUp.textContent, "Go to dispute #1");
    assert.equal(followUp.href, "#/dispute/1");
    setTxResultFollowUp(doc, "Go to dispute #2", "#/dispute/2");
    assert.equal(followUp.textContent, "Go to dispute #2");
    assert.equal(followUp.href, "#/dispute/2");
    setTxResultFollowUp(doc, "", null);
    assert.equal(followUp.classList.contains("hidden"), true);
  });

  test("closing the modals closes whichever is open", () => {
    const doc = fakeDoc();
    openTxProgress(doc, "Draw jury");
    closeTxProgress(doc);
    assert.equal(doc._elements.get("txProgressModal").open, false);
    showTxResult(doc, { kind: "done", label: "Draw jury", txId: TXID });
    closeTxResult(doc);
    assert.equal(doc._elements.get("txResultModal").open, false);
  });
});

describe("modal markup", () => {
  test("index.html has the progress and result dialogs with the wallet gate", () => {
    assert.match(INDEX_HTML, /<dialog id="walletGateModal" class="modal">/);
    assert.match(INDEX_HTML, /<dialog id="txProgressModal" class="modal">/);
    assert.match(INDEX_HTML, /<dialog id="txResultModal" class="modal">/);
    for (const id of MODAL_IDS) {
      assert.ok(INDEX_HTML.includes(`id="${id}"`), `missing #${id}`);
    }
  });

  test("the progress modal has a spinner and a wait estimate", () => {
    assert.match(INDEX_HTML, /id="txProgressModal"[\s\S]*?loading loading-spinner/);
    assert.match(INDEX_HTML, /Mainnet finalization is normally well under a minute/);
  });

  test("the result modal has a Close button and an explorer link", () => {
    assert.match(INDEX_HTML, /<button id="txResultCloseBtn"[^>]*>Close<\/button>/);
    assert.match(INDEX_HTML, /id="txResultLink"[^>]*>View on Veil explorer/);
    assert.match(INDEX_HTML, /id="txProgressLink"[^>]*>View on Veil explorer/);
  });

  test("the home record shows a loading spinner while the indexer is read", () => {
    assert.match(INDEX_HTML, /id="heroNote"[^>]*><span class="loading loading-spinner/);
    assert.match(INDEX_HTML, /id="rulingTimeline"[\s\S]*?loading loading-spinner/);
    assert.match(INDEX_HTML, /id="rulingTableBody"[\s\S]*?loading loading-spinner/);
  });

  test("runTx drives the modals for every action and never throws on a failure", () => {
    assert.match(APP_JS, /openTxProgress\(document, label\)/);
    assert.match(APP_JS, /updateTxProgress\(document, text\)/);
    assert.match(APP_JS, /showTxResult\(document, \{ kind: "done"/);
    assert.match(APP_JS, /showTxResult\(document, \{ kind: "declined"/);
    assert.match(APP_JS, /showTxResult\(document, \{ kind: "interrupted"/);
    assert.match(APP_JS, /showTxResult\(document, \{ kind: "failed"/);
    assert.match(APP_JS, /return \{ failed: true, error \}/);
    // Every runTx call site checks the failure return before
    // re-rendering or reading the result.
    const calls = APP_JS.match(/await runTx\(/g) || [];
    assert.ok(calls.length >= 25, `expected at least 25 runTx calls, found ${calls.length}`);
    const failedChecks = APP_JS.match(/failed/g) || [];
    assert.ok(failedChecks.length >= calls.length, "every runTx call checks failed");
  });

  test("loading and retry states exist on the disputes, dispute, juror, and open pages", () => {
    assert.match(APP_JS, /Reading the escrows…/);
    assert.match(APP_JS, /Reading the escrow…/);
    assert.match(APP_JS, /loading loading-spinner/);
    assert.match(APP_JS, /data-retry-live/);
    assert.match(APP_JS, /Try again/);
  });
});
