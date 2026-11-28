// Tests for the live path: instruction encoding, CBOR vectors, the
// vote commitment vector, timing windows, and indexer response
// decoding. Run from web/: node --test tests/live.test.js
// No wallet is needed: these run against the real mainnet court and
// escrow substates saved in tests/fixtures/, and against the proven
// mainnet instruction shapes. There is no simulation here.

import { describe, test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  cborU64,
  cborBytes32,
  cborComponentAddress,
  cborResourceAddress,
  literal,
  workspace,
  litU64,
  litBytes32,
  litComponent,
  litResource,
  litText,
} from "../src/cbor.js";
import {
  TARI_RESOURCE,
  COURT_COMPONENT,
  PAYMENT_ESCROW_TEMPLATE,
  PAYMENT_ESCROW_COMPONENT,
  MAX_FEE,
  registerJurorInstructions,
  fundEscrowInstructions,
  openAppealInstructions,
  openDisputeInstructions,
  drawJuryInstructions,
  commitVoteInstructions,
  revealVoteInstructions,
  settleInstructions,
  claimFeeInstructions,
  submitEvidenceInstructions,
  createPaymentEscrowInstructions,
  createMilestoneEscrowInstructions,
  defaultDeadlineEpoch,
  DEADLINE_HINT,
  OPEN_DEADLINE_SLACK_EPOCHS,
  DEFAULT_DRAW_DELAY,
  stealthRegisterJurorFollowUps,
  stealthFundFollowUps,
  stealthOpenAppealFollowUps,
  instructionsOp,
  withdrawStealthOp,
  voteCommitment,
  randomSaltHex,
  firstRoundWindows,
  appealWindows,
  disputeStatus,
} from "../src/live.js";
import { decodeCourtState, decodePaymentEscrowState } from "../src/state.js";
import { decodeExecutionResult, chooseFundingPath, fetchTxResult, waitFinalized, submitAndFinalize, restoreWallet, FINALIZE_POLL_DELAY_MS, FINALIZE_POLL_TRIES, APPROVAL_POLL_DELAY_MS, FETCH_RETRY_DELAY_MS } from "../src/live-client.js";
import { ownerKeyOf } from "../src/address.js";
import { VOTE_REFUND, VOTE_PAY, MIN_DRAW_DELAY } from "../src/verdict.js";

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "fixtures");
const readFixture = (name) =>
  JSON.parse(readFileSync(join(FIXTURES, name), "utf8"));
const COURT = decodeCourtState(readFixture("court-substate.json").state.up.substate);
const ESCROW = decodePaymentEscrowState(
  readFixture("payment-escrow-substate.json").state.up.substate,
);
const NETWORK = readFixture("network.json");
const D0 = COURT.disputes[0];

const ACCOUNT = "component_1261c977ebbe24ab7dd4eacfbd6c5a409340837fd09af9bef303f599412e8459";
const JUROR1 = "a4bf8db3c19c514d152a7f6d44a0a0a0249b38569d53502edb0aee9e74384b5b";
const PAYER_KEY = "50219c1fcc63ad6fd00f30f27d6e3f58c32bb66583fdb54c8c1db6794ca7445a";
const PAYEE_KEY = "cee42687f686ceaa8e6381c54f3ac21fd2f3cf418502dddccdd746d09f224743";

describe("CBOR vectors", () => {
  test("u64 amounts encode as plain CBOR uints", () => {
    assert.equal(cborU64(500000), "1a0007a120");
    assert.equal(cborU64(30000), "197530");
    assert.equal(cborU64(5000), "191388");
    assert.equal(cborU64(35000), "1988b8");
    assert.equal(cborU64(0), "00");
  });

  test("a raw 32-byte value encodes as a byte string", () => {
    assert.equal(cborBytes32("51".repeat(32)), "5820" + "51".repeat(32));
    assert.equal(
      cborBytes32("e66d029610bc3ee446163f6a6dd6caf97cf82e7e7cdb0d0ef47808a1c021629d"),
      "5820e66d029610bc3ee446163f6a6dd6caf97cf82e7e7cdb0d0ef47808a1c021629d",
    );
  });

  test("a component address encodes as tag 128 over 32 bytes", () => {
    const hex = COURT_COMPONENT.slice("component_".length);
    assert.equal(cborComponentAddress(COURT_COMPONENT), "d8805820" + hex);
  });

  test("the TARI resource encodes as tag 131 over 32 bytes of 0x01", () => {
    assert.equal(cborResourceAddress(TARI_RESOURCE), "d8835820" + "01".repeat(32));
    assert.equal(
      TARI_RESOURCE,
      "resource_0101010101010101010101010101010101010101010101010101010101010101",
    );
  });

  test("literal and workspace args wrap the CBOR hex", () => {
    assert.deepEqual(literal("1a0007a120"), { Literal: "1a0007a120" });
    assert.deepEqual(workspace(0), { Workspace: { id: 0, offset: null } });
    assert.deepEqual(workspace(1), { Workspace: { id: 1, offset: null } });
    assert.deepEqual(litU64(500000), { Literal: "1a0007a120" });
    assert.deepEqual(litBytes32("51".repeat(32)), { Literal: "5820" + "51".repeat(32) });
    assert.deepEqual(litComponent(COURT_COMPONENT), {
      Literal: "d8805820" + COURT_COMPONENT.slice("component_".length),
    });
    assert.deepEqual(litResource(TARI_RESOURCE), { Literal: "d8835820" + "01".repeat(32) });
  });
});

describe("instruction encoding", () => {
  test("register_juror is withdraw, workspace 0, register_juror, the proven mainnet shape", () => {
    const instructions = registerJurorInstructions(ACCOUNT, 30000);
    assert.equal(instructions.length, 3);
    assert.deepEqual(instructions[0], {
      CallMethod: {
        call: { Address: ACCOUNT },
        method: "withdraw",
        args: [litResource(TARI_RESOURCE), litU64(30000)],
      },
    });
    assert.deepEqual(instructions[1], { PutLastInstructionOutputOnWorkspace: { key: 0 } });
    assert.deepEqual(instructions[2], {
      CallMethod: {
        call: { Address: COURT_COMPONENT },
        method: "register_juror",
        args: [workspace(0)],
      },
    });
  });

  test("fund is withdraw, workspace 0, fund on the escrow", () => {
    const instructions = fundEscrowInstructions(ACCOUNT, PAYMENT_ESCROW_COMPONENT, 500000);
    assert.equal(instructions.length, 3);
    assert.deepEqual(instructions[0].CallMethod.method, "withdraw");
    assert.deepEqual(instructions[0].CallMethod.args, [
      litResource(TARI_RESOURCE),
      litU64(500000),
    ]);
    assert.deepEqual(instructions[1], { PutLastInstructionOutputOnWorkspace: { key: 0 } });
    assert.deepEqual(instructions[2], {
      CallMethod: {
        call: { Address: PAYMENT_ESCROW_COMPONENT },
        method: "fund",
        args: [workspace(0)],
      },
    });
  });

  test("open_appeal passes the fee bucket on workspace 0 after the dispute id and draw delay", () => {
    const instructions = openAppealInstructions(ACCOUNT, 0, 2, 35000);
    assert.deepEqual(instructions[2], {
      CallMethod: {
        call: { Address: COURT_COMPONENT },
        method: "open_appeal",
        args: [litU64(0), litU64(2), workspace(0)],
      },
    });
  });

  test("the stealth follow-ups take the bucket on workspace id 1, not 0", () => {
    assert.deepEqual(stealthRegisterJurorFollowUps(), [
      {
        CallMethod: {
          call: { Address: COURT_COMPONENT },
          method: "register_juror",
          args: [workspace(1)],
        },
      },
    ]);
    assert.deepEqual(stealthFundFollowUps(PAYMENT_ESCROW_COMPONENT), [
      {
        CallMethod: {
          call: { Address: PAYMENT_ESCROW_COMPONENT },
          method: "fund",
          args: [workspace(1)],
        },
      },
    ]);
    assert.deepEqual(stealthOpenAppealFollowUps(0, 2)[0].CallMethod.args[2], workspace(1));
  });

  test("the stealth operation carries the resource, the amount as a string, and the variable name", () => {
    const op = withdrawStealthOp(
      TARI_RESOURCE,
      30000,
      "bond",
      stealthRegisterJurorFollowUps(),
      [COURT_COMPONENT],
    );
    assert.equal(op.kind, "withdrawStealthAndExecute");
    assert.equal(op.resourceAddress, TARI_RESOURCE);
    assert.equal(op.amount, "30000");
    assert.equal(op.workspaceVarName, "bond");
    assert.deepEqual(op.relatedComponents, [COURT_COMPONENT]);
    assert.equal(op.maxFee, String(MAX_FEE));
    assert.deepEqual(op.followUpInstructions, stealthRegisterJurorFollowUps());
  });

  test("the instructions operation carries the kind and the max fee as a string", () => {
    const op = instructionsOp(drawJuryInstructions(0));
    assert.equal(op.kind, "instructions");
    assert.equal(op.maxFee, String(MAX_FEE));
    assert.equal(op.instructions.length, 1);
    assert.equal(op.instructions[0].CallMethod.method, "draw_jury");
  });

  test("create payment escrow calls new on the payment escrow template", () => {
    const instructions = createPaymentEscrowInstructions(
      COURT_COMPONENT,
      PAYEE_KEY,
      500000,
      39700,
    );
    assert.equal(instructions.length, 1);
    const call = instructions[0].CallFunction;
    assert.equal(call.address, PAYMENT_ESCROW_TEMPLATE.slice("template_".length));
    assert.equal(call.function, "new");
    assert.deepEqual(call.args, [
      litComponent(COURT_COMPONENT),
      litBytes32(PAYEE_KEY),
      litU64(500000),
      litU64(39700),
    ]);
  });

  test("create milestone escrow passes the milestone amounts as a tuple", () => {
    const instructions = createMilestoneEscrowInstructions(
      COURT_COMPONENT,
      PAYEE_KEY,
      [200000, 300000],
      39700,
    );
    const args = instructions[0].CallFunction.args;
    assert.equal(args.length, 4);
    assert.deepEqual(args[2], {
      Literal: "82" + cborU64(200000) + cborU64(300000),
    });
  });

  test("commit, reveal, settle, claim, and evidence take the proven argument order", () => {
    const commitment = "e66d029610bc3ee446163f6a6dd6caf97cf82e7e7cdb0d0ef47808a1c021629d";
    assert.deepEqual(commitVoteInstructions(0, commitment)[0].CallMethod.args, [
      litU64(0),
      litBytes32(commitment),
    ]);
    assert.deepEqual(revealVoteInstructions(0, VOTE_REFUND, "51".repeat(32))[0].CallMethod.args, [
      litU64(0),
      litU64(VOTE_REFUND),
      litBytes32("51".repeat(32)),
    ]);
    assert.deepEqual(settleInstructions(0)[0].CallMethod.args, [litU64(0)]);
    assert.deepEqual(claimFeeInstructions(0, ACCOUNT)[0].CallMethod.args, [
      litU64(0),
      litComponent(ACCOUNT),
    ]);
    const uri = "data:text/plain;base64,aGVsbG8=";
    assert.deepEqual(
      submitEvidenceInstructions(0, 0, "ab".repeat(32), uri, 5)[0].CallMethod.args,
      [litU64(0), litU64(0), litBytes32("ab".repeat(32)), litText(uri), litU64(5)],
    );
  });

  test("open_dispute passes the escrow component and the draw delay", () => {
    assert.deepEqual(openDisputeInstructions(PAYMENT_ESCROW_COMPONENT, 2)[0].CallMethod.args, [
      litComponent(PAYMENT_ESCROW_COMPONENT),
      litU64(2),
    ]);
  });
});

describe("vote commitment vector", () => {
  test("juror 1, vote refund, salt 0x51, dispute 0 matches the commitment on chain", () => {
    assert.equal(
      voteCommitment(VOTE_REFUND, "51".repeat(32), 0, JUROR1),
      "e66d029610bc3ee446163f6a6dd6caf97cf82e7e7cdb0d0ef47808a1c021629d",
    );
    assert.equal(voteCommitment(VOTE_REFUND, "51".repeat(32), 0, JUROR1), D0.commits[0].commitment);
  });

  test("a random salt is 64 hex characters and different every time", () => {
    const a = randomSaltHex();
    const b = randomSaltHex();
    assert.match(a, /^[0-9a-f]{64}$/);
    assert.match(b, /^[0-9a-f]{64}$/);
    assert.notEqual(a, b);
  });

  test("changing the vote, the salt, the dispute, or the juror changes the commitment", () => {
    const base = voteCommitment(VOTE_REFUND, "51".repeat(32), 0, JUROR1);
    assert.notEqual(voteCommitment(VOTE_PAY, "51".repeat(32), 0, JUROR1), base);
    assert.notEqual(voteCommitment(VOTE_REFUND, "52".repeat(32), 0, JUROR1), base);
    assert.notEqual(voteCommitment(VOTE_REFUND, "51".repeat(32), 1, JUROR1), base);
    assert.notEqual(
      voteCommitment(VOTE_REFUND, "51".repeat(32), 0, D0.panel[1]),
      base,
    );
  });
});

describe("timing windows", () => {
  // The live dispute 0 epochs: open 39566, draw 39568, commit by
  // 39569, reveal 39570, settle from 39571. The fixture dispute is
  // settled, so the windows are tested on a copy with the settled
  // flag cleared, which is how an open dispute behaves.
  const openDispute = { ...D0, settled: false, closedNoRuling: false, drawn: false };

  test("draw is open only at the draw epoch", () => {
    assert.equal(firstRoundWindows({ ...openDispute, drawn: false }, 39567).canDraw, false);
    assert.equal(firstRoundWindows({ ...openDispute, drawn: false }, 39568).canDraw, true);
    assert.equal(firstRoundWindows({ ...openDispute, drawn: false }, 39569).canDraw, false);
    assert.deepEqual(firstRoundWindows({ ...openDispute, drawn: false }, 39567).nextWindow, {
      action: "draw",
      epoch: 39568,
    });
  });

  test("a missed draw can be rescheduled", () => {
    const w = firstRoundWindows({ ...openDispute, drawn: false }, 39569);
    assert.equal(w.canReschedule, true);
    assert.equal(w.canDraw, false);
  });

  test("commit is open from the draw until the commit deadline", () => {
    const drawn = { ...openDispute, drawn: true };
    assert.equal(firstRoundWindows(drawn, 39568).canCommit, true);
    assert.equal(firstRoundWindows(drawn, 39569).canCommit, true);
    assert.equal(firstRoundWindows(drawn, 39570).canCommit, false);
  });

  test("reveal is open only at the reveal epoch", () => {
    const drawn = { ...openDispute, drawn: true };
    assert.equal(firstRoundWindows(drawn, 39569).canReveal, false);
    assert.equal(firstRoundWindows(drawn, 39570).canReveal, true);
    assert.equal(firstRoundWindows(drawn, 39571).canReveal, false);
    assert.equal(firstRoundWindows(drawn, 39570).revealEpoch, 39570);
  });

  test("settle, replace, and close open only after the reveal deadline", () => {
    const drawn = { ...openDispute, drawn: true };
    assert.equal(firstRoundWindows(drawn, 39570).canSettle, false);
    assert.equal(firstRoundWindows(drawn, 39571).canSettle, true);
    assert.equal(firstRoundWindows(drawn, 39571).canReplace, true);
    assert.equal(firstRoundWindows(drawn, 39571).canClose, true);
    // The settle epoch is the first epoch after the reveal epoch.
    assert.equal(firstRoundWindows(drawn, 39571).revealEpoch + 1, 39571);
    assert.equal(firstRoundWindows(drawn, 39571).revealEpoch, D0.revealDeadline);
  });

  test("a settled dispute has no open window", () => {
    const w = firstRoundWindows(D0, 39578);
    assert.equal(w.canDraw, false);
    assert.equal(w.canCommit, false);
    assert.equal(w.canReveal, false);
    assert.equal(w.canSettle, false);
    assert.equal(w.canReplace, false);
    assert.equal(w.canReschedule, false);
    assert.equal(w.canClose, false);
    assert.equal(w.nextWindow, null);
    assert.equal(disputeStatus(D0), "settled");
  });

  test("the appeal windows follow the same shape on the appeal epochs", () => {
    const appealed = {
      ...D0,
      settled: false,
      closedNoRuling: false,
      appealed: true,
      appealDrawEpoch: 39580,
      appealCommitDeadline: 39581,
      appealRevealDeadline: 39582,
      appealDrawn: false,
      appealReplacementUsed: false,
      appealReschedules: 0,
    };
    assert.equal(appealWindows(appealed, 39579).canDraw, false);
    assert.equal(appealWindows(appealed, 39580).canDraw, true);
    const drawn = { ...appealed, appealDrawn: true };
    assert.equal(appealWindows(drawn, 39581).canCommit, true);
    assert.equal(appealWindows(drawn, 39582).canReveal, true);
    assert.equal(appealWindows(drawn, 39583).canSettle, true);
    assert.equal(appealWindows({ ...D0, appealed: false }, 39580), null);
  });
});

describe("indexer response decoding", () => {
  test("the network fixture is mainnet with a real epoch", () => {
    assert.equal(NETWORK.network, "mainnet");
    assert.equal(typeof NETWORK.epoch, "number");
    assert.ok(NETWORK.epoch >= 39578);
  });

  test("the court fixture decodes to the live Dispute 0", () => {
    assert.equal(COURT.disputes.length, 1);
    // Johnson registered as the 4th juror on 2026-11-27; the fixture
    // is the live court substate fetched after that registration.
    assert.equal(COURT.jurors.length, 4);
    assert.equal(COURT.jurors[3].bond, 30000);
    assert.equal(D0.settled, true);
    assert.equal(D0.outcome, VOTE_REFUND);
    assert.equal(D0.payerAmount, 485000);
    assert.equal(D0.payeeAmount, 0);
    assert.equal(D0.feesPaid, 15000);
    assert.equal(D0.openEpoch, 39566);
    assert.equal(D0.drawEpoch, 39568);
    assert.equal(D0.commitDeadline, 39569);
    assert.equal(D0.revealDeadline, 39570);
    assert.equal(D0.panel.length, 3);
    assert.equal(D0.commits.length, 3);
    assert.equal(D0.reveals.length, 3);
    assert.ok(D0.reveals.every((r) => r.vote === VOTE_REFUND));
    assert.ok(D0.claims.every((c) => c.claimed && c.amount === 5000));
    assert.equal(D0.escrow, PAYMENT_ESCROW_COMPONENT);
  });

  test("the payment escrow fixture decodes to the live escrow", () => {
    assert.equal(ESCROW.kind, "payment");
    assert.equal(ESCROW.amount, 500000);
    assert.equal(ESCROW.funded, 500000);
    assert.equal(ESCROW.ruledAmount, 500000);
    assert.equal(ESCROW.rulingExecuted, true);
    assert.equal(ESCROW.deadline, 39600);
    assert.equal(ESCROW.payer, PAYER_KEY);
    assert.equal(ESCROW.payee, PAYEE_KEY);
    // The escrow was frozen for dispute 0 while it ran, and unfroze
    // when the ruling executed; frozenDisputeId still records it.
    assert.equal(ESCROW.frozen, false);
    assert.equal(ESCROW.frozenDisputeId, 0);
  });

  test("an execution result decodes a new component address and a dispute id", () => {
    const componentHex = "d8805820" + "ab".repeat(32);
    const componentB64 = Buffer.from(componentHex, "hex").toString("base64");
    assert.equal(decodeExecutionResult(componentB64), "component_" + "ab".repeat(32));
    const idB64 = Buffer.from(cborU64(0), "hex").toString("base64");
    assert.equal(decodeExecutionResult(idB64), 0);
    const amountB64 = Buffer.from(cborU64(500000), "hex").toString("base64");
    assert.equal(decodeExecutionResult(amountB64), 500000);
    assert.equal(decodeExecutionResult(null), null);
    assert.equal(decodeExecutionResult(""), null);
  });
});

describe("address decoding", () => {
  test("the payer and payee addresses decode to their owner keys", () => {
    assert.equal(
      ownerKeyOf(
        "otl_12qsec87vvwkkl5q0xre86m3ltrpjhdn9s07m2nyvrkm8jn98g3dpst45zj5ulzf0t36mzdy868lc7j5qemqfpqh294eszcpazavsknqmzx5ns",
      ),
      PAYER_KEY,
    );
    assert.equal(
      ownerKeyOf(
        "otl_1emjzdplksm824rnrs8z57wkzrlf08n6ps5pdmhxd6ardp8ezgapjqpdd7neyptrdxy5zmlx3jqx4rgufrzeranzynrhs25lk5dxfy6ql6c60k",
      ),
      PAYEE_KEY,
    );
  });
});

describe("funding path choice", () => {
  test("the private balance is used when it covers the amount", () => {
    const balance = {
      resourceAddress: TARI_RESOURCE,
      amount: "1000",
      confidentialAmount: "40000",
    };
    assert.equal(chooseFundingPath(balance, 30000), "stealth");
    assert.equal(chooseFundingPath(balance, 40000), "stealth");
  });

  test("the public balance is used when only it covers the amount", () => {
    const balance = {
      resourceAddress: TARI_RESOURCE,
      amount: "40000",
      confidentialAmount: "1000",
    };
    assert.equal(chooseFundingPath(balance, 30000), "revealed");
  });

  test("neither balance covering the amount returns null", () => {
    const balance = {
      resourceAddress: TARI_RESOURCE,
      amount: "1000",
      confidentialAmount: "1000",
    };
    assert.equal(chooseFundingPath(balance, 30000), null);
    assert.equal(chooseFundingPath(null, 30000), null);
  });
});

describe("resilient finalization tracking", () => {
  // The bug Johnson hit on 2026-11-27: his juror registration landed
  // on chain, but the page reported "signal is aborted without reason"
  // because the indexer fetch aborted after 20 seconds during
  // finalization polling, and the abort was reported as a failure.
  // A slow indexer read is not a failure, and a tracking
  // interruption after submission is never reported as failed.
  const TX = "ab".repeat(32);
  const FINALIZED = {
    Finalized: { final_decision: "Commit", execution_result: "" },
  };
  let realFetch;

  const abortError = () => {
    const error = new Error("signal is aborted without reason");
    error.name = "AbortError";
    return error;
  };
  const jsonResponse = (obj) => ({ ok: true, json: async () => obj });

  beforeEach(() => {
    realFetch = globalThis.fetch;
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  test("fetchTxResult retries an aborted read and returns the result", async () => {
    let calls = 0;
    globalThis.fetch = async () => {
      calls += 1;
      if (calls < 3) throw abortError();
      return jsonResponse(FINALIZED);
    };
    const res = await fetchTxResult(TX, "https://indexer-a.ootle.tari.com", {
      timeoutMs: 50,
      retries: 3,
      retryDelayMs: 1,
    });
    assert.deepEqual(res, FINALIZED);
    assert.equal(calls, 3);
  });

  test("fetchTxResult returns null on 404 and does not retry it", async () => {
    let calls = 0;
    globalThis.fetch = async () => {
      calls += 1;
      return { ok: false, status: 404, text: async () => "not found" };
    };
    const res = await fetchTxResult(TX, "https://indexer-a.ootle.tari.com", {
      timeoutMs: 50,
      retries: 3,
      retryDelayMs: 1,
    });
    assert.equal(res, null);
    assert.equal(calls, 1);
  });

  test("waitFinalized keeps polling through transient fetch failures", async () => {
    let calls = 0;
    const statuses = [];
    globalThis.fetch = async () => {
      calls += 1;
      if (calls === 1) throw abortError();
      if (calls === 2) return jsonResponse("Pending");
      return jsonResponse(FINALIZED);
    };
    const out = await waitFinalized(TX, {
      tries: 5,
      delayMs: 1,
      fetchTimeoutMs: 50,
      fetchRetries: 0,
      onStatus: (text) => statuses.push(text),
    });
    assert.deepEqual(out, FINALIZED.Finalized);
    assert.ok(statuses.some((s) => s.includes("indexer is slow")));
    // The slow-read status keeps the hash in view, so the user can
    // verify the transaction independently while the indexer is slow.
    assert.ok(statuses.some((s) => s.includes("indexer is slow") && s.includes(TX)));
  });

  test("waitFinalized reports a tracking interruption with the hash, never a raw abort", async () => {
    globalThis.fetch = async () => {
      throw abortError();
    };
    await assert.rejects(
      () =>
        waitFinalized(TX, {
          tries: 2,
          delayMs: 1,
          fetchTimeoutMs: 50,
          fetchRetries: 0,
        }),
      (error) => {
        assert.equal(error.code, "TRACKING_INTERRUPTED");
        assert.equal(error.transactionId, TX);
        assert.ok(error.message.includes(TX));
        assert.ok(error.message.includes("may still land"));
        assert.ok(!error.message.includes("signal is aborted"));
        assert.ok(!/failed/i.test(error.message));
        return true;
      },
    );
  });

  test("a chain abort is still a real failure, not a tracking interruption", async () => {
    globalThis.fetch = async () =>
      jsonResponse({ Finalized: { final_decision: "Abort", abort_details: { reason: "x" } } });
    await assert.rejects(
      () => waitFinalized(TX, { tries: 2, delayMs: 1, fetchTimeoutMs: 50, fetchRetries: 0 }),
      (error) => {
        assert.match(error.message, /transaction aborted on chain/);
        assert.notEqual(error.code, "TRACKING_INTERRUPTED");
        return true;
      },
    );
  });

  test("submitAndFinalize returns trackingInterrupted and shows the full hash, instead of throwing", async () => {
    const provider = {
      request: async ({ method }) => {
        if (method === "tari_createTransactionRequest") return { requestId: "r1" };
        if (method === "tari_getTransactionRequest") return { status: "approved" };
        if (method === "tari_submitTransactionRequest") return { transactionId: TX };
        throw new Error(`unexpected method ${method}`);
      },
    };
    globalThis.fetch = async () => {
      throw abortError();
    };
    const statuses = [];
    const out = await submitAndFinalize(
      provider,
      { kind: "instructions", instructions: [], maxFee: "1000" },
      {
        onStatus: (text) => statuses.push(text),
        waitTries: 2,
        waitDelayMs: 1,
        fetchTimeoutMs: 50,
        fetchRetries: 0,
      },
    );
    assert.deepEqual(out, { transactionId: TX, finalized: null, trackingInterrupted: true });
    // The full hash is shown as soon as the wallet returns it, before
    // finalization, so the user can verify independently.
    assert.ok(statuses.some((s) => s.includes(TX)));
    assert.ok(!statuses.some((s) => /failed/i.test(s)));
  });
});

describe("open a dispute: escrow deadline default", () => {
  test("the default deadline is the live epoch plus 2, not plus 200", () => {
    assert.equal(OPEN_DEADLINE_SLACK_EPOCHS, 2);
    assert.equal(defaultDeadlineEpoch(39848), 39850);
    assert.equal(defaultDeadlineEpoch(0), 2);
  });

  test("the deadline hint says it is only an expiry, not a wait", () => {
    assert.match(DEADLINE_HINT, /only the latest/);
    assert.match(DEADLINE_HINT, /happen the moment you click/);
    assert.match(DEADLINE_HINT, /nothing waits for the deadline/);
    assert.match(DEADLINE_HINT, /about 20 minutes/);
    assert.match(DEADLINE_HINT, /2 epochs gives about forty minutes/);
    assert.doesNotMatch(DEADLINE_HINT, /three days/);
    assert.doesNotMatch(DEADLINE_HINT, /200 epochs/);
    assert.doesNotMatch(DEADLINE_HINT, /hour and forty/);
  });

  test("the default draw delay is the template minimum, 1 epoch", () => {
    assert.equal(DEFAULT_DRAW_DELAY, 1);
    assert.equal(DEFAULT_DRAW_DELAY, MIN_DRAW_DELAY);
  });
});

describe("polling waits are at their minimum", () => {
  test("finalization is checked every 2 seconds, same 6 minute window as before", () => {
    assert.equal(FINALIZE_POLL_DELAY_MS, 2000);
    assert.equal(FINALIZE_POLL_TRIES, 180);
    assert.equal((FINALIZE_POLL_TRIES * FINALIZE_POLL_DELAY_MS) / 1000, 360);
  });

  test("the wallet approval check runs every second, retry backoff starts at 1 second", () => {
    assert.equal(APPROVAL_POLL_DELAY_MS, 1000);
    assert.equal(FETCH_RETRY_DELAY_MS, 1000);
  });
});

describe("wallet persistence: silent restore and Disconnect button", () => {
  const WALLET_ADDRESS =
    "otl_1emjzdplksm824rnrs8z57wkzrlf08n6ps5pdmhxd6ardp8ezgapjqpdd7neyptrdxy5zmlx3jqx4rgufrzeranzynrhs25lk5dxfy6ql6c60k";
  const PAYEE_KEY = "cee42687f686ceaa8e6381c54f3ac21fd2f3cf418502dddccdd746d09f224743";

  // A stub Sapient provider. methodsSeen records every method the
  // app calls, so the tests can prove the restore never prompts.
  function stubProvider(accounts, { throwOnGetAccounts = false } = {}) {
    const methodsSeen = [];
    const provider = {
      isAvailable: true,
      methodsSeen,
      request: async ({ method }) => {
        methodsSeen.push(method);
        if (method === "tari_getAccounts") {
          if (throwOnGetAccounts) throw new Error("method not supported");
          return accounts;
        }
        if (method === "tari_requestAccounts") return accounts;
        if (method === "tari_getNetwork") return "mainnet";
        if (method === "tari_getWalletAddress") return WALLET_ADDRESS;
        throw new Error(`unexpected method ${method}`);
      },
    };
    return provider;
  }

  // Install a stub window carrying the provider, and return a
  // function that puts the previous window back.
  function setWindow(provider) {
    const prev = globalThis.window;
    globalThis.window = {
      ...(provider ? { tari: provider } : {}),
      addEventListener: () => {},
    };
    return () => {
      if (prev === undefined) delete globalThis.window;
      else globalThis.window = prev;
    };
  }

  test("restore returns null when no wallet provider is present", async () => {
    const restore = setWindow(null);
    try {
      assert.equal(await restoreWallet({ timeoutMs: 10 }), null);
    } finally {
      restore();
    }
  });

  test("restore returns null when the wallet reports no authorized accounts", async () => {
    const provider = stubProvider([]);
    const restore = setWindow(provider);
    try {
      assert.equal(await restoreWallet({ timeoutMs: 10 }), null);
    } finally {
      restore();
    }
  });

  test("restore returns null when tari_getAccounts is not supported", async () => {
    const provider = stubProvider([ACCOUNT], { throwOnGetAccounts: true });
    const restore = setWindow(provider);
    try {
      assert.equal(await restoreWallet({ timeoutMs: 10 }), null);
    } finally {
      restore();
    }
  });

  test("restore reconnects silently with tari_getAccounts, never the picker path", async () => {
    const provider = stubProvider([ACCOUNT]);
    const restore = setWindow(provider);
    try {
      const wallet = await restoreWallet({ timeoutMs: 10 });
      assert.ok(wallet);
      assert.equal(wallet.account, ACCOUNT);
      assert.equal(wallet.network, "mainnet");
      assert.equal(wallet.walletAddress, WALLET_ADDRESS);
      assert.equal(wallet.ownerKey, PAYEE_KEY);
      // The silent read, not the prompting request: the restore
      // must never call tari_requestAccounts, which would pop the
      // wallet approval on every page load.
      assert.ok(provider.methodsSeen.includes("tari_getAccounts"));
      assert.ok(!provider.methodsSeen.includes("tari_requestAccounts"));
    } finally {
      restore();
    }
  });

  test("the header has a visible Disconnect button, hidden until a wallet connects", () => {
    const html = readFileSync(join(FIXTURES, "..", "..", "index.html"), "utf8");
    assert.match(html, /<button id="disconnectBtn"[^>]*>Disconnect<\/button>/);
    assert.match(html, /id="disconnectBtn" class="btn btn-outline btn-sm hidden"/);
  });

  test("the secondary call-to-action buttons have readable text on the dark cards", () => {
    const html = readFileSync(join(FIXTURES, "..", "..", "index.html"), "utf8");
    // "See dispute #0" sits on a black card: solid white background with
    // black text, so the label is readable whatever daisyUI's .btn does.
    const dispute0 = html.match(/<a class="([^"]*)" href="#\/" data-home-section="ruling">See dispute #0<\/a>/);
    assert.ok(dispute0, "See dispute #0 button exists");
    assert.match(dispute0[1], /\bbg-white\b/);
    assert.match(dispute0[1], /\btext-black\b/);
    assert.doesNotMatch(dispute0[1], /\btext-white\b/);
    // "Read the first ruling" is the ghost button on the dark hero: its
    // background is transparent and its text is white, which the live
    // browser check confirms renders readable. It must never carry the
    // bare text-white-with-no-background pattern that made "See dispute #0"
    // invisible (white text on daisyUI's near-white .btn background).
    const ruling = html.match(/<a class="([^"]*)" href="#\/" data-home-section="ruling">Read the first ruling<\/a>/);
    assert.ok(ruling, "Read the first ruling button exists");
    assert.match(ruling[1], /\bbg-transparent\b/);
  });
});
