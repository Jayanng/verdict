// Verdict live layer: instruction builders, timing windows, and vote
// salts. Everything here is pure logic with no DOM and no network, so
// the Node test suite imports it directly. The browser-only parts
// (the indexer client and the Sapient wallet calls) live in
// src/live-client.js and call these builders.
//
// Instruction shapes are the ground truth from the proven mainnet run
// through walletd: CallFunction takes the template address as bare hex
// (no "template_" prefix), CallMethod takes the component address,
// args are {"Literal": "<CBOR hex>"} or {"Workspace": {"id": n}}, and
// a bucket is passed by withdrawing from the signer's account, putting
// the output on workspace key 0, then calling the target with the
// workspace bucket. Account withdraw takes (resource, amount), in that
// order.

import {
  litU64,
  litBytes32,
  litComponent,
  litResource,
  litText,
  litTuple,
  cborU64,
  workspace,
} from "./cbor.js";
import {
  PANEL_SIZE,
  APPEAL_PANEL_SIZE,
  JUROR_FEE,
  BOND_FLOOR,
  APPEAL_FEE,
  REVEAL_WINDOW,
  MIN_DRAW_DELAY,
  VOTE_PAY,
  VOTE_REFUND,
  VOTE_SPLIT,
  VOTE_REFUSE,
  sha256Hex,
  voteCommitmentBytes,
  bytesToHex,
} from "./verdict.js";

export const TARI_RESOURCE =
  "resource_0101010101010101010101010101010101010101010101010101010101010101";
export const COURT_TEMPLATE =
  "template_8e6ffa95e2139aecd38f1ecfc6e2040b3f087f8ddda33fbbcc4d7ca7ef5e5515";
export const COURT_COMPONENT =
  "component_c10f3cdd3dca1a72aa193541085ddf0371ba9714911b69787c05d8c55964eeb8";
export const MILESTONE_ESCROW_TEMPLATE =
  "template_7f4f64ae9fd2e0f3b1062071fe6c169feb84c671c2b0cafda882ba82b1f07262";
export const PAYMENT_ESCROW_TEMPLATE =
  "template_8cdf3c6c92f4c5454b9866a5b77621227153d76df9169b43030cad052cf32f0a";
export const PAYMENT_ESCROW_COMPONENT =
  "component_f691739dd1aeeece373c8a8b8a91bd22ba2a4f11e47d31a48709e6e091d0ec4d";
export const INDEXER_URL = "https://indexer-a.ootle.tari.com";
// A fee cap above every court or escrow method call in the proven
// mainnet run, where the largest fee paid was 8,021 micro-Tari.
export const MAX_FEE = 50000;

// ----- instruction shapes -----

export function callFunction(templateAddress, fn, args) {
  const hex = templateAddress.startsWith("template_")
    ? templateAddress.slice("template_".length)
    : templateAddress;
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) {
    throw new Error("template address must be template_<64 hex> or a bare 64-hex string");
  }
  return { CallFunction: { address: hex.toLowerCase(), function: fn, args } };
}

export function callMethod(componentAddress, method, args) {
  if (typeof componentAddress !== "string" || !componentAddress.startsWith("component_")) {
    throw new Error("component address must start with component_");
  }
  return { CallMethod: { call: { Address: componentAddress }, method, args } };
}

export function putOnWorkspace(key = 0) {
  return { PutLastInstructionOutputOnWorkspace: { key } };
}

// Withdraw a bucket of TARI from the signer's account. The account
// withdraw takes (resource, amount), in that order.
export function withdrawFromAccount(accountComponent, amount) {
  return callMethod(accountComponent, "withdraw", [
    litResource(TARI_RESOURCE),
    litU64(amount),
  ]);
}

// ----- bucket-taking calls (revealed path) -----

export function registerJurorInstructions(accountComponent, bond = BOND_FLOOR) {
  return [
    withdrawFromAccount(accountComponent, bond),
    putOnWorkspace(0),
    callMethod(COURT_COMPONENT, "register_juror", [workspace(0)]),
  ];
}

export function fundEscrowInstructions(accountComponent, escrowComponent, amount) {
  return [
    withdrawFromAccount(accountComponent, amount),
    putOnWorkspace(0),
    callMethod(escrowComponent, "fund", [workspace(0)]),
  ];
}

export function openAppealInstructions(accountComponent, disputeId, drawDelay, fee = APPEAL_FEE) {
  return [
    withdrawFromAccount(accountComponent, fee),
    putOnWorkspace(0),
    callMethod(COURT_COMPONENT, "open_appeal", [
      litU64(disputeId),
      litU64(drawDelay),
      workspace(0),
    ]),
  ];
}

// ----- plain court calls (no bucket) -----

export function openDisputeInstructions(escrowComponent, drawDelay) {
  return [
    callMethod(COURT_COMPONENT, "open_dispute", [
      litComponent(escrowComponent),
      litU64(drawDelay),
    ]),
  ];
}

export function drawJuryInstructions(disputeId) {
  return [callMethod(COURT_COMPONENT, "draw_jury", [litU64(disputeId)])];
}

export function rescheduleDrawInstructions(disputeId) {
  return [callMethod(COURT_COMPONENT, "reschedule_draw", [litU64(disputeId)])];
}

export function replaceJuryInstructions(disputeId, drawDelay) {
  return [
    callMethod(COURT_COMPONENT, "replace_jury", [
      litU64(disputeId),
      litU64(drawDelay),
    ]),
  ];
}

export function commitVoteInstructions(disputeId, commitmentHex) {
  return [
    callMethod(COURT_COMPONENT, "commit_vote", [
      litU64(disputeId),
      litBytes32(commitmentHex),
    ]),
  ];
}

export function revealVoteInstructions(disputeId, vote, saltHex) {
  return [
    callMethod(COURT_COMPONENT, "reveal_vote", [
      litU64(disputeId),
      litU64(vote),
      litBytes32(saltHex),
    ]),
  ];
}

export function settleInstructions(disputeId) {
  return [callMethod(COURT_COMPONENT, "settle", [litU64(disputeId)])];
}

export function closeNoRulingInstructions(disputeId) {
  return [callMethod(COURT_COMPONENT, "close_no_ruling", [litU64(disputeId)])];
}

export function claimFeeInstructions(disputeId, accountComponent) {
  return [
    callMethod(COURT_COMPONENT, "claim_fee", [
      litU64(disputeId),
      litComponent(accountComponent),
    ]),
  ];
}

export function submitEvidenceInstructions(disputeId, index, sha256, uri, bytesLen) {
  return [
    callMethod(COURT_COMPONENT, "submit_evidence", [
      litU64(disputeId),
      litU64(index),
      litBytes32(sha256),
      litText(uri),
      litU64(bytesLen),
    ]),
  ];
}

export function drawAppealJuryInstructions(disputeId) {
  return [callMethod(COURT_COMPONENT, "draw_appeal_jury", [litU64(disputeId)])];
}

export function rescheduleAppealDrawInstructions(disputeId) {
  return [
    callMethod(COURT_COMPONENT, "reschedule_appeal_draw", [litU64(disputeId)]),
  ];
}

export function commitAppealVoteInstructions(disputeId, commitmentHex) {
  return [
    callMethod(COURT_COMPONENT, "commit_appeal_vote", [
      litU64(disputeId),
      litBytes32(commitmentHex),
    ]),
  ];
}

export function revealAppealVoteInstructions(disputeId, vote, saltHex) {
  return [
    callMethod(COURT_COMPONENT, "reveal_appeal_vote", [
      litU64(disputeId),
      litU64(vote),
      litBytes32(saltHex),
    ]),
  ];
}

export function replaceAppealJuryInstructions(disputeId, drawDelay) {
  return [
    callMethod(COURT_COMPONENT, "replace_appeal_jury", [
      litU64(disputeId),
      litU64(drawDelay),
    ]),
  ];
}

// ----- stealth path (withdrawStealthAndExecute) -----
//
// The wallet reveals the bucket on workspace id 1, not 0: the account
// withdraw's output bucket occupies id 0, and the revealed amount is
// the next entry. The follow-up instructions reference it as
// {Workspace: {id: 1, offset: null}}. The bucket is bound to a name
// (workspaceVarName) the wallet chooses; the instructions use the
// numeric id. The fee for these calls comes from the wallet's revealed
// balance, so the user needs a small revealed balance for fees.

export const STEALTH_WORKSPACE_ID = 1;

export function stealthRegisterJurorFollowUps() {
  return [callMethod(COURT_COMPONENT, "register_juror", [workspace(STEALTH_WORKSPACE_ID)])];
}

export function stealthFundFollowUps(escrowComponent) {
  return [callMethod(escrowComponent, "fund", [workspace(STEALTH_WORKSPACE_ID)])];
}

export function stealthOpenAppealFollowUps(disputeId, drawDelay) {
  return [
    callMethod(COURT_COMPONENT, "open_appeal", [
      litU64(disputeId),
      litU64(drawDelay),
      workspace(STEALTH_WORKSPACE_ID),
    ]),
  ];
}

// ----- transaction-request operations (Sapient trio) -----

export function instructionsOp(instructions) {
  return {
    kind: "instructions",
    instructions,
    maxFee: String(MAX_FEE),
  };
}

export function withdrawStealthOp(resourceAddress, amount, varName, followUpInstructions, relatedComponents) {
  return {
    kind: "withdrawStealthAndExecute",
    resourceAddress,
    amount: String(amount),
    workspaceVarName: varName,
    followUpInstructions,
    relatedComponents,
    maxFee: String(MAX_FEE),
  };
}

// ----- escrow creation and escrow calls -----

export function createPaymentEscrowInstructions(arbitrator, payeeKeyHex, amount, deadline) {
  return [
    callFunction(PAYMENT_ESCROW_TEMPLATE, "new", [
      litComponent(arbitrator),
      litBytes32(payeeKeyHex),
      litU64(amount),
      litU64(deadline),
    ]),
  ];
}

export function createMilestoneEscrowInstructions(arbitrator, payeeKeyHex, milestoneAmounts, deadline) {
  return [
    callFunction(MILESTONE_ESCROW_TEMPLATE, "new", [
      litComponent(arbitrator),
      litBytes32(payeeKeyHex),
      litTuple(milestoneAmounts.map((amount) => cborU64(amount))),
      litU64(deadline),
    ]),
  ];
}

// The default escrow deadline: the live epoch plus 5. The deadline is
// only an expiry, not a wait: the escrow is funded and the dispute is
// opened the moment the user clicks, so 5 epochs (about an hour and
// forty minutes, at about 20 minutes an epoch) is slack for the three
// setup transactions, not a schedule.
export const OPEN_DEADLINE_SLACK_EPOCHS = 2;

export function defaultDeadlineEpoch(epoch) {
  return epoch + OPEN_DEADLINE_SLACK_EPOCHS;
}

export const DEADLINE_HINT =
  "The deadline is only the latest the funding and opening can happen by. They happen the moment you click, nothing waits for the deadline. An epoch is about 20 minutes, so 2 epochs gives about forty minutes of slack.";

// The default draw delay everywhere a jury is drawn: the template
// minimum. A draw one epoch after opening is the fastest the court
// allows, and every replacement or appeal draw uses the same default.
export const DEFAULT_DRAW_DELAY = MIN_DRAW_DELAY;

export function markDeliveredInstructions(escrowComponent, index = null) {
  // Payment escrow takes no index; milestone escrow takes the milestone
  // index. The caller passes null for a payment escrow.
  const args = index === null ? [] : [litU64(index)];
  return [callMethod(escrowComponent, "mark_delivered", args)];
}

export function approveEscrowInstructions(escrowComponent, index = null) {
  const args = index === null ? [] : [litU64(index)];
  return [callMethod(escrowComponent, "approve", args)];
}

// ----- vote commitments and salts -----

// Build the vote commitment hash, exactly as the template builds it:
// SHA-256 of (vote as little-endian u64, salt, dispute id as
// little-endian u64, juror key). Returns the 64-hex commitment.
export function voteCommitment(vote, saltHex, disputeId, jurorKeyHex) {
  return sha256Hex(voteCommitmentBytes(vote, saltHex, disputeId, jurorKeyHex));
}

// A fresh 32-byte salt, as 64 hex characters, from the browser's
// cryptographic randomness. The salt is generated at commit time and
// kept in the browser until reveal; it is never shown to the user as
// a secret to copy by hand.
export function randomSaltHex(randomValues = null) {
  const bytes = new Uint8Array(32);
  if (randomValues) {
    randomValues(bytes);
  } else if (typeof crypto !== "undefined" && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    throw new Error("no cryptographic randomness available for the vote salt");
  }
  return bytesToHex(bytes);
}

// ----- timing windows -----
//
// The template's timing model, read live from the current epoch:
// draw ONLY at the draw epoch, commit valid up to the commit deadline
// (draw epoch + 1), reveal ONLY at the reveal epoch (draw epoch + 2),
// settle, replace, and close valid once the current epoch is past the
// reveal deadline (draw epoch + 2). The dispute object here carries the
// fields the court template stores: drawEpoch, commitDeadline,
// revealDeadline, drawn, settled, closedNoRuling, appealed,
// appealDrawEpoch, appealCommitDeadline, appealRevealDeadline,
// appealDrawn. All epochs are plain numbers.

export function firstRoundWindows(dispute, nowEpoch) {
  const drawEpoch = dispute.drawEpoch;
  const commitDeadline = dispute.commitDeadline;
  const revealDeadline = dispute.revealDeadline;
  const revealEpoch = drawEpoch + REVEAL_WINDOW;
  return {
    canDraw: !dispute.drawn && nowEpoch === drawEpoch,
    drawEpoch,
    canCommit:
      dispute.drawn &&
      !dispute.settled &&
      !dispute.closedNoRuling &&
      nowEpoch <= commitDeadline,
    commitDeadline,
    canReveal:
      dispute.drawn &&
      !dispute.settled &&
      !dispute.closedNoRuling &&
      nowEpoch === revealEpoch,
    revealEpoch,
    canSettle:
      dispute.drawn &&
      !dispute.settled &&
      !dispute.closedNoRuling &&
      nowEpoch > revealDeadline,
    canReplace:
      dispute.drawn &&
      !dispute.settled &&
      !dispute.closedNoRuling &&
      nowEpoch > revealDeadline &&
      !dispute.replacementUsed,
    canReschedule:
      !dispute.drawn &&
      !dispute.settled &&
      !dispute.closedNoRuling &&
      nowEpoch > drawEpoch,
    canClose:
      dispute.drawn &&
      !dispute.settled &&
      !dispute.closedNoRuling &&
      nowEpoch > revealDeadline,
    nextWindow:
      !dispute.drawn && nowEpoch < drawEpoch
        ? { action: "draw", epoch: drawEpoch }
        : dispute.drawn && nowEpoch <= commitDeadline
          ? { action: "commit", epoch: commitDeadline }
          : dispute.drawn && nowEpoch < revealEpoch
            ? { action: "reveal", epoch: revealEpoch }
            : dispute.drawn && nowEpoch <= revealDeadline
              ? { action: "settle", epoch: revealDeadline + 1 }
              : null,
  };
}

export function appealWindows(dispute, nowEpoch) {
  if (!dispute.appealed) return null;
  const drawEpoch = dispute.appealDrawEpoch;
  const commitDeadline = dispute.appealCommitDeadline;
  const revealDeadline = dispute.appealRevealDeadline;
  const revealEpoch = drawEpoch + REVEAL_WINDOW;
  return {
    canDraw: !dispute.appealDrawn && nowEpoch === drawEpoch,
    drawEpoch,
    canCommit:
      dispute.appealDrawn &&
      !dispute.settled &&
      !dispute.closedNoRuling &&
      nowEpoch <= commitDeadline,
    commitDeadline,
    canReveal:
      dispute.appealDrawn &&
      !dispute.settled &&
      !dispute.closedNoRuling &&
      nowEpoch === revealEpoch,
    revealEpoch,
    canSettle:
      dispute.appealDrawn &&
      !dispute.settled &&
      !dispute.closedNoRuling &&
      nowEpoch > revealDeadline,
    canReplace:
      dispute.appealDrawn &&
      !dispute.settled &&
      !dispute.closedNoRuling &&
      nowEpoch > revealDeadline &&
      !dispute.appealReplacementUsed,
    canReschedule:
      !dispute.appealDrawn &&
      !dispute.settled &&
      !dispute.closedNoRuling &&
      nowEpoch > drawEpoch,
    nextWindow:
      !dispute.appealDrawn && nowEpoch < drawEpoch
        ? { action: "draw appeal panel", epoch: drawEpoch }
        : dispute.appealDrawn && nowEpoch <= commitDeadline
          ? { action: "commit appeal vote", epoch: commitDeadline }
          : dispute.appealDrawn && nowEpoch < revealEpoch
            ? { action: "reveal appeal vote", epoch: revealEpoch }
            : dispute.appealDrawn && nowEpoch <= revealDeadline
              ? { action: "settle", epoch: revealDeadline + 1 }
              : null,
  };
}

// Human-readable status for a dispute, from the live state.
export function disputeStatus(dispute) {
  if (dispute.settled) return "settled";
  if (dispute.closedNoRuling) return "closed, no ruling";
  if (dispute.appealed) return "under appeal";
  if (dispute.drawn) return "voting open";
  return "opened, waiting for the draw";
}

export { VOTE_PAY, VOTE_REFUND, VOTE_SPLIT, VOTE_REFUSE, PANEL_SIZE, APPEAL_PANEL_SIZE, JUROR_FEE, BOND_FLOOR, APPEAL_FEE };
