// Tests for web/src/live-dispute.js: the live mainnet dispute record
// shown on the home page, the disputes list, and the live dispute page.
// Run from web/: node --test tests/live-dispute.test.js
// These are consistency checks on the published record, not chain reads:
// amounts must conserve exactly, every id must carry its prefix, and
// every transaction hash must be hex.

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { LIVE } from "../src/live-dispute.js";

const isHex = (s) => /^[0-9a-f]+$/.test(s);

describe("live mainnet dispute record", () => {
  test("is marked live on Tari mainnet", () => {
    assert.equal(LIVE.live, true);
    assert.equal(LIVE.network, "Tari mainnet");
  });

  test("template and component ids carry their prefixes", () => {
    assert.ok(LIVE.courtTemplate.startsWith("template_"));
    assert.ok(LIVE.milestoneEscrowTemplate.startsWith("template_"));
    assert.ok(LIVE.paymentEscrowTemplate.startsWith("template_"));
    assert.ok(LIVE.courtComponent.startsWith("component_"));
    assert.ok(LIVE.escrowComponent.startsWith("component_"));
  });

  test("amounts conserve exactly", () => {
    const d = LIVE.dispute;
    assert.equal(d.payeeAmount + d.payerAmount + d.fees, d.principal);
    assert.equal(d.fees, d.panel.length * d.jurorFee);
    assert.equal(d.fees, 15000);
    assert.equal(d.payerAmount, 485000);
  });

  test("all three jurors voted refund", () => {
    const d = LIVE.dispute;
    assert.equal(d.panel.length, 3);
    assert.deepEqual(d.votes, [1, 1, 1]);
    assert.equal(d.outcome, "refund");
    assert.equal(d.status, "settled");
    for (const juror of d.panel) {
      assert.equal(juror.vote, 1);
      assert.ok(isHex(juror.key));
      assert.ok(isHex(juror.commitTx));
      assert.ok(isHex(juror.revealTx));
    }
  });

  test("every transaction hash in the timeline is hex", () => {
    const d = LIVE.dispute;
    const txs = [
      d.openTx,
      d.fundTx,
      d.drawTx,
      ...d.commitTxs,
      ...d.revealTxs,
      d.settleTx,
      LIVE.courtTemplateTx,
      LIVE.milestoneEscrowTemplateTx,
      LIVE.paymentEscrowTemplateTx,
    ];
    assert.ok(txs.length > 0);
    for (const tx of txs) assert.ok(isHex(tx), tx);
  });

  test("fee claims match the juror fees", () => {
    const d = LIVE.dispute;
    assert.equal(d.feeClaims.length, d.panel.length);
    for (const claim of d.feeClaims) {
      assert.equal(claim.amount, d.jurorFee);
    }
    const claimed = d.feeClaims.filter((c) => c.claimed);
    for (const claim of claimed) {
      assert.ok(claim.claimTx && isHex(claim.claimTx));
    }
  });

  test("epochs run in order", () => {
    const d = LIVE.dispute;
    assert.ok(d.openEpoch < d.drawEpoch);
    assert.ok(d.drawEpoch < d.commitDeadlineEpoch);
    assert.ok(d.commitDeadlineEpoch < d.revealEpoch);
    assert.ok(d.revealEpoch < d.settleEpoch);
  });
});
