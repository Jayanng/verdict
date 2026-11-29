// Tests for resuming an in-progress escrow on the open page.
// Run from web/: node --test tests/resume.test.js
// No wallet or browser is needed: the resume logic runs against
// the real mainnet court and escrow substates saved in
// tests/fixtures/, with stubbed indexer functions, and the app
// wiring is checked statically in src/app.js.

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  RESUME_TX_NOTE,
  isEscrowAddress,
  isTxHash,
  classifyResumeInput,
  escrowFunding,
  checkEscrowLive,
  resolveTxHash,
  resolveResumeInput,
  flowFromResume,
} from "../src/resume.js";
import { decodePaymentEscrowState, decodeCourtState } from "../src/state.js";
import { decodeExecutionResult } from "../src/live-client.js";
import {
  COURT_COMPONENT,
  PAYMENT_ESCROW_TEMPLATE,
  MILESTONE_ESCROW_TEMPLATE,
} from "../src/live.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const APP_JS = readFileSync(join(ROOT, "src", "app.js"), "utf8");

// The real Dispute 0 payment escrow: funded 500,000 of 500,000,
// arbitrator is the court, dispute 0 is open on it.
const ESCROW_ADDRESS =
  "component_f691739dd1aeeece373c8a8b8a91bd22ba2a4f11e47d31a48709e6e091d0ec4d";
const TXID = "ea77bf72e1f7d2146b99746c7e5614d89c1a07943f17666c4876d34f645bd1b9";

const escrowFixture = JSON.parse(
  readFileSync(join(ROOT, "tests", "fixtures", "payment-escrow-substate.json"), "utf8"),
);
const escrowState = decodePaymentEscrowState(escrowFixture.state.up.substate);
const courtFixture = JSON.parse(
  readFileSync(join(ROOT, "tests", "fixtures", "court-substate.json"), "utf8"),
);
const courtState = decodeCourtState(courtFixture.state.up.substate);

// Base64 CBOR of tag 128 over the Dispute 0 escrow bytes: the
// execution result of a create-escrow call that created it.
const escrowExecutionResult = Buffer.concat([
  Buffer.from([0xd8, 0x80, 0x58, 0x20]),
  Buffer.from(ESCROW_ADDRESS.slice("component_".length), "hex"),
]).toString("base64");

function deps(overrides = {}) {
  return {
    fetchEscrowState: async () => escrowState,
    fetchCourtState: async () => courtState,
    fetchTxResult: async () => null,
    decodeExecutionResult,
    disputes: courtState.disputes,
    ...overrides,
  };
}

describe("classifyResumeInput", () => {
  test("an escrow address classifies as escrow, case and whitespace tolerant", () => {
    assert.deepEqual(classifyResumeInput(ESCROW_ADDRESS), { kind: "escrow", value: ESCROW_ADDRESS });
    assert.deepEqual(classifyResumeInput(`  ${ESCROW_ADDRESS.toUpperCase()}  `), {
      kind: "escrow",
      value: ESCROW_ADDRESS,
    });
  });

  test("a 64-hex transaction hash classifies as tx", () => {
    assert.deepEqual(classifyResumeInput(TXID), { kind: "tx", value: TXID });
    assert.deepEqual(classifyResumeInput(TXID.toUpperCase()), { kind: "tx", value: TXID });
  });

  test("anything else is invalid", () => {
    for (const bad of ["", "hello", "otl_1abc", "component_1234", "zz".repeat(32), "component_" + "zz".repeat(32)]) {
      assert.equal(classifyResumeInput(bad).kind, "invalid", bad);
    }
  });

  test("isEscrowAddress and isTxHash agree with the classifier", () => {
    assert.equal(isEscrowAddress(ESCROW_ADDRESS), true);
    assert.equal(isEscrowAddress(TXID), false);
    assert.equal(isTxHash(TXID), true);
    assert.equal(isTxHash(ESCROW_ADDRESS), false);
  });
});

describe("escrowFunding", () => {
  test("a fully funded payment escrow has nothing left to fund", () => {
    assert.deepEqual(escrowFunding(escrowState), {
      total: 500000,
      funded: 500000,
      remaining: 0,
      isFunded: true,
    });
  });

  test("a partially funded payment escrow leaves the remainder", () => {
    assert.deepEqual(escrowFunding({ ...escrowState, funded: 200000 }), {
      total: 500000,
      funded: 200000,
      remaining: 300000,
      isFunded: false,
    });
  });

  test("a milestone escrow funds against its total", () => {
    const milestone = {
      ...escrowState,
      kind: "milestone",
      template: MILESTONE_ESCROW_TEMPLATE,
      total: 800000,
      funded: 300000,
    };
    delete milestone.amount;
    assert.deepEqual(escrowFunding(milestone), {
      total: 800000,
      funded: 300000,
      remaining: 500000,
      isFunded: false,
    });
  });
});

describe("checkEscrowLive", () => {
  test("the real funded escrow resolves at Step 3 with its dispute", async () => {
    const record = await checkEscrowLive(ESCROW_ADDRESS, deps());
    assert.equal(record.escrow, ESCROW_ADDRESS);
    assert.equal(record.kind, "payment");
    assert.equal(record.isFunded, true);
    assert.equal(record.remaining, 0);
    assert.equal(record.deadline, 39600);
    assert.equal(record.disputeId, 0);
  });

  test("an unfunded escrow resolves at Step 2 with the full amount to go", async () => {
    const record = await checkEscrowLive(
      ESCROW_ADDRESS,
      deps({ fetchEscrowState: async () => ({ ...escrowState, funded: 0 }) }),
    );
    assert.equal(record.isFunded, false);
    assert.equal(record.remaining, 500000);
    assert.equal(record.disputeId, 0);
  });

  test("an escrow with no dispute yet has a null dispute id", async () => {
    const record = await checkEscrowLive(ESCROW_ADDRESS, deps({ disputes: [] }));
    assert.equal(record.disputeId, null);
  });

  test("an address with no substate is a plain error, not a crash", async () => {
    await assert.rejects(
      checkEscrowLive(
        ESCROW_ADDRESS,
        deps({
          fetchEscrowState: async () => {
            throw new Error(`indexer 404 on https://indexer-a.ootle.tari.com/substates/${ESCROW_ADDRESS}: `);
          },
        }),
      ),
      /No escrow exists at that address on mainnet/,
    );
  });

  test("a component that is not a Verdict escrow is a plain error", async () => {
    await assert.rejects(
      checkEscrowLive(
        ESCROW_ADDRESS,
        deps({
          fetchEscrowState: async () => {
            throw new Error("unknown escrow template ab12");
          },
        }),
      ),
      /That component is not a Verdict escrow/,
    );
  });

  test("an escrow arbitrated by another court is a plain error", async () => {
    await assert.rejects(
      checkEscrowLive(
        ESCROW_ADDRESS,
        deps({
          fetchEscrowState: async () => ({
            ...escrowState,
            arbitrator: `component_${"22".repeat(32)}`,
          }),
        }),
      ),
      /does not use the Verdict court as arbitrator/,
    );
  });
});

describe("resolveTxHash", () => {
  test("a pruned transaction says so plainly and points at the escrow address", async () => {
    await assert.rejects(resolveTxHash(TXID, deps()), /indexer no longer holds that transaction/);
    await assert.rejects(resolveTxHash(TXID, deps()), /Paste the escrow address instead/);
  });

  test("a pending transaction says to wait", async () => {
    await assert.rejects(
      resolveTxHash(TXID, deps({ fetchTxResult: async () => "Pending" })),
      /still pending on the indexer/,
    );
  });

  test("a rejected transaction says it created no escrow", async () => {
    await assert.rejects(
      resolveTxHash(
        TXID,
        deps({ fetchTxResult: async () => ({ Rejected: { details: "fee too low" } }) }),
      ),
      /was rejected on chain/,
    );
  });

  test("a finalized creation resolves to the escrow and keeps the hash", async () => {
    const record = await resolveTxHash(
      TXID,
      deps({
        fetchTxResult: async () => ({
          Finalized: { final_decision: "Commit", execution_result: escrowExecutionResult },
        }),
      }),
    );
    assert.equal(record.escrow, ESCROW_ADDRESS);
    assert.equal(record.createTx, TXID);
    assert.equal(record.isFunded, true);
    assert.equal(record.disputeId, 0);
  });

  test("a finalized transaction that created no component is a plain error", async () => {
    const numberResult = Buffer.from([0x1a, 0x00, 0x07, 0xa1, 0x20]).toString("base64");
    await assert.rejects(
      resolveTxHash(
        TXID,
        deps({
          fetchTxResult: async () => ({
            Finalized: { final_decision: "Commit", execution_result: numberResult },
          }),
        }),
      ),
      /did not create an escrow component/,
    );
  });
});

describe("resolveResumeInput", () => {
  test("an escrow address resolves directly", async () => {
    const record = await resolveResumeInput(ESCROW_ADDRESS, deps());
    assert.equal(record.escrow, ESCROW_ADDRESS);
    assert.equal(record.createTx, undefined);
  });

  test("a transaction hash resolves through the indexer result", async () => {
    const record = await resolveResumeInput(
      TXID,
      deps({
        fetchTxResult: async () => ({
          Finalized: { final_decision: "Commit", execution_result: escrowExecutionResult },
        }),
      }),
    );
    assert.equal(record.escrow, ESCROW_ADDRESS);
  });

  test("free text is a plain error telling the user what to paste", async () => {
    await assert.rejects(resolveResumeInput("hello", deps()), /Paste an escrow address/);
  });
});

describe("flowFromResume", () => {
  const funded = {
    escrow: ESCROW_ADDRESS,
    kind: "payment",
    total: 500000,
    funded: 500000,
    remaining: 0,
    isFunded: true,
    deadline: 39600,
    disputeId: 0,
  };

  test("a funded escrow with a dispute keeps the dispute and records no funding hash", () => {
    assert.deepEqual(flowFromResume(funded, {}), {
      escrow: ESCROW_ADDRESS,
      amount: 0,
      type: "payment",
      deadline: 39600,
      fundedLive: true,
      disputeId: 0,
    });
  });

  test("a partially funded escrow keeps only the remainder to fund", () => {
    const flow = flowFromResume({ ...funded, funded: 200000, remaining: 300000, isFunded: false, disputeId: null }, {});
    assert.equal(flow.amount, 300000);
    assert.equal(flow.fundedLive, undefined);
    assert.equal(flow.disputeId, undefined);
  });

  test("a transaction-hash resume keeps the hash as the creation transaction", () => {
    const flow = flowFromResume({ ...funded, createTx: TXID }, {});
    assert.equal(flow.createTx, TXID);
  });

  test("resuming a different escrow drops the old flow's funding and dispute flags", () => {
    const previous = {
      escrow: `component_${"33".repeat(32)}`,
      createTx: "ab".repeat(32),
      fundTx: "cd".repeat(32),
      disputeId: 4,
      amount: 100,
      type: "milestone",
      deadline: 1,
    };
    const flow = flowFromResume(funded, previous);
    assert.equal(flow.escrow, ESCROW_ADDRESS);
    assert.equal(flow.createTx, undefined);
    assert.equal(flow.fundTx, undefined);
    assert.equal(flow.disputeId, 0);
  });
});

describe("the resume note is honest about the hash window", () => {
  test("it says a hash only works while recent and an address always works", () => {
    assert.match(RESUME_TX_NOTE, /only works while it is recent/);
    assert.match(RESUME_TX_NOTE, /An escrow address always works/);
  });
});

describe("app wiring (static)", () => {
  test("the open page has the resume field and the honest note", () => {
    assert.match(APP_JS, /id="resumeInput"/);
    assert.match(APP_JS, /id="resumeBtn"/);
    assert.match(APP_JS, /RESUME_TX_NOTE/);
    assert.match(APP_JS, /resolveResumeInput\(value/);
  });

  test("the open page has the recovery card for a submitted creation", () => {
    assert.match(APP_JS, /id="checkPendingTxBtn"/);
    assert.match(APP_JS, /Escrow creation was submitted/);
    assert.match(APP_JS, /resolveTxHash\(txId/);
  });

  test("a saved flow is checked live before the steps render", () => {
    assert.match(APP_JS, /loadOpenLive\(flow\)/);
    assert.match(APP_JS, /checkEscrowLive\(flow\.escrow/);
    assert.match(APP_JS, /Checking the live state of your escrow/);
    assert.match(APP_JS, /read live from the chain/);
  });

  test("an interrupted create keeps the transaction hash for recovery", () => {
    const saves = APP_JS.match(/saveOpenFlow\(\{ \.\.\.loadOpenFlow\(\), createTx: transactionId \}\);/g) || [];
    assert.equal(saves.length, 2, "interrupted create and unreadable-result create both save the hash");
  });

  test("an interrupted fund is not recorded as funded", () => {
    const fundBlock = APP_JS.slice(APP_JS.indexOf('"Fund escrow"'), APP_JS.indexOf('"Fund escrow"') + 1400);
    assert.match(fundBlock, /if \(trackingInterrupted\) return;\s+saveOpenFlow\(\{ \.\.\.loadOpenFlow\(\), fundTx: transactionId \}\);/);
  });

  test("the deadline wording stays: latest-by, not a wait", () => {
    assert.match(APP_JS, /DEADLINE_HINT/);
  });

  test("the wallet persistence, disconnect, modals, and timing defaults are untouched", () => {
    assert.match(APP_JS, /verdict:wallet-connected/);
    assert.match(APP_JS, /disconnectBtn/);
    assert.match(APP_JS, /openTxProgress\(document/);
    assert.match(APP_JS, /DEFAULT_DRAW_DELAY/);
  });
});
