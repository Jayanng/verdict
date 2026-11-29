// Verdict web app: hash router, live pages, and wallet actions.
//
// Static site, no build step. Everything on the page comes from the
// public mainnet indexer or the user's own Sapient wallet. There is no
// simulation, no sample data, and no hardcoded dispute values: the
// home page's Dispute 0 record is populated from a live indexer read
// of the court component, and every action submits a real transaction
// the user approves in their wallet. If the indexer cannot be reached,
// the page says so plainly instead of showing stale values.

import {
  PANEL_SIZE,
  APPEAL_PANEL_SIZE,
  JUROR_FEE,
  BOND_FLOOR,
  EVIDENCE_LIMIT,
  APPEAL_FEE,
  DRAW_DOMAIN_FIRST,
  VOTE_PAY,
  VOTE_REFUND,
  VOTE_SPLIT,
  VOTE_REFUSE,
  VOTE_LABELS,
  derivePanel,
  majorityOutcome,
  sha256Hex,
} from "./verdict.js";
import {
  TARI_RESOURCE,
  COURT_COMPONENT,
  firstRoundWindows,
  appealWindows,
  disputeStatus,
  voteCommitment,
  randomSaltHex,
  registerJurorInstructions,
  fundEscrowInstructions,
  openAppealInstructions,
  openDisputeInstructions,
  drawJuryInstructions,
  rescheduleDrawInstructions,
  replaceJuryInstructions,
  commitVoteInstructions,
  revealVoteInstructions,
  settleInstructions,
  closeNoRulingInstructions,
  claimFeeInstructions,
  submitEvidenceInstructions,
  drawAppealJuryInstructions,
  rescheduleAppealDrawInstructions,
  commitAppealVoteInstructions,
  revealAppealVoteInstructions,
  replaceAppealJuryInstructions,
  createPaymentEscrowInstructions,
  createMilestoneEscrowInstructions,
  defaultDeadlineEpoch,
  DEADLINE_HINT,
  DEFAULT_DRAW_DELAY,
  markDeliveredInstructions,
  approveEscrowInstructions,
  stealthRegisterJurorFollowUps,
  stealthFundFollowUps,
  stealthOpenAppealFollowUps,
  instructionsOp,
  withdrawStealthOp,
} from "./live.js";
import {
  fetchEpoch,
  fetchCourtState,
  fetchEscrowState,
  fetchTxResult,
  submitAndFinalize,
  connectWallet,
  restoreWallet,
  disconnectWallet,
  fetchCapabilities,
  fetchTariBalance,
  requestPrivateView,
  chooseFundingPath,
  saveVoteSalt,
  loadVoteSalt,
  clearVoteSalt,
  shortTx,
  decodeExecutionResult,
} from "./live-client.js";
import { ownerKeyOf } from "./address.js";
import { isLandingRoute } from "./routes.js";
import { requireWallet } from "./wallet-gate.js";
import {
  openTxProgress,
  updateTxProgress,
  showTxResult,
  setTxResultFollowUp,
  closeTxResult,
} from "./tx-modal.js";
import {
  RESUME_TX_NOTE,
  resolveResumeInput,
  resolveTxHash,
  checkEscrowLive,
  flowFromResume,
} from "./resume.js";

const REPO = "https://github.com/Jayanng/verdict";

const page = document.getElementById("page");
const HOME_HTML = page.innerHTML;

// ----- live state (refreshed from the indexer) -----

let wallet = null;
let court = null;
let epoch = null;
let liveError = null;
let tariBalance = null;
let capabilities = {};
let escrowCache = new Map();

// ----- small helpers -----

function esc(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function fmt(n) {
  if (n === null || n === undefined) return "0";
  if (typeof n === "bigint") {
    return n.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  }
  return Number(n).toLocaleString("en-US");
}

function shortHex(hex) {
  if (!hex) return "";
  return hex.length > 20 ? `${hex.slice(0, 10)}...${hex.slice(-6)}` : hex;
}

function fmtTari(n) {
  // Micro-Tari to TARI at divisibility 6, trimming trailing zeros.
  const value = Number(n) / 1e6;
  return `${value.toFixed(6).replace(/\.?0+$/, "")} TARI`;
}

function shortAddr(addr) {
  if (!addr) return "";
  return addr.length > 20 ? `${addr.slice(0, 14)}...${addr.slice(-6)}` : addr;
}

function liveNote(text) {
  return `<div class="alert alert-success shadow-sm mt-4"><span><b>Live on Tari mainnet.</b> ${text}</span></div>`;
}

function warnNote(text) {
  return `<div class="alert alert-warning shadow-sm mt-4"><span>${text}</span></div>`;
}

function errorNote(text) {
  return `<div class="alert alert-error shadow-sm mt-4"><span>${text}</span></div>`;
}

function outcomeLabel(outcome) {
  if (outcome === VOTE_PAY) return "Pay";
  if (outcome === VOTE_REFUND) return "Refund";
  if (outcome === VOTE_SPLIT) return "Split";
  return "No ruling";
}

function statusBadge(dispute) {
  const status = disputeStatus(dispute);
  if (status === "settled") return `<span class="badge badge-success">Settled</span>`;
  if (status === "closed, no ruling") return `<span class="badge badge-neutral">Closed, no ruling</span>`;
  if (status === "under appeal") return `<span class="badge badge-warning">Under appeal</span>`;
  return `<span class="badge badge-info">${esc(status)}</span>`;
}

async function refreshLive() {
  try {
    const [nextEpoch, nextCourt] = await Promise.all([fetchEpoch(), fetchCourtState()]);
    epoch = nextEpoch;
    court = nextCourt;
    liveError = null;
  } catch (error) {
    liveError = error.message || String(error);
  }
  renderEpochBadge();
}

async function fetchEscrowCached(component) {
  if (escrowCache.has(component)) return escrowCache.get(component);
  const state = await fetchEscrowState(component);
  escrowCache.set(component, state);
  return state;
}

// ----- wallet -----

function renderEpochBadge() {
  const badge = document.getElementById("epochBadge");
  if (!badge) return;
  if (liveError) {
    badge.textContent = "Indexer unreachable";
    badge.classList.add("badge-error");
    return;
  }
  badge.classList.remove("badge-error");
  badge.textContent = epoch === null ? "Epoch …" : `Epoch ${fmt(epoch)} · live`;
}

function renderWalletButton() {
  const button = document.getElementById("walletBtn");
  const disconnectBtn = document.getElementById("disconnectBtn");
  if (disconnectBtn) disconnectBtn.classList.toggle("hidden", !wallet);
  if (!button) return;
  if (wallet) {
    button.textContent = shortAddr(wallet.walletAddress);
    button.classList.remove("btn-outline");
    button.classList.add("btn-primary");
    button.title = `Connected: ${wallet.walletAddress} (${wallet.network})`;
  } else {
    button.textContent = "Connect wallet";
    button.classList.add("btn-outline");
    button.classList.remove("btn-primary");
    button.title = "Connect your Sapient wallet";
  }
}

// The connection survives a page refresh: a flag in localStorage
// records that the user connected, and the page silently restores
// the connection on load. Only tapping Disconnect clears it.
const WALLET_CONNECTED_KEY = "verdict:wallet-connected";

function walletWasConnected() {
  try {
    return localStorage.getItem(WALLET_CONNECTED_KEY) === "1";
  } catch {
    return false;
  }
}

function rememberWallet() {
  try {
    localStorage.setItem(WALLET_CONNECTED_KEY, "1");
  } catch {
    // Storage unavailable; the connection just will not survive a refresh.
  }
}

function forgetWallet() {
  try {
    localStorage.removeItem(WALLET_CONNECTED_KEY);
  } catch {
    // Nothing stored.
  }
}

// Shared setup after a fresh connect and after a silent restore:
// capabilities, balances, and the private view request, then render.
// The network warning stays with connect() only, so a restore never
// pops an alert on page load.
async function afterConnect() {
  try {
    capabilities = await fetchCapabilities(wallet.provider);
  } catch {
    capabilities = {};
  }
  try {
    tariBalance = await fetchTariBalance(wallet.provider);
  } catch {
    tariBalance = null;
  }
  // Read the private balance when the wallet supports it, so funding
  // choices use real numbers instead of a "0" placeholder. Read-only,
  // never authorizes a spend. Declining just leaves the private
  // balance hidden, and the app falls back to the public balance.
  if (capabilities.stealthWithdraw && !capabilities.privateViewGranted) {
    try {
      const granted = await requestPrivateView(wallet.provider);
      if (granted) tariBalance = await fetchTariBalance(wallet.provider);
    } catch {
      // View access declined; the public balance is still usable.
    }
  }
  renderWalletButton();
}

async function connect() {
  try {
    wallet = await connectWallet();
  } catch (error) {
    if (error && error.code === 4001) return false;
    if (error && error.message === "no-wallet") {
      alert("No wallet found. Install Sapient from sapient.tari.mw, then connect again.");
      return false;
    }
    alert(`Could not connect the wallet: ${error.message || error}`);
    return false;
  }
  if (wallet.network !== "mainnet") {
    alert(`Your wallet is on ${wallet.network}. Switch it to mainnet to use Verdict, or the transactions will not land on the court.`);
  }
  await afterConnect();
  rememberWallet();
  return true;
}

// Silently restore a previous connection on page load, when the user
// connected before and never tapped Disconnect. Never opens the
// picker or shows a popup: a failed restore just leaves the wallet
// disconnected and clears the flag.
async function restore() {
  if (!walletWasConnected()) return false;
  try {
    wallet = await restoreWallet();
  } catch {
    wallet = null;
  }
  if (!wallet) {
    forgetWallet();
    return false;
  }
  await afterConnect();
  return true;
}

async function disconnect() {
  try {
    await disconnectWallet();
  } catch {
    // The wallet may not support disconnect; forgetting locally is enough.
  }
  wallet = null;
  tariBalance = null;
  capabilities = {};
  forgetWallet();
  renderWalletButton();
}

// Show the connect-wallet modal. Every action calls requireWallet
// first; when no wallet is connected the modal appears instead of
// the action running.
function showWalletGateModal() {
  const modal = document.getElementById("walletGateModal");
  if (modal && typeof modal.showModal === "function" && !modal.open) modal.showModal();
}

// True when the action may proceed. Without a wallet, shows the
// connect-wallet modal and returns false.
function walletReady() {
  return requireWallet(wallet, showWalletGateModal);
}

// ----- transaction runner -----

// Submit one operation through the wallet trio and track it to
// finalization on the indexer. statusEl is an element that shows
// progress. The transaction progress modal opens the moment the
// action is tapped and narrates each step, and the result modal
// replaces it when the transaction confirms, is declined, is
// interrupted, or fails, always with the full hash and a link to
// the public explorer. Returns {transactionId, finalized}. When
// tracking is interrupted after the wallet returned a transaction
// id, returns {transactionId, finalized: null,
// trackingInterrupted: true} and the result modal says the
// transaction was submitted and may still land, with the full hash;
// that is never reported as a failure. A decline returns
// {declined: true}. A real failure returns {failed: true, error}
// instead of throwing, so the caller can decide whether to
// re-render; the modal already shows the reason and what to try.
async function runTx(operation, statusEl, label, followUp) {
  // No transaction without a connected wallet. The modal appears
  // instead, and nothing is submitted.
  if (!walletReady()) return { declined: true };
  const setStatus = (text) => {
    if (statusEl) {
      statusEl.classList.remove("hidden");
      statusEl.innerHTML = esc(text);
    }
  };
  // The progress modal opens at once, before anything else, so
  // the user never stares at a still screen.
  openTxProgress(document, label);
  try {
    setStatus(`${label}: waiting for approval in the wallet…`);
    const { transactionId, finalized, trackingInterrupted } = await submitAndFinalize(wallet.provider, operation, {
      onStatus: (text) => {
        setStatus(`${label}: ${text}`);
        updateTxProgress(document, text);
      },
    });
    if (trackingInterrupted) {
      // The transaction was submitted and may still land. Show the
      // full hash so the user can check it, and never call it failed.
      setStatus(`${label}: submitted, transaction ${transactionId} may still land. The chain has not confirmed it yet; check the transaction id on the indexer.`);
      showTxResult(document, { kind: "interrupted", label, txId: transactionId });
      escrowCache.clear();
      await refreshLive();
      return { transactionId, finalized: null, trackingInterrupted: true };
    }
    setStatus(`${label}: confirmed on chain, transaction ${shortTx(transactionId)}.`);
    showTxResult(document, { kind: "done", label, txId: transactionId, followUp: followUp || null });
    escrowCache.clear();
    await refreshLive();
    return { transactionId, finalized };
  } catch (error) {
    if (error && error.code === 4001) {
      setStatus(`${label}: declined in the wallet, nothing was submitted.`);
      showTxResult(document, { kind: "declined", label });
      return { declined: true };
    }
    if (error && error.code === "TRACKING_INTERRUPTED") {
      // A tracking interruption after the wallet returned a
      // transaction id is not a failure: the transaction was
      // submitted and may still land. Show the hash, do not call it
      // failed, and do not rethrow.
      const txId = error.transactionId || "";
      setStatus(`${label}: submitted, transaction ${txId} may still land. The chain has not confirmed it yet; check the transaction id on the indexer.`);
      showTxResult(document, { kind: "interrupted", label, txId });
      escrowCache.clear();
      await refreshLive();
      return { transactionId: txId, finalized: null, trackingInterrupted: true };
    }
    setStatus(`${label}: failed, ${esc(error.message || error)}`);
    showTxResult(document, { kind: "failed", label, reason: error.message || String(error) });
    return { failed: true, error };
  }
}

// Build the operation for a call that takes a bucket (register_juror,
// fund, open_appeal), choosing the stealth path when the private
// balance covers the amount and the revealed path when the public
// balance does. Throws with a plain message when neither balance
// covers it.
function bucketOperation(kind, args) {
  const amount = args.amount;
  const resourceAddress = (tariBalance && tariBalance.resourceAddress) || TARI_RESOURCE;
  const path = chooseFundingPath(tariBalance, amount);
  if (path === "stealth") {
    if (kind === "register_juror") {
      return withdrawStealthOp(resourceAddress, amount, "bond", stealthRegisterJurorFollowUps(), [COURT_COMPONENT]);
    }
    if (kind === "fund") {
      return withdrawStealthOp(resourceAddress, amount, "escrow-fund", stealthFundFollowUps(args.escrow), [args.escrow]);
    }
    if (kind === "open_appeal") {
      return withdrawStealthOp(resourceAddress, amount, "appeal-fee", stealthOpenAppealFollowUps(args.disputeId, args.drawDelay), [COURT_COMPONENT]);
    }
  }
  if (path === "revealed") {
    if (!wallet) throw new Error("connect the wallet first");
    if (kind === "register_juror") {
      return instructionsOp(registerJurorInstructions(wallet.account, amount));
    }
    if (kind === "fund") {
      return instructionsOp(fundEscrowInstructions(wallet.account, args.escrow, amount));
    }
    if (kind === "open_appeal") {
      return instructionsOp(openAppealInstructions(wallet.account, args.disputeId, args.drawDelay, amount));
    }
  }
  const have = tariBalance
    ? `${fmt(tariBalance.confidentialAmount)} private, ${fmt(tariBalance.amount)} public`
    : "no balance read";
  throw new Error(`insufficient TARI balance for ${fmt(amount)} micro-Tari (you have ${have}). Fund the wallet first, or unshield some TARI in Sapient so the fee can be paid from the public balance.`);
}

// ----- home page: live Dispute 0 -----

function disputeById(id) {
  if (!court) return null;
  return court.disputes.find((d) => d.id === id) || null;
}

function populateHomeLive() {
  const d0 = court ? disputeById(0) : null;
  const set = (id, text) => {
    const el = document.getElementById(id);
    if (el) el.textContent = text;
  };
  const setHtml = (id, html) => {
    const el = document.getElementById(id);
    if (el) el.innerHTML = html;
  };
  if (liveError || !d0) {
    set("heroBadge", "Live on mainnet · indexer unreachable");
    set("heroRuling", "Live data unavailable");
    set("heroSettleEpoch", "—");
    set("heroPrincipal", "—");
    set("heroRefund", "—");
    set("heroFees", "—");
    setHtml("heroNote", `Live data unavailable right now. <button data-retry-live class="btn btn-primary btn-xs mt-2">Try again</button>`);
    set("heroLiveEpoch", "indexer unreachable");
    set("statFirstDispute", "—");
    set("statFirstDisputeDesc", "Live data unavailable");
    set("rulingNote", "");
    setHtml("rulingTimeline", `<li class="alert alert-error">Live data unavailable right now: ${esc(liveError || "the court has no disputes yet")}. The court is on Tari mainnet; this page could not reach the indexer, so no values are shown rather than stale ones. <button data-retry-live class="btn btn-primary btn-sm mt-2">Try again</button></li>`);
    setHtml("rulingTableBody", `<tr><td colspan="2">Live data unavailable: ${esc(liveError || "the court has no disputes yet")}. <button data-retry-live class="btn btn-primary btn-sm mt-2">Try again</button></td></tr>`);
    set("faqLoserPay", "The first dispute's numbers are read live from the court; the indexer could not be reached right now, so they are not shown here.");
    set("footerLiveStatus", "Mainnet · indexer unreachable");
    return;
  }
  const outcome = outcomeLabel(d0.outcome);
  const total = d0.payerAmount + d0.payeeAmount + d0.feesPaid;
  const outcomeVotes = d0.reveals.filter((r) => r.vote === d0.outcome).length;
  set("heroBadge", `Live on mainnet · first ruling ${disputeStatus(d0)}`);
  set("heroRuling", `Ruling: ${outcome}`);
  // The settle epoch is the first epoch after the reveal deadline.
  set("heroSettleEpoch", `epoch ${d0.revealDeadline + 1}`);
  set("heroPrincipal", `${fmt(total)} µTari`);
  set("heroRefund", `${fmt(d0.payerAmount)} µTari`);
  set("heroFees", `${fmt(JUROR_FEE)} × ${d0.panel.length} · claimed`);
  set("heroNote", `All ${d0.panel.length} jurors voted ${outcome.toLowerCase()}, ${outcomeVotes} to ${d0.panel.length - outcomeVotes}. The losing side covered the ${fmt(d0.feesPaid)} µTari in juror fees.`);
  set("heroLiveEpoch", `epoch ${fmt(epoch)}`);
  set("statFirstDispute", disputeStatus(d0) === "settled" ? "Settled" : disputeStatus(d0));
  set("statFirstDisputeDesc", `${outcome} · payer made whole minus fees`);
  set("rulingNote", `The payer got ${fmt(d0.payerAmount)} micro-Tari back, the principal less the ${fmt(d0.feesPaid)} juror fees, paid first. Each juror claimed ${fmt(JUROR_FEE)}. The payer, payee, and jurors are test accounts run by the team, disclosed as such. This was a live run of the court, not a real client dispute.`);
  setHtml("rulingTimeline", rulingTimelineHtml(d0));
  setHtml("rulingTableBody", rulingTableHtml(d0));
  set("faqLoserPay", `In dispute #0 the amount was ${fmt(total)} µTari: the payer was refunded ${fmt(d0.payerAmount)} and the ${d0.panel.length} jurors took ${fmt(JUROR_FEE)} each, paid from the losing side. The winner is never charged for being right.`);
  set("footerLiveStatus", `Mainnet · court live · dispute #0 ${disputeStatus(d0)}`);
}

function rulingTimelineHtml(d) {
  const settled = disputeStatus(d) === "settled";
  const steps = [
    { epoch: `epoch ${d.openEpoch}`, label: "Opened" },
    { epoch: `epoch ${d.drawEpoch}`, label: "Panel drawn" },
    { epoch: `by epoch ${d.commitDeadline}`, label: "Votes committed" },
    { epoch: `epoch ${d.revealDeadline}`, label: "Votes revealed" },
    { epoch: `epoch ${d.revealDeadline + 1}`, label: settled ? `Settled · ${outcomeLabel(d.outcome)}` : "Settle from here" },
  ];
  return steps
    .map(
      (s, i) => `<li>
        <div class="timeline-start font-mono text-xs">${esc(s.epoch)}</div>
        <div class="timeline-middle"><span class="flex h-6 w-6 items-center justify-center rounded-full bg-[#BCFF2F] text-black text-xs font-bold">&#10003;</span></div>
        <div class="timeline-end timeline-box">${esc(s.label)}</div>
        ${i < steps.length - 1 ? `<hr class="bg-[#BCFF2F]">` : ""}
      </li>`,
    )
    .join("");
}

function rulingTableHtml(d) {
  const total = d.payerAmount + d.payeeAmount + d.feesPaid;
  const settled = disputeStatus(d) === "settled";
  const statusCell = settled
    ? `<span class="badge badge-success">SETTLED</span> <span class="badge badge-primary">RULING: ${esc(outcomeLabel(d.outcome).toUpperCase())}</span>`
    : `${statusBadge(d)}`;
  return `
    <tr><th class="w-40 font-semibold text-black/60">Status</th><td>${statusCell}</td></tr>
    <tr><th class="font-semibold text-black/60">Escrow</th><td>Payment escrow</td></tr>
    <tr><th class="font-semibold text-black/60">Amount in dispute</th><td>${fmt(total)} &micro;Tari (${fmtTari(total)})</td></tr>
    <tr><th class="font-semibold text-black/60">Refunded to payer</th><td><span class="bg-[#BCFF2F] px-2 py-0.5 rounded font-semibold">${fmt(d.payerAmount)} &micro;Tari</span></td></tr>
    <tr><th class="font-semibold text-black/60">Juror fees</th><td>${fmt(JUROR_FEE)} &micro;Tari &times; ${d.panel.length} jurors &middot; ${d.claims.filter((c) => c.claimed).length} of ${d.claims.length} claimed</td></tr>
    <tr><th class="font-semibold text-black/60">Court component</th><td class="font-mono text-xs sm:text-sm break-all">${esc(COURT_COMPONENT)}</td></tr>
    <tr><th class="font-semibold text-black/60">Escrow component</th><td class="font-mono text-xs sm:text-sm break-all">${esc(d.escrow)}</td></tr>`;
}

// ----- disputes list -----

function renderApp() {
  if (liveError || !court) {
    page.innerHTML = `<section class="max-w-3xl mx-auto px-4 py-10">
      <h1 class="text-3xl font-bold">Disputes</h1>
      ${errorNote(`Live data unavailable right now: ${esc(liveError || "the court has no disputes yet")}. The court is on Tari mainnet; this page could not reach the indexer, so no disputes are shown rather than stale ones.`)}
      <button data-retry-live class="btn btn-primary btn-sm mt-4">Try again</button>
    </section>`;
    return;
  }
  page.innerHTML = `<section class="max-w-3xl mx-auto px-4 py-10">
    <div class="flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 class="text-3xl font-bold">Disputes</h1>
        <p class="text-black/60 mt-1">Every dispute on the court, read live from the indexer. Epoch ${fmt(epoch)}.</p>
      </div>
      <div class="flex gap-2">
        <a href="#/open" class="btn btn-primary btn-sm">Open a dispute</a>
        <a href="#/juror" class="btn btn-outline btn-sm">Become a juror</a>
      </div>
    </div>
    <div id="disputeRows" class="mt-6 space-y-3">
      <p class="text-black/60"><span class="loading loading-spinner loading-sm"></span> Reading the escrows…</p>
    </div>
  </section>`;
  renderDisputeRows();
}

async function renderDisputeRows() {
  const rowsEl = document.getElementById("disputeRows");
  if (!rowsEl || !court) return;
  const rows = await Promise.all(
    court.disputes.map(async (d) => {
      try {
        const escrow = await fetchEscrowCached(d.escrow);
        return { d, escrow };
      } catch {
        return { d, escrow: null };
      }
    }),
  );
  if (rows.length === 0) {
    rowsEl.innerHTML = `<div class="card bg-base-100 shadow-sm border border-black/10"><div class="card-body">
      <p>No disputes yet. The court is live and waiting for its first case.</p>
      <div class="card-actions"><a href="#/open" class="btn btn-primary btn-sm">Open the first dispute</a></div>
    </div></div>`;
    return;
  }
  rowsEl.innerHTML = rows
    .map(({ d, escrow }) => {
      const principal = escrow ? (escrow.kind === "payment" ? escrow.amount : escrow.total) : null;
      const kind = escrow ? (escrow.kind === "payment" ? "Payment escrow" : "Milestone escrow") : "Escrow state unavailable";
      return `<a href="#/dispute/${d.id}" class="card bg-base-100 shadow-sm border border-black/10 hover:border-black/30 block">
        <div class="card-body py-4">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <h2 class="card-title text-lg">Dispute #${d.id}</h2>
            ${statusBadge(d)}
          </div>
          <p class="text-sm text-black/60">${esc(kind)} · ${principal === null ? "principal unreadable" : `${fmt(principal)} µTari`}${d.settled ? ` · ruling ${esc(outcomeLabel(d.outcome).toLowerCase())}` : ""} · opened epoch ${fmt(d.openEpoch)} · draw epoch ${fmt(d.drawEpoch)}</p>
        </div>
      </a>`;
    })
    .join("");
}

// ----- dispute detail -----

function utf8ToBase64(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToUtf8(b64) {
  const binary = atob(b64);
  const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

function evidenceText(item) {
  if (!item || !item.uri) return null;
  const match = /^data:text\/plain;base64,(.+)$/.exec(item.uri);
  if (!match) return null;
  try {
    return base64ToUtf8(match[1]);
  } catch {
    return null;
  }
}

function evidenceHtml(items, side) {
  const filed = items.map((item, i) => ({ item, i })).filter(({ item }) => item !== null);
  if (filed.length === 0) return `<p class="text-sm text-black/60">No evidence filed by the ${side} yet.</p>`;
  return filed
    .map(({ item, i }) => {
      const text = evidenceText(item);
      const verified = text !== null && sha256Hex(text) === item.sha256;
      return `<div class="border border-black/10 rounded-lg p-3 mt-2">
        <div class="flex flex-wrap items-center gap-2 text-sm">
          <b>Item ${i}</b>
          <span class="font-mono text-xs break-all">${esc(shortHex(item.sha256))}</span>
          <span class="text-black/60">${fmt(item.bytesLen)} bytes</span>
          ${text !== null ? `<span class="badge ${verified ? "badge-success" : "badge-error"}">${verified ? "hash matches" : "hash does not match"}</span>` : `<span class="badge badge-neutral">not a text item</span>`}
        </div>
        ${text !== null ? `<details class="mt-2"><summary class="text-sm font-semibold cursor-pointer">Read the evidence</summary><p class="text-sm whitespace-pre-wrap mt-2">${esc(text)}</p></details>` : ""}
      </div>`;
    })
    .join("");
}

function windowsHtml(d) {
  const w = firstRoundWindows(d, epoch ?? 0);
  const aw = appealWindows(d, epoch ?? 0);
  const rows = [
    ["Draw", `epoch ${fmt(w.drawEpoch)}`, w.canDraw ? "open now" : d.drawn ? "done" : epoch < w.drawEpoch ? "not yet" : "missed, reschedule"],
    ["Commit votes", `by epoch ${fmt(w.commitDeadline)}`, w.canCommit ? "open now" : "closed"],
    ["Reveal votes", `epoch ${fmt(w.revealEpoch)}`, w.canReveal ? "open now" : "closed"],
    ["Settle, replace, close", `from epoch ${fmt(w.revealEpoch + 1)}`, w.canSettle ? "open now" : "not yet"],
  ];
  if (aw) {
    rows.push(
      ["Appeal draw", `epoch ${fmt(aw.drawEpoch)}`, aw.canDraw ? "open now" : d.appealDrawn ? "done" : "not yet"],
      ["Appeal commit", `by epoch ${fmt(aw.commitDeadline)}`, aw.canCommit ? "open now" : "closed"],
      ["Appeal reveal", `epoch ${fmt(aw.revealEpoch)}`, aw.canReveal ? "open now" : "closed"],
      ["Appeal settle", `from epoch ${fmt(aw.revealEpoch + 1)}`, aw.canSettle ? "open now" : "not yet"],
    );
  }
  const next = (aw && aw.nextWindow) || w.nextWindow;
  return `<div class="card bg-base-100 shadow-sm border border-black/10 mt-4"><div class="card-body">
    <h3 class="card-title text-base">Timing · live epoch ${fmt(epoch)}</h3>
    <div class="overflow-x-auto"><table class="table table-sm">
      <thead><tr><th>Window</th><th>Epoch</th><th>State</th></tr></thead>
      <tbody>${rows.map(([a, b, c]) => `<tr><td>${esc(a)}</td><td class="font-mono">${esc(b)}</td><td>${esc(c)}</td></tr>`).join("")}</tbody>
    </table></div>
    ${next ? `<p class="text-sm text-black/60 mt-2">Next: ${esc(next.action)} at epoch ${fmt(next.epoch)}. One epoch is about 20 minutes.</p>` : `<p class="text-sm text-black/60 mt-2">No window is open right now.</p>`}
  </div></div>`;
}

async function renderDispute(id) {
  const d = court ? disputeById(id) : null;
  if (liveError || !court || !d) {
    page.innerHTML = `<section class="max-w-3xl mx-auto px-4 py-10">
      <h1 class="text-3xl font-bold">Dispute #${id}</h1>
      ${errorNote(`Live data unavailable right now: ${esc(liveError || `dispute #${id} does not exist yet`)}. The court is on Tari mainnet; this page could not reach the indexer, so nothing is shown rather than stale values.`)}
      <div class="mt-4 flex gap-2">
        <button data-retry-live class="btn btn-primary btn-sm">Try again</button>
        <a href="#/app" class="btn btn-outline btn-sm">Back to disputes</a>
      </div>
    </section>`;
    return;
  }
  page.innerHTML = `<section class="max-w-3xl mx-auto px-4 py-10">
    <h1 class="text-3xl font-bold">Dispute #${d.id}</h1>
    <p class="text-black/60 mt-1"><span class="loading loading-spinner loading-sm"></span> Reading the escrow…</p>
  </section>`;
  let escrow = null;
  try {
    escrow = await fetchEscrowCached(d.escrow);
  } catch (error) {
    page.innerHTML = `<section class="max-w-3xl mx-auto px-4 py-10">
      <h1 class="text-3xl font-bold">Dispute #${d.id}</h1>
      ${errorNote(`The dispute loaded, but its escrow state could not be read: ${esc(error.message)}. The escrow component is ${esc(d.escrow)}.`)}
      <div class="mt-4 flex gap-2">
        <button data-retry-live class="btn btn-primary btn-sm">Try again</button>
        <a href="#/app" class="btn btn-outline btn-sm">Back to disputes</a>
      </div>
    </section>`;
    return;
  }
  const principal = escrow.kind === "payment" ? escrow.amount : escrow.total;
  const isJuror = wallet && d.panel.includes(wallet.ownerKey);
  const isAppealJuror = wallet && d.appealPanel.includes(wallet.ownerKey);
  const isPayer = wallet && escrow.payer === wallet.ownerKey;
  const isPayee = wallet && escrow.payee === wallet.ownerKey;
  const majority = majorityOutcome(d.reveals.map((r) => r.vote), PANEL_SIZE);
  const appealMajority = d.appealed ? majorityOutcome(d.appealReveals.map((r) => r.vote), APPEAL_PANEL_SIZE) : null;
  page.innerHTML = `<section class="max-w-3xl mx-auto px-4 py-10">
    <div class="flex flex-wrap items-center gap-3">
      <h1 class="text-3xl font-bold">Dispute #${d.id}</h1>
      ${statusBadge(d)}
    </div>
    <p class="text-black/60 mt-1">${esc(escrow.kind === "payment" ? "Payment escrow" : "Milestone escrow")} · ${fmt(principal)} µTari · opened epoch ${fmt(d.openEpoch)} · draw epoch ${fmt(d.drawEpoch)}</p>
    ${liveNote(`This dispute is read live from the court component. The court never holds the money; the escrow does, and only its own code moves it.`)}
    ${windowsHtml(d)}
    <div class="card bg-base-100 shadow-sm border border-black/10 mt-4"><div class="card-body">
      <h3 class="card-title text-base">The escrow</h3>
      <div class="overflow-x-auto"><table class="table table-sm">
        <tbody>
          <tr><th class="w-40">Component</th><td class="font-mono text-xs break-all">${esc(d.escrow)}</td></tr>
          <tr><th>Kind</th><td>${esc(escrow.kind === "payment" ? "Payment escrow" : "Milestone escrow")}</td></tr>
          <tr><th>Principal</th><td>${fmt(principal)} µTari</td></tr>
          <tr><th>Funded</th><td>${fmt(escrow.funded)} µTari</td></tr>
          <tr><th>Deadline</th><td>epoch ${fmt(escrow.deadline)}</td></tr>
          <tr><th>Payer</th><td class="font-mono text-xs break-all">${esc(escrow.payer)}${isPayer ? ` <span class="badge badge-primary">you</span>` : ""}</td></tr>
          <tr><th>Payee</th><td class="font-mono text-xs break-all">${esc(escrow.payee)}${isPayee ? ` <span class="badge badge-primary">you</span>` : ""}</td></tr>
          ${escrow.kind === "payment" ? `<tr><th>Delivered</th><td>${escrow.delivered ? "yes" : "no"}</td></tr><tr><th>Released</th><td>${escrow.released ? "yes" : "no"}</td></tr>` : `<tr><th>Milestones</th><td>${escrow.milestones.map((m, i) => `#${i} ${fmt(m.amount)} µTari, ${m.delivered ? "delivered" : "not delivered"}, ${m.released ? "released" : "not released"}`).join("<br>")}</td></tr>`}
          <tr><th>Frozen</th><td>${escrow.frozen ? `yes, for dispute #${escrow.frozenDisputeId}` : "no"}</td></tr>
          <tr><th>Ruling executed</th><td>${escrow.rulingExecuted ? "yes" : "no"}</td></tr>
          ${d.settled ? `<tr><th>Ruling</th><td>${esc(outcomeLabel(d.outcome))} · payer ${fmt(d.payerAmount)} µTari · payee ${fmt(d.payeeAmount)} µTari · juror fees ${fmt(d.feesPaid)} µTari</td></tr>` : ""}
        </tbody>
      </table></div>
    </div></div>
    <div class="card bg-base-100 shadow-sm border border-black/10 mt-4"><div class="card-body">
      <h3 class="card-title text-base">The panel · ${d.panel.length} jurors</h3>
      <p class="text-sm text-black/60">${d.commits.length} of ${d.panel.length} committed · ${d.reveals.length} of ${d.panel.length} revealed${majority.vote !== null ? ` · majority: ${esc(outcomeLabel(majority.vote).toLowerCase())} (${majority.count} of ${d.panel.length})` : " · no majority yet"}</p>
      <ul class="mt-2 space-y-1">${d.panel.map((key) => {
        const committed = d.commits.some((c) => c.juror === key);
        const revealed = d.reveals.find((r) => r.juror === key);
        return `<li class="font-mono text-xs break-all">${esc(key)} ${wallet && key === wallet.ownerKey ? `<span class="badge badge-primary">you</span>` : ""} <span class="text-black/60">${committed ? "committed" : "not committed"}${revealed ? ` · revealed ${esc(VOTE_LABELS[revealed.vote])}` : ""}</span></li>`;
      }).join("")}</ul>
      <div class="card-actions mt-3"><button id="verifyPanelBtn" class="btn btn-outline btn-sm">Verify the panel from the live draw hash</button></div>
      <p id="verifyPanelResult" class="text-sm mt-2"></p>
      ${d.appealed ? `<h4 class="font-semibold mt-4">Appeal panel · ${d.appealPanel.length} jurors</h4>
      <p class="text-sm text-black/60">${d.appealCommits.length} of ${d.appealPanel.length} committed · ${d.appealReveals.length} of ${d.appealPanel.length} revealed${appealMajority.vote !== null ? ` · majority: ${esc(outcomeLabel(appealMajority.vote).toLowerCase())} (${appealMajority.count} of ${d.appealPanel.length})` : " · no majority yet"}</p>
      <ul class="mt-2 space-y-1">${d.appealPanel.map((key) => {
        const committed = d.appealCommits.some((c) => c.juror === key);
        const revealed = d.appealReveals.find((r) => r.juror === key);
        return `<li class="font-mono text-xs break-all">${esc(key)} ${wallet && key === wallet.ownerKey ? `<span class="badge badge-primary">you</span>` : ""} <span class="text-black/60">${committed ? "committed" : "not committed"}${revealed ? ` · revealed ${esc(VOTE_LABELS[revealed.vote])}` : ""}</span></li>`;
      }).join("")}</ul>` : ""}
    </div></div>
    <div class="card bg-base-100 shadow-sm border border-black/10 mt-4"><div class="card-body">
      <h3 class="card-title text-base">Evidence</h3>
      <h4 class="font-semibold text-sm mt-2">From the payer</h4>
      ${evidenceHtml(d.payerEvidence, "payer")}
      <h4 class="font-semibold text-sm mt-4">From the payee</h4>
      ${evidenceHtml(d.payeeEvidence, "payee")}
    </div></div>
    <div class="card bg-base-100 shadow-sm border border-black/10 mt-4"><div class="card-body">
      <h3 class="card-title text-base">Juror fees · ${fmt(JUROR_FEE)} µTari each</h3>
      <ul class="mt-2 space-y-1">${d.claims.map((c) => `<li class="font-mono text-xs break-all">${esc(c.juror)} ${wallet && c.juror === wallet.ownerKey ? `<span class="badge badge-primary">you</span>` : ""} <span class="text-black/60">${fmt(c.amount)} µTari · ${c.claimed ? "claimed" : "not claimed yet"}</span></li>`).join("") || `<li class="text-sm text-black/60">No fee claims yet; they appear once the dispute settles.</li>`}</ul>
    </div></div>
    <div id="actionsCard" class="card bg-base-100 shadow-sm border border-black/10 mt-4"><div class="card-body">
      <h3 class="card-title text-base">Actions</h3>
      <div id="actionStatus" class="alert alert-info shadow-sm hidden mt-2"><span></span></div>
      <div id="actionList" class="mt-2 space-y-4"></div>
    </div></div>
    <p class="mt-6"><a href="#/app" class="btn btn-outline btn-sm">Back to disputes</a></p>
  </section>`;
  wireDisputeActions(d, escrow);
}

function wireDisputeActions(d, escrow) {
  const list = document.getElementById("actionList");
  const statusEl = document.getElementById("actionStatus");
  if (!list) return;
  const w = firstRoundWindows(d, epoch ?? 0);
  const aw = appealWindows(d, epoch ?? 0);
  const isJuror = wallet && d.panel.includes(wallet.ownerKey);
  const isAppealJuror = wallet && d.appealPanel.includes(wallet.ownerKey);
  const isPayer = wallet && escrow.payer === wallet.ownerKey;
  const isPayee = wallet && escrow.payee === wallet.ownerKey;
  const hasCommitted = wallet && d.commits.some((c) => c.juror === wallet.ownerKey);
  const hasRevealed = wallet && d.reveals.some((r) => r.juror === wallet.ownerKey);
  const hasAppealCommitted = wallet && d.appealCommits.some((c) => c.juror === wallet.ownerKey);
  const hasAppealRevealed = wallet && d.appealReveals.some((r) => r.juror === wallet.ownerKey);
  const myClaim = wallet ? d.claims.find((c) => c.juror === wallet.ownerKey) : null;
  const blocks = [];

  const actionButton = (id, label, hint) => `<div>
    <button id="${id}" class="btn btn-primary btn-sm">${esc(label)}</button>
    <p class="text-sm text-black/60 mt-1">${hint}</p>
  </div>`;

  const bind = (id, fn) => {
    const el = document.getElementById(id);
    if (el) el.addEventListener("click", async () => {
      el.disabled = true;
      try {
        await fn();
      } finally {
        el.disabled = false;
      }
    });
  };

  const rerender = () => route();

  if (!wallet) {
    blocks.push(`<div>
      <p class="text-sm">Connect your Sapient wallet to act on this dispute. Anyone can read the dispute; only the wallet can submit a transaction.</p>
      <button id="connectFromDispute" class="btn btn-primary btn-sm mt-2">Connect wallet</button>
    </div>`);
  }

  // Anyone: draw, reschedule.
  if (w.canDraw) blocks.push(actionButton("drawBtn", "Draw the jury", `The draw epoch is now (epoch ${fmt(w.drawEpoch)}). The panel is drawn from the live epoch hash and the eligible jurors.`));
  if (w.canReschedule) blocks.push(actionButton("rescheduleBtn", "Reschedule the draw", `The draw epoch passed without a draw. Reschedules used so far: ${d.reschedules} of ${3}.`));
  if (aw && aw.canDraw) blocks.push(actionButton("drawAppealBtn", "Draw the appeal jury", `The appeal draw epoch is now (epoch ${fmt(aw.drawEpoch)}).`));
  if (aw && aw.canReschedule) blocks.push(actionButton("rescheduleAppealBtn", "Reschedule the appeal draw", `The appeal draw epoch passed without a draw. Appeal reschedules used so far: ${d.appealReschedules} of ${3}.`));

  // Juror: commit and reveal, first round.
  if (wallet && isJuror && !hasCommitted && w.canCommit) {
    blocks.push(`<div>
      <p class="font-semibold text-sm">Commit your vote</p>
      <p class="text-sm text-black/60">Your vote is hidden until the reveal epoch. A random salt is generated in your browser and kept there for the reveal; it is never shown as a secret to copy.</p>
      <div class="flex flex-wrap gap-4 mt-2">
        ${[VOTE_PAY, VOTE_REFUND, VOTE_SPLIT, VOTE_REFUSE].map((v) => `<label class="label cursor-pointer gap-2"><input type="radio" name="voteChoice" value="${v}" class="radio radio-primary radio-sm" ${v === VOTE_REFUND ? "checked" : ""}><span class="label-text">${esc(VOTE_LABELS[v])}</span></label>`).join("")}
      </div>
      <button id="commitBtn" class="btn btn-primary btn-sm mt-2">Commit vote</button>
    </div>`);
  }
  if (wallet && isJuror && hasCommitted && !hasRevealed && w.canReveal) {
    const stored = loadVoteSalt(d.id, wallet.ownerKey);
    blocks.push(`<div>
      <p class="font-semibold text-sm">Reveal your vote</p>
      ${stored ? `<p class="text-sm text-black/60">Your stored vote is <b>${esc(VOTE_LABELS[stored.vote])}</b>. Revealing it now makes it public on chain.</p>
      <button id="revealBtn" class="btn btn-primary btn-sm mt-2">Reveal ${esc(VOTE_LABELS[stored.vote])}</button>`
      : `<p class="text-sm text-black/60">No vote and salt were found in this browser. Enter the vote and the salt you committed with.</p>
      <div class="flex flex-wrap gap-2 mt-2">
        <select id="revealVoteSel" class="select select-bordered select-sm">${[VOTE_PAY, VOTE_REFUND, VOTE_SPLIT, VOTE_REFUSE].map((v) => `<option value="${v}">${esc(VOTE_LABELS[v])}</option>`).join("")}</select>
        <input id="revealSaltInput" class="input input-bordered input-sm flex-1 min-w-56" placeholder="Salt, 64 hex characters" maxlength="64">
      </div>
      <button id="revealManualBtn" class="btn btn-primary btn-sm mt-2">Reveal vote</button>`}
    </div>`);
  }

  // Juror: commit and reveal, appeal round.
  if (wallet && isAppealJuror && !hasAppealCommitted && aw && aw.canCommit) {
    blocks.push(`<div>
      <p class="font-semibold text-sm">Commit your appeal vote</p>
      <p class="text-sm text-black/60">Same rule as the first round: hidden until the appeal reveal epoch, salt kept in your browser.</p>
      <div class="flex flex-wrap gap-4 mt-2">
        ${[VOTE_PAY, VOTE_REFUND, VOTE_SPLIT, VOTE_REFUSE].map((v) => `<label class="label cursor-pointer gap-2"><input type="radio" name="appealVoteChoice" value="${v}" class="radio radio-primary radio-sm" ${v === VOTE_REFUND ? "checked" : ""}><span class="label-text">${esc(VOTE_LABELS[v])}</span></label>`).join("")}
      </div>
      <button id="commitAppealBtn" class="btn btn-primary btn-sm mt-2">Commit appeal vote</button>
    </div>`);
  }
  if (wallet && isAppealJuror && hasAppealCommitted && !hasAppealRevealed && aw && aw.canReveal) {
    const stored = loadVoteSalt(`appeal-${d.id}`, wallet.ownerKey);
    blocks.push(`<div>
      <p class="font-semibold text-sm">Reveal your appeal vote</p>
      ${stored ? `<p class="text-sm text-black/60">Your stored appeal vote is <b>${esc(VOTE_LABELS[stored.vote])}</b>.</p>
      <button id="revealAppealBtn" class="btn btn-primary btn-sm mt-2">Reveal ${esc(VOTE_LABELS[stored.vote])}</button>`
      : `<p class="text-sm text-black/60">No appeal vote and salt were found in this browser. Enter the vote and the salt you committed with.</p>
      <div class="flex flex-wrap gap-2 mt-2">
        <select id="revealAppealVoteSel" class="select select-bordered select-sm">${[VOTE_PAY, VOTE_REFUND, VOTE_SPLIT, VOTE_REFUSE].map((v) => `<option value="${v}">${esc(VOTE_LABELS[v])}</option>`).join("")}</select>
        <input id="revealAppealSaltInput" class="input input-bordered input-sm flex-1 min-w-56" placeholder="Salt, 64 hex characters" maxlength="64">
      </div>
      <button id="revealAppealManualBtn" class="btn btn-primary btn-sm mt-2">Reveal appeal vote</button>`}
    </div>`);
  }

  // Anyone: settle, replace, close.
  if (w.canSettle) {
    const majority = majorityOutcome(d.reveals.map((r) => r.vote), PANEL_SIZE);
    blocks.push(actionButton("settleBtn", "Settle the dispute", majority.vote !== null ? `A majority is revealed: ${esc(outcomeLabel(majority.vote).toLowerCase())} (${majority.count} of ${d.panel.length}). Settling executes the ruling through the escrow.` : "No majority is revealed yet; the court will refuse the settle until one is."));
  }
  if (w.canReplace) blocks.push(`<div>
    <p class="font-semibold text-sm">Replace the jury</p>
    <p class="text-sm text-black/60">The reveal window passed without a ruling. A fresh panel is drawn 2 epochs from now.</p>
    <button id="replaceBtn" class="btn btn-primary btn-sm mt-2">Replace the jury</button>
  </div>`);
  if (w.canClose) blocks.push(actionButton("closeBtn", "Close with no ruling", "The reveal window passed and no majority can be reached. Closing returns the principal to the payer and ends the dispute."));
  if (aw && aw.canSettle) {
    const majority = majorityOutcome(d.appealReveals.map((r) => r.vote), APPEAL_PANEL_SIZE);
    blocks.push(actionButton("settleAppealBtn", "Settle the appeal", majority.vote !== null ? `Appeal majority revealed: ${esc(outcomeLabel(majority.vote).toLowerCase())} (${majority.count} of ${d.appealPanel.length}).` : "No appeal majority is revealed yet."));
  }
  if (aw && aw.canReplace) blocks.push(actionButton("replaceAppealBtn", "Replace the appeal jury", "The appeal reveal window passed without a ruling. A fresh appeal panel is drawn 2 epochs from now."));

  // Party: open an appeal.
  if (wallet && (isPayer || isPayee) && d.drawn && !d.settled && !d.closedNoRuling && !d.appealed && d.reveals.length > 0) {
    const majority = majorityOutcome(d.reveals.map((r) => r.vote), PANEL_SIZE);
    if (majority.vote !== null) {
      blocks.push(`<div>
        <p class="font-semibold text-sm">Open an appeal</p>
        <p class="text-sm text-black/60">The first round ruled ${esc(outcomeLabel(majority.vote).toLowerCase())}. An appeal costs ${fmt(APPEAL_FEE)} µTari and draws a fresh panel of ${APPEAL_PANEL_SIZE}. The fee is paid from your wallet balance.</p>
        <button id="appealBtn" class="btn btn-primary btn-sm mt-2">Open appeal · ${fmt(APPEAL_FEE)} µTari</button>
      </div>`);
    }
  }

  // Juror: claim the fee.
  if (wallet && myClaim && !myClaim.claimed && d.settled) {
    blocks.push(actionButton("claimBtn", `Claim your ${fmt(myClaim.amount)} µTari fee`, "The dispute settled and your fee is waiting. It is paid into your wallet account."));
  }

  // Party: evidence.
  if (wallet && (isPayer || isPayee) && !d.settled && !d.closedNoRuling) {
    const items = isPayer ? d.payerEvidence : d.payeeEvidence;
    const freeIndex = items.findIndex((item) => item === null);
    if (freeIndex >= 0) {
      blocks.push(`<div>
        <p class="font-semibold text-sm">Post evidence (as the ${isPayer ? "payer" : "payee"})</p>
        <p class="text-sm text-black/60">Your text is hashed and stored as a readable item, so anyone can decode it and check the hash. Slot ${freeIndex} of ${EVIDENCE_LIMIT}.</p>
        <textarea id="evidenceText" class="textarea textarea-bordered w-full mt-2" rows="4" maxlength="2000" placeholder="Write the evidence, up to 2000 characters."></textarea>
        <button id="evidenceBtn" class="btn btn-primary btn-sm mt-2">Post evidence</button>
      </div>`);
    } else {
      blocks.push(`<p class="text-sm text-black/60">You have used all ${EVIDENCE_LIMIT} evidence slots.</p>`);
    }
  }

  // Escrow: mark delivered / approve.
  if (wallet && isPayee && escrow.kind === "payment" && !escrow.delivered && !escrow.frozen && !escrow.released) {
    blocks.push(actionButton("deliveredBtn", "Mark the work delivered", "You are the payee. Marking the work delivered lets the payer release the escrow, or lets a dispute be opened if the payer disagrees."));
  }
  if (wallet && isPayer && escrow.kind === "payment" && escrow.delivered && !escrow.released && !escrow.frozen) {
    blocks.push(actionButton("approveBtn", "Release the escrow to the payee", "The work is marked delivered. Releasing pays the payee the full principal, no court needed."));
  }
  if (wallet && isPayee && escrow.kind === "milestone" && !escrow.frozen) {
    const pending = escrow.milestones.map((m, i) => ({ m, i })).filter(({ m }) => !m.delivered && !m.released);
    if (pending.length > 0) {
      blocks.push(`<div>
        <p class="font-semibold text-sm">Mark a milestone delivered</p>
        <select id="milestoneSel" class="select select-bordered select-sm mt-2">${pending.map(({ m, i }) => `<option value="${i}">Milestone #${i} · ${fmt(m.amount)} µTari</option>`).join("")}</select>
        <button id="milestoneDeliveredBtn" class="btn btn-primary btn-sm mt-2 ml-2">Mark delivered</button>
      </div>`);
    }
  }
  if (wallet && isPayer && escrow.kind === "milestone" && !escrow.frozen) {
    const ready = escrow.milestones.map((m, i) => ({ m, i })).filter(({ m }) => m.delivered && !m.released);
    if (ready.length > 0) {
      blocks.push(`<div>
        <p class="font-semibold text-sm">Release a delivered milestone</p>
        <select id="milestoneApproveSel" class="select select-bordered select-sm mt-2">${ready.map(({ m, i }) => `<option value="${i}">Milestone #${i} · ${fmt(m.amount)} µTari</option>`).join("")}</select>
        <button id="milestoneApproveBtn" class="btn btn-primary btn-sm mt-2 ml-2">Release milestone</button>
      </div>`);
    }
  }

  if (blocks.length === 0) {
    list.innerHTML = `<p class="text-sm text-black/60">No action is available right now. ${w.nextWindow ? `Next: ${esc(w.nextWindow.action)} at epoch ${fmt(w.nextWindow.epoch)}.` : "The dispute is settled or closed."}</p>`;
  } else {
    list.innerHTML = blocks.join("");
  }

  // Verify the panel from the live draw hash.
  const verifyBtn = document.getElementById("verifyPanelBtn");
  if (verifyBtn) {
    verifyBtn.addEventListener("click", () => {
      const resultEl = document.getElementById("verifyPanelResult");
      try {
        if (!d.drawn || !d.drawHash || d.drawHash === "00".repeat(32)) {
          resultEl.textContent = "No draw hash yet; the panel has not been drawn.";
          return;
        }
        const indices = derivePanel(d.eligiblePool, d.drawHash, d.id, d.round, DRAW_DOMAIN_FIRST, PANEL_SIZE);
        const recomputed = indices.map((i) => d.eligiblePool[i]);
        const matches = recomputed.length === d.panel.length && recomputed.every((key, i) => key === d.panel[i]);
        resultEl.textContent = matches
          ? `Verified: the panel on chain matches the draw hash ${shortHex(d.drawHash)} and the eligible pool of ${d.eligiblePool.length} jurors.`
          : "Mismatch: the panel on chain does not match the draw hash and the eligible pool. Report this.";
      } catch (error) {
        resultEl.textContent = `Could not verify the panel: ${error.message}`;
      }
    });
  }

  // Bind the action buttons.
  bind("connectFromDispute", async () => {
    await connect();
    rerender();
  });
  bind("drawBtn", async () => {
    const { declined, trackingInterrupted, failed } = await runTx(instructionsOp(drawJuryInstructions(d.id)), statusEl, "Draw jury");
    if (!declined && !trackingInterrupted && !failed) rerender();
  });
  bind("rescheduleBtn", async () => {
    const { declined, trackingInterrupted, failed } = await runTx(instructionsOp(rescheduleDrawInstructions(d.id)), statusEl, "Reschedule draw");
    if (!declined && !trackingInterrupted && !failed) rerender();
  });
  bind("drawAppealBtn", async () => {
    const { declined, trackingInterrupted, failed } = await runTx(instructionsOp(drawAppealJuryInstructions(d.id)), statusEl, "Draw appeal jury");
    if (!declined && !trackingInterrupted && !failed) rerender();
  });
  bind("rescheduleAppealBtn", async () => {
    const { declined, trackingInterrupted, failed } = await runTx(instructionsOp(rescheduleAppealDrawInstructions(d.id)), statusEl, "Reschedule appeal draw");
    if (!declined && !trackingInterrupted && !failed) rerender();
  });
  bind("commitBtn", async () => {
    if (!walletReady()) return;
    const choice = document.querySelector('input[name="voteChoice"]:checked');
    const vote = choice ? Number(choice.value) : VOTE_REFUND;
    const salt = randomSaltHex();
    const commitment = voteCommitment(vote, salt, d.id, wallet.ownerKey);
    saveVoteSalt(d.id, wallet.ownerKey, vote, salt);
    const { declined, trackingInterrupted, failed } = await runTx(instructionsOp(commitVoteInstructions(d.id, commitment)), statusEl, "Commit vote");
    if (!declined && !trackingInterrupted && !failed) rerender();
  });
  bind("revealBtn", async () => {
    if (!walletReady()) return;
    const stored = loadVoteSalt(d.id, wallet.ownerKey);
    if (!stored) return;
    const { declined, trackingInterrupted, failed } = await runTx(instructionsOp(revealVoteInstructions(d.id, stored.vote, stored.salt)), statusEl, "Reveal vote");
    if (!declined && !trackingInterrupted && !failed) {
      clearVoteSalt(d.id, wallet.ownerKey);
      rerender();
    }
  });
  bind("revealManualBtn", async () => {
    const vote = Number(document.getElementById("revealVoteSel").value);
    const salt = document.getElementById("revealSaltInput").value.trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(salt)) {
      statusEl.classList.remove("hidden");
      statusEl.innerHTML = "The salt must be 64 hex characters.";
      return;
    }
    const { declined, trackingInterrupted, failed } = await runTx(instructionsOp(revealVoteInstructions(d.id, vote, salt)), statusEl, "Reveal vote");
    if (!declined && !trackingInterrupted && !failed) rerender();
  });
  bind("commitAppealBtn", async () => {
    if (!walletReady()) return;
    const choice = document.querySelector('input[name="appealVoteChoice"]:checked');
    const vote = choice ? Number(choice.value) : VOTE_REFUND;
    const salt = randomSaltHex();
    const commitment = voteCommitment(vote, salt, d.id, wallet.ownerKey);
    saveVoteSalt(`appeal-${d.id}`, wallet.ownerKey, vote, salt);
    const { declined, trackingInterrupted, failed } = await runTx(instructionsOp(commitAppealVoteInstructions(d.id, commitment)), statusEl, "Commit appeal vote");
    if (!declined && !trackingInterrupted && !failed) rerender();
  });
  bind("revealAppealBtn", async () => {
    if (!walletReady()) return;
    const stored = loadVoteSalt(`appeal-${d.id}`, wallet.ownerKey);
    if (!stored) return;
    const { declined, trackingInterrupted, failed } = await runTx(instructionsOp(revealAppealVoteInstructions(d.id, stored.vote, stored.salt)), statusEl, "Reveal appeal vote");
    if (!declined && !trackingInterrupted && !failed) {
      clearVoteSalt(`appeal-${d.id}`, wallet.ownerKey);
      rerender();
    }
  });
  bind("revealAppealManualBtn", async () => {
    const vote = Number(document.getElementById("revealAppealVoteSel").value);
    const salt = document.getElementById("revealAppealSaltInput").value.trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(salt)) {
      statusEl.classList.remove("hidden");
      statusEl.innerHTML = "The salt must be 64 hex characters.";
      return;
    }
    const { declined, trackingInterrupted, failed } = await runTx(instructionsOp(revealAppealVoteInstructions(d.id, vote, salt)), statusEl, "Reveal appeal vote");
    if (!declined && !trackingInterrupted && !failed) rerender();
  });
  bind("settleBtn", async () => {
    const { declined, trackingInterrupted, failed } = await runTx(instructionsOp(settleInstructions(d.id)), statusEl, "Settle");
    if (!declined && !trackingInterrupted && !failed) rerender();
  });
  bind("settleAppealBtn", async () => {
    const { declined, trackingInterrupted, failed } = await runTx(instructionsOp(settleInstructions(d.id)), statusEl, "Settle appeal");
    if (!declined && !trackingInterrupted && !failed) rerender();
  });
  bind("replaceBtn", async () => {
    const { declined, trackingInterrupted, failed } = await runTx(instructionsOp(replaceJuryInstructions(d.id, DEFAULT_DRAW_DELAY)), statusEl, "Replace jury");
    if (!declined && !trackingInterrupted && !failed) rerender();
  });
  bind("replaceAppealBtn", async () => {
    const { declined, trackingInterrupted, failed } = await runTx(instructionsOp(replaceAppealJuryInstructions(d.id, DEFAULT_DRAW_DELAY)), statusEl, "Replace appeal jury");
    if (!declined && !trackingInterrupted && !failed) rerender();
  });
  bind("closeBtn", async () => {
    const { declined, trackingInterrupted, failed } = await runTx(instructionsOp(closeNoRulingInstructions(d.id)), statusEl, "Close with no ruling");
    if (!declined && !trackingInterrupted && !failed) rerender();
  });
  bind("appealBtn", async () => {
    if (!walletReady()) return;
    const operation = bucketOperation("open_appeal", { amount: APPEAL_FEE, disputeId: d.id, drawDelay: DEFAULT_DRAW_DELAY });
    const { declined, trackingInterrupted, failed } = await runTx(operation, statusEl, "Open appeal");
    if (!declined && !trackingInterrupted && !failed) rerender();
  });
  bind("claimBtn", async () => {
    if (!walletReady()) return;
    const { declined, trackingInterrupted, failed } = await runTx(instructionsOp(claimFeeInstructions(d.id, wallet.account)), statusEl, "Claim fee");
    if (!declined && !trackingInterrupted && !failed) rerender();
  });
  bind("evidenceBtn", async () => {
    const text = document.getElementById("evidenceText").value.trim();
    if (!text) {
      statusEl.classList.remove("hidden");
      statusEl.innerHTML = "Write the evidence first.";
      return;
    }
    const items = isPayer ? d.payerEvidence : d.payeeEvidence;
    const index = items.findIndex((item) => item === null);
    const uri = `data:text/plain;base64,${utf8ToBase64(text)}`;
    const hash = sha256Hex(text);
    const bytesLen = new TextEncoder().encode(text).length;
    const { declined, trackingInterrupted, failed } = await runTx(instructionsOp(submitEvidenceInstructions(d.id, index, hash, uri, bytesLen)), statusEl, "Post evidence");
    if (!declined && !trackingInterrupted && !failed) rerender();
  });
  bind("deliveredBtn", async () => {
    const { declined, trackingInterrupted, failed } = await runTx(instructionsOp(markDeliveredInstructions(d.escrow)), statusEl, "Mark delivered");
    if (!declined && !trackingInterrupted && !failed) rerender();
  });
  bind("approveBtn", async () => {
    const { declined, trackingInterrupted, failed } = await runTx(instructionsOp(approveEscrowInstructions(d.escrow)), statusEl, "Release escrow");
    if (!declined && !trackingInterrupted && !failed) rerender();
  });
  bind("milestoneDeliveredBtn", async () => {
    const index = Number(document.getElementById("milestoneSel").value);
    const { declined, trackingInterrupted, failed } = await runTx(instructionsOp(markDeliveredInstructions(d.escrow, index)), statusEl, "Mark milestone delivered");
    if (!declined && !trackingInterrupted && !failed) rerender();
  });
  bind("milestoneApproveBtn", async () => {
    const index = Number(document.getElementById("milestoneApproveSel").value);
    const { declined, trackingInterrupted, failed } = await runTx(instructionsOp(approveEscrowInstructions(d.escrow, index)), statusEl, "Release milestone");
    if (!declined && !trackingInterrupted && !failed) rerender();
  });
}

// ----- open a dispute -----

const OPEN_FLOW_KEY = "verdict:open-flow";

function loadOpenFlow() {
  try {
    return JSON.parse(localStorage.getItem(OPEN_FLOW_KEY) || "null") || {};
  } catch {
    return {};
  }
}

function saveOpenFlow(flow) {
  try {
    localStorage.setItem(OPEN_FLOW_KEY, JSON.stringify(flow));
  } catch {
    // Storage unavailable; the flow stays in memory for this page.
  }
}

// The live state of a saved open flow, read from the indexer: the
// escrow's real funding state and any dispute already opened on it.
// Saved flags are never trusted on their own. Returns {escrow} with
// the live record, {pendingTx} when a creation was submitted but
// its address never came back, {error} when the live read failed
// (the page then falls back to the saved flags), or null when
// there is nothing saved to check.
async function loadOpenLive(flow) {
  if (!flow.escrow && !flow.createTx) return null;
  try {
    await refreshLive();
    if (liveError) throw new Error(liveError);
  } catch (error) {
    return { error: `The live state could not be checked just now (${error.message || error}). The saved record is shown instead.` };
  }
  if (!flow.escrow) return { pendingTx: flow.createTx };
  try {
    const record = await checkEscrowLive(flow.escrow, {
      fetchEscrowState: fetchEscrowCached,
      disputes: court ? court.disputes : [],
    });
    return { escrow: record };
  } catch (error) {
    return { error: error.message || String(error) };
  }
}

async function renderOpen() {
  if (liveError || epoch === null) {
    page.innerHTML = `<section class="max-w-3xl mx-auto px-4 py-10">
    <h1 class="text-3xl font-bold">Open a dispute</h1>
    ${liveError ? errorNote(`Live data unavailable right now: ${esc(liveError)}. The court is on Tari mainnet; this page could not reach the indexer, so the form is not shown rather than stale values.`) : `<p class="text-black/60 mt-4"><span class="loading loading-spinner loading-sm"></span> Reading the live record…</p>`}
    ${liveError ? `<button data-retry-live class="btn btn-primary btn-sm mt-4">Try again</button>` : ""}
  </section>`;
    return;
  }
  const flow = loadOpenFlow();
  let live = null;
  if (flow.escrow || flow.createTx) {
    // A saved flow is checked live before it is shown, so the steps
    // reflect the chain, not a stale flag.
    const hashAtStart = location.hash;
    page.innerHTML = `<section class="max-w-3xl mx-auto px-4 py-10">
    <h1 class="text-3xl font-bold">Open a dispute</h1>
    <p class="text-black/60 mt-4"><span class="loading loading-spinner loading-sm"></span> Checking the live state of your escrow…</p>
  </section>`;
    live = await loadOpenLive(flow);
    // The user may have navigated away while the check ran; never
    // paint the open page over the page they are on now.
    if (location.hash !== hashAtStart) return;
    if (live && live.escrow) {
      // The live check verified the funding and dispute state: keep
      // the saved record honest, so a later read that fails still
      // shows the last verified state instead of a stale flag.
      const record = live.escrow;
      flow.amount = record.remaining;
      flow.type = record.kind;
      flow.deadline = record.deadline;
      if (record.isFunded) flow.fundedLive = true;
      if (record.disputeId !== null && record.disputeId !== undefined) {
        flow.disputeId = record.disputeId;
      }
      saveOpenFlow(flow);
    }
  }
  renderOpenPage(flow, live);
}

function renderOpenPage(flow, live) {
  const liveRecord = live && live.escrow ? live.escrow : null;
  const liveFailed = live && live.error ? live.error : null;
  const isFunded = liveRecord
    ? liveRecord.isFunded
    : flow.fundedLive === true || Boolean(flow.fundTx);
  const disputeId =
    liveRecord && liveRecord.disputeId !== null && liveRecord.disputeId !== undefined
      ? liveRecord.disputeId
      : flow.disputeId;
  const amountToFund = liveRecord ? liveRecord.remaining : flow.amount;
  const deadlinePassed =
    liveRecord && epoch !== null && Number(liveRecord.deadline) <= epoch && !isFunded;
  page.innerHTML = `<section class="max-w-3xl mx-auto px-4 py-10">
    <h1 class="text-3xl font-bold">Open a dispute</h1>
    <p class="text-black/60 mt-1">Three live transactions, each approved in your wallet: create the escrow, fund it, then open the dispute. Live epoch ${fmt(epoch)}.</p>
    ${liveNote(`Everything here is real. The escrow is created on mainnet, funded from your wallet, and the dispute opens on the court. Nothing is a demo.`)}
    <div class="card bg-base-100 shadow-sm border border-black/10 mt-4"><div class="card-body">
      <h3 class="card-title text-base">Resume an escrow</h3>
      <p class="text-sm text-black/60">Created an escrow and lost the page? Paste its escrow address (component_…) or the transaction hash from the creation, and the page picks the flow up at the right step.</p>
      <div class="form-control mt-2">
        <input id="resumeInput" class="input input-bordered font-mono text-xs" placeholder="component_… or transaction hash">
      </div>
      <p class="text-xs text-black/60 mt-1">${esc(RESUME_TX_NOTE)}</p>
      <p id="resumeStatus" class="text-sm mt-2 hidden"></p>
      <button id="resumeBtn" class="btn btn-outline btn-sm mt-2">Resume</button>
    </div></div>
    ${!flow.escrow && flow.createTx ? `
    <div class="card bg-base-100 shadow-sm border border-black/10 mt-4"><div class="card-body">
      <h3 class="card-title text-base">Escrow creation was submitted</h3>
      <p class="text-sm">The escrow may have been created, but the site did not get its address back. Transaction <span class="font-mono text-xs break-all">${esc(flow.createTx)}</span>.</p>
      <p class="text-sm mt-1">Check the transaction to pick the escrow up. This works while the indexer still holds the result; for an older transaction, paste the escrow address in "Resume an escrow" above instead.</p>
      <p id="pendingTxStatus" class="text-sm mt-2 hidden"></p>
      <div class="card-actions mt-2"><button id="checkPendingTxBtn" class="btn btn-outline btn-sm">Check the transaction</button></div>
    </div></div>` : ""}
    <div id="openStatus" class="alert alert-info shadow-sm hidden mt-4"><span></span></div>
    <div class="card bg-base-100 shadow-sm border border-black/10 mt-4"><div class="card-body">
      <h3 class="card-title text-base">Step 1 · Create the escrow</h3>
      ${flow.escrow ? `<p class="text-sm">Escrow created: <span class="font-mono text-xs break-all">${esc(flow.escrow)}</span>${flow.createTx ? ` · transaction ${esc(shortTx(flow.createTx))}` : ""}</p>
      ${liveRecord ? `<p class="text-sm mt-1">${liveRecord.isFunded ? `Funded: ${fmt(liveRecord.funded)} of ${fmt(liveRecord.total)} µTari, read live from the chain.` : `Not funded yet: ${fmt(liveRecord.remaining)} of ${fmt(liveRecord.total)} µTari still to go, read live from the chain.`}${liveRecord.disputeId !== null && liveRecord.disputeId !== undefined ? ` Dispute #${fmt(liveRecord.disputeId)} is already open on this escrow.` : ""}</p>` : liveFailed ? `<p class="text-sm mt-1 text-black/60">${esc(liveFailed)}</p>` : ""}
      ${deadlinePassed ? `<p class="text-sm mt-1">The deadline epoch has passed, so this escrow can no longer be funded. Start over below to create a new one.</p>` : ""}` : `
      <div class="form-control mt-2">
        <label class="label"><span class="label-text">Escrow type</span></label>
        <select id="escrowTypeSel" class="select select-bordered">
          <option value="payment">Payment escrow · one amount, pay or refund</option>
          <option value="milestone">Milestone escrow · several amounts, released one by one</option>
        </select>
      </div>
      <div class="form-control mt-2">
        <label class="label"><span class="label-text">Payee's Tari address (otl_…)</span></label>
        <input id="payeeInput" class="input input-bordered" placeholder="otl_1…">
      </div>
      <div class="form-control mt-2">
        <label class="label"><span class="label-text" id="amountLabel">Amount in micro-Tari</span></label>
        <input id="amountInput" class="input input-bordered" type="number" min="1" placeholder="500000">
        <label class="label"><span class="label-text-alt" id="amountHint">One amount for a payment escrow. For milestones, comma-separated amounts, one per milestone.</span></label>
      </div>
      <div class="form-control mt-2">
        <label class="label"><span class="label-text">Deadline epoch</span></label>
        <input id="deadlineInput" class="input input-bordered" type="number" min="1" value="${epoch ? defaultDeadlineEpoch(epoch) : ""}" placeholder="epoch, about 20 minutes each">
        <label class="label"><span class="label-text-alt">${DEADLINE_HINT}</span></label>
      </div>
      <button id="createEscrowBtn" class="btn btn-primary btn-sm mt-3">Create escrow</button>`}
    </div></div>
    <div class="card bg-base-100 shadow-sm border border-black/10 mt-4"><div class="card-body">
      <h3 class="card-title text-base">Step 2 · Fund the escrow</h3>
      ${!flow.escrow ? `<p class="text-sm text-black/60">Create the escrow first.</p>` : isFunded ? `<p class="text-sm">Funded: ${liveRecord ? `${fmt(liveRecord.funded)} of ${fmt(liveRecord.total)} µTari, read live from the chain.` : flow.fundTx ? `transaction ${esc(shortTx(flow.fundTx))}.` : "checked live earlier."}</p>` : `
      <p class="text-sm">Fund <b id="fundAmountLabel">${amountToFund ? fmt(amountToFund) : ""} µTari</b> into the escrow from your wallet. When your private balance covers it, the funds move privately; otherwise they move from your public balance. The fee is paid from your public balance either way.</p>
      <button id="fundEscrowBtn" class="btn btn-primary btn-sm mt-3">Fund the escrow</button>`}
    </div></div>
    <div class="card bg-base-100 shadow-sm border border-black/10 mt-4"><div class="card-body">
      <h3 class="card-title text-base">Step 3 · Open the dispute</h3>
      ${!flow.escrow ? `<p class="text-sm text-black/60">Create and fund the escrow first.</p>` : !isFunded ? `<p class="text-sm text-black/60">Fund the escrow first.</p>` : disputeId !== undefined && disputeId !== null ? `
      <p class="text-sm">Dispute #${fmt(disputeId)} is open on the court.</p>
      <div class="card-actions mt-2"><a href="#/dispute/${disputeId}" class="btn btn-primary btn-sm">Go to dispute #${fmt(disputeId)}</a></div>` : `
      <div class="form-control mt-2">
        <label class="label"><span class="label-text">Draw delay (epochs after opening)</span></label>
        <input id="drawDelayInput" class="input input-bordered" type="number" min="1" value="${DEFAULT_DRAW_DELAY}">
        <label class="label"><span class="label-text-alt">The jury is drawn this many epochs after the dispute opens. 1 is the fastest.</span></label>
      </div>
      <button id="openDisputeBtn" class="btn btn-primary btn-sm mt-3">Open the dispute</button>`}
    </div></div>
    <div class="mt-4 flex gap-2">
      <a href="#/app" class="btn btn-outline btn-sm">Back to disputes</a>
      ${flow.escrow || flow.createTx || flow.disputeId !== undefined ? `<button id="openStartOverBtn" class="btn btn-ghost btn-sm">Start over</button>` : ""}
    </div>
  </section>`;
  wireOpen();
}

function wireOpen() {
  const statusEl = document.getElementById("openStatus");
  const flow = loadOpenFlow();
  // The indexer functions the resume lookup reads live from. The
  // court list is read fresh for the dispute check; a failure
  // there only means an already-open dispute shows up after the
  // next refresh instead of now.
  const resumeDeps = async () => {
    let disputes = court ? court.disputes : [];
    try {
      disputes = (await fetchCourtState()).disputes;
    } catch {
      // Keep the list already loaded.
    }
    return {
      fetchEscrowState: fetchEscrowCached,
      fetchCourtState,
      fetchTxResult,
      decodeExecutionResult,
      disputes,
    };
  };
  const resumeBtn = document.getElementById("resumeBtn");
  if (resumeBtn) {
    resumeBtn.addEventListener("click", async () => {
      const input = document.getElementById("resumeInput");
      const status = document.getElementById("resumeStatus");
      const value = input ? input.value.trim() : "";
      if (!value) {
        if (status) {
          status.classList.remove("hidden");
          status.textContent = "Paste an escrow address or a transaction hash first.";
        }
        return;
      }
      resumeBtn.disabled = true;
      if (status) {
        status.classList.remove("hidden");
        status.textContent = "Checking the live record…";
      }
      try {
        const record = await resolveResumeInput(value, await resumeDeps());
        saveOpenFlow(flowFromResume(record, loadOpenFlow()));
        route();
      } catch (error) {
        if (status) {
          status.classList.remove("hidden");
          status.textContent = error.message || String(error);
        }
      } finally {
        resumeBtn.disabled = false;
      }
    });
  }
  const checkPendingBtn = document.getElementById("checkPendingTxBtn");
  if (checkPendingBtn) {
    checkPendingBtn.addEventListener("click", async () => {
      const status = document.getElementById("pendingTxStatus");
      const txId = flow.createTx;
      if (!txId) return;
      checkPendingBtn.disabled = true;
      if (status) {
        status.classList.remove("hidden");
        status.textContent = "Checking the transaction…";
      }
      try {
        const record = await resolveTxHash(txId, await resumeDeps());
        saveOpenFlow(flowFromResume(record, loadOpenFlow()));
        route();
      } catch (error) {
        if (status) {
          status.classList.remove("hidden");
          status.textContent = error.message || String(error);
        }
      } finally {
        checkPendingBtn.disabled = false;
      }
    });
  }
  const typeSel = document.getElementById("escrowTypeSel");
  if (typeSel) {
    typeSel.addEventListener("change", () => {
      const label = document.getElementById("amountLabel");
      const hint = document.getElementById("amountHint");
      if (typeSel.value === "milestone") {
        if (label) label.textContent = "Milestone amounts in micro-Tari";
        if (hint) hint.textContent = "Comma-separated amounts, one per milestone, for example 200000, 300000.";
      } else {
        if (label) label.textContent = "Amount in micro-Tari";
        if (hint) hint.textContent = "One amount for a payment escrow. For milestones, comma-separated amounts, one per milestone.";
      }
    });
  }
  const createBtn = document.getElementById("createEscrowBtn");
  if (createBtn) {
    createBtn.addEventListener("click", async () => {
      if (!walletReady()) return;
      const payeeAddr = document.getElementById("payeeInput").value.trim();
      let payeeKey;
      try {
        payeeKey = ownerKeyOf(payeeAddr);
      } catch {
        statusEl.classList.remove("hidden");
        statusEl.innerHTML = "That is not a valid Tari address. Paste the payee's otl_ address from their wallet.";
        return;
      }
      if (payeeKey === wallet.ownerKey) {
        statusEl.classList.remove("hidden");
        statusEl.innerHTML = "The payee cannot be you. The escrow needs a different payee.";
        return;
      }
      const type = document.getElementById("escrowTypeSel").value;
      const deadline = Number(document.getElementById("deadlineInput").value);
      if (!Number.isSafeInteger(deadline) || deadline <= (epoch ?? 0)) {
        statusEl.classList.remove("hidden");
        statusEl.innerHTML = `The deadline epoch must be after the current epoch (${fmt(epoch)}).`;
        return;
      }
      let amount = null;
      let milestones = null;
      const amountRaw = document.getElementById("amountInput").value.trim();
      if (type === "payment") {
        amount = Number(amountRaw);
        if (!Number.isSafeInteger(amount) || amount <= 0) {
          statusEl.classList.remove("hidden");
          statusEl.innerHTML = "Enter an amount in micro-Tari, a whole number above 0.";
          return;
        }
      } else {
        milestones = amountRaw.split(",").map((s) => Number(s.trim())).filter((n) => Number.isSafeInteger(n) && n > 0);
        if (milestones.length === 0) {
          statusEl.classList.remove("hidden");
          statusEl.innerHTML = "Enter milestone amounts in micro-Tari, comma-separated, each a whole number above 0.";
          return;
        }
        amount = milestones.reduce((a, b) => a + b, 0);
      }
      createBtn.disabled = true;
      try {
        const instructions = type === "payment"
          ? createPaymentEscrowInstructions(COURT_COMPONENT, payeeKey, amount, deadline)
          : createMilestoneEscrowInstructions(COURT_COMPONENT, payeeKey, milestones, deadline);
        const { transactionId, finalized, declined, trackingInterrupted, failed } = await runTx(instructionsOp(instructions), statusEl, "Create escrow");
        if (declined) return;
        // Tracking interrupted means the escrow may have been created
        // but its address cannot be read yet. Keep the transaction
        // hash: the recovery card on this page picks the escrow up
        // from it once the indexer holds the result.
        if (trackingInterrupted) {
          saveOpenFlow({ ...loadOpenFlow(), createTx: transactionId });
          route();
          return;
        }
        // A real failure is already shown in the result modal; there
        // is no escrow address to read from the result.
        if (failed) return;
        const created = decodeExecutionResult(finalized.execution_result);
        if (typeof created !== "string" || !created.startsWith("component_")) {
          // The escrow was created but its address could not be read
          // from the result. Keep the transaction hash the same way:
          // the recovery card picks it up from the indexer.
          saveOpenFlow({ ...loadOpenFlow(), createTx: transactionId });
          route();
          return;
        }
        saveOpenFlow({ ...loadOpenFlow(), escrow: created, createTx: transactionId, amount, type, deadline });
        route();
      } finally {
        createBtn.disabled = false;
      }
    });
  }
  const fundBtn = document.getElementById("fundEscrowBtn");
  if (fundBtn) {
    fundBtn.addEventListener("click", async () => {
      if (!walletReady()) return;
      fundBtn.disabled = true;
      try {
        const operation = bucketOperation("fund", { amount: flow.amount, escrow: flow.escrow });
        const { declined, trackingInterrupted, transactionId, failed } = await runTx(operation, statusEl, "Fund escrow");
        if (declined) return;
        // A real failure is already shown in the result modal; do
        // not record a funding transaction that never landed.
        if (failed) return;
        // Tracking interrupted: the funding may still land, but it
        // is not recorded as funded. The page re-reads the live
        // funding state instead, so it never claims funded on a
        // guess. Keep the submitted message visible instead of
        // routing away from it.
        if (trackingInterrupted) return;
        saveOpenFlow({ ...loadOpenFlow(), fundTx: transactionId });
        route();
      } catch (error) {
        statusEl.classList.remove("hidden");
        statusEl.innerHTML = esc(error.message || error);
      } finally {
        fundBtn.disabled = false;
      }
    });
  }
  const openBtn = document.getElementById("openDisputeBtn");
  if (openBtn) {
    openBtn.addEventListener("click", async () => {
      if (!walletReady()) return;
      const drawDelay = Number(document.getElementById("drawDelayInput").value);
      if (!Number.isSafeInteger(drawDelay) || drawDelay < 1) {
        statusEl.classList.remove("hidden");
        statusEl.innerHTML = "The draw delay must be a whole number of epochs, 1 or more.";
        return;
      }
      openBtn.disabled = true;
      try {
        const { transactionId, finalized, declined, trackingInterrupted, failed } = await runTx(instructionsOp(openDisputeInstructions(flow.escrow, drawDelay)), statusEl, "Open dispute");
        if (declined) return;
        // Tracking interrupted means the dispute may have opened but
        // its id cannot be read yet. The status already shows the
        // transaction hash; stay on the page with it.
        if (trackingInterrupted) return;
        // A real failure is already shown in the result modal; there
        // is no dispute id to read from the result.
        if (failed) return;
        const disputeId = decodeExecutionResult(finalized.execution_result);
        if (typeof disputeId !== "number" && typeof disputeId !== "bigint") {
          throw new Error(`the dispute opened (transaction ${shortTx(transactionId)}) but its id could not be read from the result; check the court on the disputes page`);
        }
        // The done modal is open; point its follow-up at the new dispute.
        setTxResultFollowUp(document, `Go to dispute #${Number(disputeId)}`, `#/dispute/${Number(disputeId)}`);
        saveOpenFlow({ ...loadOpenFlow(), disputeId: Number(disputeId), disputeTx: transactionId });
        route();
      } finally {
        openBtn.disabled = false;
      }
    });
  }
  const startOverBtn = document.getElementById("openStartOverBtn");
  if (startOverBtn) {
    startOverBtn.addEventListener("click", () => {
      saveOpenFlow({});
      route();
    });
  }
}

// ----- become a juror -----

function renderJuror() {
  if (liveError || !court) {
    page.innerHTML = `<section class="max-w-3xl mx-auto px-4 py-10">
      <h1 class="text-3xl font-bold">Become a juror</h1>
      ${errorNote(`Live data unavailable right now: ${esc(liveError || "the court has no jurors yet")}. The court is on Tari mainnet; this page could not reach the indexer, so nothing is shown rather than stale values.`)}
      <button data-retry-live class="btn btn-primary btn-sm mt-4">Try again</button>
    </section>`;
    return;
  }
  const myJuror = wallet ? court.jurors.find((j) => j.key === wallet.ownerKey) : null;
  page.innerHTML = `<section class="max-w-3xl mx-auto px-4 py-10">
    <h1 class="text-3xl font-bold">Become a juror</h1>
    <p class="text-black/60 mt-1">Jurors put up a bond, vote on disputes, and earn a fee on every ruling. ${court.jurors.length} juror${court.jurors.length === 1 ? " is" : "s are"} registered. Live epoch ${fmt(epoch)}.</p>
    ${liveNote(`The bond is ${fmt(BOND_FLOOR)} µTari, the fee is ${fmt(JUROR_FEE)} µTari per ruling, and a panel is ${PANEL_SIZE} jurors. The bond sits in the court's bond vault and is returned when you stop being a juror; a juror who fails to vote loses ${fmt(5000)} µTari of it.`)}
    <div id="jurorStatus" class="alert alert-info shadow-sm hidden mt-4"><span></span></div>
    <div class="card bg-base-100 shadow-sm border border-black/10 mt-4"><div class="card-body">
      <h3 class="card-title text-base">Your standing</h3>
      ${!wallet ? `<p class="text-sm">Connect your Sapient wallet to see whether you are a juror. Registering puts up a ${fmt(BOND_FLOOR)} µTari bond from your wallet.</p>
      <div class="card-actions mt-2"><button id="registerJurorBtn" class="btn btn-primary btn-sm">Register as a juror · ${fmt(BOND_FLOOR)} µTari bond</button><button id="jurorConnectBtn" class="btn btn-outline btn-sm">Connect wallet</button></div>`
      : myJuror ? `<p class="text-sm">You are a juror. Your bond is ${fmt(myJuror.bond)} µTari.</p>
      <p class="text-sm text-black/60 mt-2">When a dispute you are drawn for reaches its draw epoch, your vote is due: commit by the commit deadline, reveal at the reveal epoch.</p>`
      : `<p class="text-sm">You are not a juror yet. Registering puts up a ${fmt(BOND_FLOOR)} µTari bond from your wallet${tariBalance ? ` (you hold ${fmt(tariBalance.confidentialAmount)} µTari privately and ${fmt(tariBalance.amount)} µTari publicly)` : ""}.</p>
      <div class="card-actions mt-2"><button id="registerJurorBtn" class="btn btn-primary btn-sm">Register as a juror · ${fmt(BOND_FLOOR)} µTari bond</button></div>`}
    </div></div>
    <div class="card bg-base-100 shadow-sm border border-black/10 mt-4"><div class="card-body">
      <h3 class="card-title text-base">Registered jurors · ${court.jurors.length}</h3>
      ${court.jurors.length === 0 ? `<p class="text-sm text-black/60">No jurors yet. The first juror to register starts the pool.</p>` : `<ul class="mt-2 space-y-1">${court.jurors.map((j) => `<li class="font-mono text-xs break-all">${esc(j.key)} ${wallet && j.key === wallet.ownerKey ? `<span class="badge badge-primary">you</span>` : ""} <span class="text-black/60">${fmt(j.bond)} µTari bond</span></li>`).join("")}</ul>`}
    </div></div>
    <p class="mt-6"><a href="#/app" class="btn btn-outline btn-sm">Back to disputes</a></p>
  </section>`;
  const connectBtn = document.getElementById("jurorConnectBtn");
  if (connectBtn) connectBtn.addEventListener("click", async () => {
    await connect();
    route();
  });
  const registerBtn = document.getElementById("registerJurorBtn");
  if (registerBtn) {
    registerBtn.addEventListener("click", async () => {
      if (!walletReady()) return;
      const statusEl = document.getElementById("jurorStatus");
      registerBtn.disabled = true;
      try {
        const operation = bucketOperation("register_juror", { amount: BOND_FLOOR });
        const { declined, trackingInterrupted, failed } = await runTx(operation, statusEl, "Register juror");
        if (!declined && !trackingInterrupted && !failed) route();
      } catch (error) {
        statusEl.classList.remove("hidden");
        statusEl.innerHTML = esc(error.message || error);
      } finally {
        registerBtn.disabled = false;
      }
    });
  }
}

// ----- router -----

function route() {
  const hash = location.hash || "#/";
  const [_, routeName, param] = hash.split("/");
  // The footer lives on the landing page only. The main app pages
  // (disputes, dispute detail, open a dispute, become a juror)
  // run without it.
  const footer = document.getElementById("siteFooter");
  if (footer) footer.classList.toggle("hidden", !isLandingRoute(hash));
  // The mobile menu closes on every navigation.
  const navMenu = document.getElementById("navMenu");
  const navToggle = document.querySelector(".nav-toggle");
  if (navMenu) navMenu.classList.remove("open");
  if (navToggle) {
    navToggle.setAttribute("aria-expanded", "false");
    navToggle.setAttribute("aria-label", "Open menu");
  }
  window.scrollTo(0, 0);
  if (routeName === "app") {
    renderApp();
    return;
  }
  if (routeName === "dispute" && param !== undefined) {
    const id = Number(param);
    if (Number.isSafeInteger(id) && id >= 0) {
      renderDispute(id);
      return;
    }
  }
  if (routeName === "live") {
    location.hash = "#/dispute/0";
    return;
  }
  if (routeName === "open") {
    renderOpen();
    return;
  }
  if (routeName === "juror") {
    renderJuror();
    return;
  }
  page.innerHTML = HOME_HTML;
  populateHomeLive();
}

// ----- init -----

async function init() {
  // Mobile menu: the hamburger opens and closes it, and tapping a
  // link inside it closes it again.
  const navToggle = document.querySelector(".nav-toggle");
  const navMenu = document.getElementById("navMenu");
  if (navToggle && navMenu) {
    navToggle.addEventListener("click", () => {
      const open = navMenu.classList.toggle("open");
      navToggle.setAttribute("aria-expanded", open ? "true" : "false");
      navToggle.setAttribute("aria-label", open ? "Close menu" : "Open menu");
    });
    navMenu.querySelectorAll("a").forEach((a) =>
      a.addEventListener("click", () => {
        navMenu.classList.remove("open");
        navToggle.setAttribute("aria-expanded", "false");
        navToggle.setAttribute("aria-label", "Open menu");
      }),
    );
  }
  // Connect-wallet modal: the Connect button starts the connection
  // and closes the modal once the wallet is connected.
  const gateModal = document.getElementById("walletGateModal");
  const gateConnectBtn = document.getElementById("walletGateConnectBtn");
  if (gateConnectBtn) {
    gateConnectBtn.addEventListener("click", async () => {
      const ok = await connect();
      if (ok && gateModal) gateModal.close();
    });
  }
  const gateCloseBtn = document.getElementById("walletGateCloseBtn");
  if (gateCloseBtn) {
    gateCloseBtn.addEventListener("click", () => {
      if (gateModal) gateModal.close();
    });
  }
  const walletBtn = document.getElementById("walletBtn");
  if (walletBtn) {
    walletBtn.addEventListener("click", async () => {
      if (wallet) {
        await disconnect();
        route();
        return;
      }
      const ok = await connect();
      if (ok) route();
    });
  }
  const disconnectBtn = document.getElementById("disconnectBtn");
  if (disconnectBtn) {
    disconnectBtn.addEventListener("click", async () => {
      await disconnect();
      route();
    });
  }
  // Transaction result modal: the Close button dismisses it. The
  // progress modal has no close button and ignores Escape, so the
  // user always sees what the transaction is doing until it
  // resolves; declining in the wallet is how an approval is
  // cancelled.
  const txResultCloseBtn = document.getElementById("txResultCloseBtn");
  if (txResultCloseBtn) {
    txResultCloseBtn.addEventListener("click", () => closeTxResult(document));
  }
  const txProgressModal = document.getElementById("txProgressModal");
  if (txProgressModal) {
    txProgressModal.addEventListener("cancel", (event) => event.preventDefault());
  }
  // Live-read retry: every error state shows a "Try again" button.
  // One delegated listener covers them all, including buttons
  // rendered after this runs.
  document.addEventListener("click", async (event) => {
    const retry = event.target && event.target.closest ? event.target.closest("[data-retry-live]") : null;
    if (!retry) return;
    retry.disabled = true;
    await refreshLive();
    route();
  });
  // A refresh never disconnects the wallet: restore the previous
  // connection silently before the first render.
  await restore();
  renderWalletButton();
  await refreshLive();
  route();
  window.addEventListener("hashchange", route);
}

init();
