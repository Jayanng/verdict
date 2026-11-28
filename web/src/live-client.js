// Verdict live client: the public indexer and the Sapient wallet.
//
// Browser-only: fetch for the indexer, window.tari for the wallet.
// The pure builders live in src/live.js, the state decoders in
// src/state.js, the address decoding in src/address.js. This module
// wires them to the network and the wallet.
//
// Reads go straight from the browser to the public mainnet indexer,
// https://indexer-a.ootle.tari.com. No backend, no daemon, no reliance
// on our own wallet. Writes go through the user's own Sapient wallet
// via the transaction-request trio: create, poll until approved, then
// submit, then track the transaction to finalization on the indexer.

import {
  COURT_COMPONENT,
  MILESTONE_ESCROW_TEMPLATE,
  PAYMENT_ESCROW_TEMPLATE,
  INDEXER_URL,
} from "./live.js";
import { decodeCourtState, decodeEscrowState, decodeCbor, base64ToBytes } from "./state.js";
import { ownerKeyOf } from "./address.js";

export const INDEXER = INDEXER_URL;
export const MAINNET = "mainnet";

// Polling waits, kept at their minimum: the user waits on mainnet,
// never on the app. Finalization is checked every 2 seconds for up
// to 180 tries, the same 6 minute window as before but noticed up to
// 3 seconds sooner per check. The wallet approval check runs every
// second. Retry backoff after a failed read starts at 1 second.
export const FINALIZE_POLL_DELAY_MS = 2000;
export const FINALIZE_POLL_TRIES = 180;
export const APPROVAL_POLL_DELAY_MS = 1000;
export const FETCH_RETRY_DELAY_MS = 1000;

// ----- indexer reads -----

// A fetch failure that says nothing about the transaction itself: the
// request was aborted (a timeout), the network dropped, or the
// indexer answered 5xx. These are worth retrying. A 4xx, a refused
// call, or a decoded answer is not transient.
function isTransientFetchError(error) {
  if (!error) return false;
  if (error.transient === true) return true;
  if (error.name === "AbortError") return true;
  if (error instanceof TypeError) return true;
  if (typeof error.status === "number" && error.status >= 500) return true;
  return false;
}

async function fetchJson(url, { timeoutMs = 20000, retries = 0, retryDelayMs = FETCH_RETRY_DELAY_MS } = {}) {
  let attempt = 0;
  for (;;) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, { signal: controller.signal });
      if (!res.ok) {
        const text = await res.text().catch(() => "");
        const error = new Error(`indexer ${res.status} on ${url}: ${text.slice(0, 200)}`);
        error.status = res.status;
        if (res.status >= 500) error.transient = true;
        throw error;
      }
      return await res.json();
    } catch (error) {
      if (attempt < retries && isTransientFetchError(error)) {
        attempt += 1;
        await sleep(retryDelayMs * 2 ** (attempt - 1));
        continue;
      }
      if (error && error.name === "AbortError") {
        // Never let the raw AbortError escape: in Chromium it reads
        // "signal is aborted without reason", which says nothing.
        // Name the timeout and the URL instead.
        const wrapped = new Error(`indexer request timed out after ${timeoutMs}ms: ${url}`);
        wrapped.transient = true;
        throw wrapped;
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }
}

// The live epoch, from GET /network. The response carries `epoch`.
export async function fetchEpoch(indexer = INDEXER) {
  const data = await fetchJson(`${indexer}/network`);
  if (typeof data.epoch !== "number") {
    throw new Error("indexer network response has no epoch");
  }
  return data.epoch;
}

// The live court state, decoded from the component's base64 CBOR.
export async function fetchCourtState(indexer = INDEXER) {
  const data = await fetchJson(`${indexer}/substates/${COURT_COMPONENT}`);
  const b64 = data?.state?.up?.substate;
  if (typeof b64 !== "string") {
    throw new Error("indexer substate response has no live court state");
  }
  return decodeCourtState(b64);
}

// The live state of one escrow component, decoded from base64 CBOR.
// The kind (payment or milestone) comes from the template in the header.
export async function fetchEscrowState(component, indexer = INDEXER) {
  const data = await fetchJson(`${indexer}/substates/${component}`);
  const b64 = data?.state?.up?.substate;
  if (typeof b64 !== "string") {
    throw new Error(`indexer substate response has no live state for ${component}`);
  }
  const milestone = MILESTONE_ESCROW_TEMPLATE.slice("template_".length);
  const payment = PAYMENT_ESCROW_TEMPLATE.slice("template_".length);
  return decodeEscrowState(b64, milestone, payment);
}

// The result of one transaction, from GET /transactions/{id}/result.
// Returns "Pending", {Finalized: {...}}, or {Rejected: {...}}, or null
// when the indexer has not seen the transaction yet. A slow indexer
// read is retried a few times with backoff: the transaction is already
// submitted, so a timed-out read is not a failure.
export async function fetchTxResult(txId, indexer = INDEXER, { timeoutMs = 30000, retries = 3, retryDelayMs = 1000 } = {}) {
  try {
    return await fetchJson(`${indexer}/transactions/${txId}/result`, { timeoutMs, retries, retryDelayMs });
  } catch (error) {
    if (/indexer 404/.test(error.message)) return null;
    throw error;
  }
}

// Decode an execution_result (base64 CBOR) into a plain value: the
// return value of a call, such as a dispute id or a new component
// address. Returns null when there is no result.
export function decodeExecutionResult(b64) {
  if (typeof b64 !== "string" || b64.length === 0) return null;
  const value = decodeCbor(base64ToBytes(b64));
  if (value && typeof value === "object" && "tag" in value) {
    if (value.tag === 128 && value.value instanceof Uint8Array) {
      return `component_${Array.from(value.value, (b) => b.toString(16).padStart(2, "0")).join("")}`;
    }
    if (value.tag === 132 && value.value instanceof Uint8Array) {
      return `vault_${Array.from(value.value, (b) => b.toString(16).padStart(2, "0")).join("")}`;
    }
    return value.value;
  }
  if (value instanceof Uint8Array) {
    return Array.from(value, (b) => b.toString(16).padStart(2, "0")).join("");
  }
  return value;
}

// Wait for a transaction to finalize on the indexer. Returns the
// Finalized block. Throws on a rejection or when the call itself is
// refused on chain. A slow indexer read is NOT a failure: a fetch
// that aborts or times out is retried, and a poll that cannot reach
// the indexer is skipped with a status note while polling continues.
// When the polls run out without a final answer, throws an error
// with code TRACKING_INTERRUPTED carrying the transaction id: the
// transaction was submitted and may still land, and that is never
// reported as a failure.
export async function waitFinalized(txId, { onStatus = null, tries = FINALIZE_POLL_TRIES, delayMs = FINALIZE_POLL_DELAY_MS, indexer = INDEXER, fetchTimeoutMs = 30000, fetchRetries = 3 } = {}) {
  for (let i = 0; i < tries; i += 1) {
    let res;
    try {
      res = await fetchTxResult(txId, indexer, { timeoutMs: fetchTimeoutMs, retries: fetchRetries });
    } catch (error) {
      if (isTransientFetchError(error)) {
        // The hash stays in the status: when the indexer is slow is
        // exactly when the user needs it to verify independently.
        if (onStatus) onStatus(`the indexer is slow, still waiting for finalization. Transaction ${txId}`);
        await sleep(delayMs);
        continue;
      }
      throw error;
    }
    if (res && typeof res === "object") {
      if (res.Finalized) {
        const decision = res.Finalized.final_decision;
        if (decision === "Commit") return res.Finalized;
        const detail = res.Finalized.abort_details
          ? JSON.stringify(res.Finalized.abort_details).slice(0, 400)
          : "the call was refused on chain";
        throw new Error(`transaction aborted on chain: ${detail}`);
      }
      if (res.Rejected) {
        const detail = res.Rejected.details
          ? JSON.stringify(res.Rejected.details).slice(0, 400)
          : "the transaction was rejected";
        throw new Error(`transaction rejected: ${detail}`);
      }
    }
    if (onStatus) onStatus(i === 0 ? "submitted, waiting for finalization" : `waiting for finalization, check ${i + 1}`);
    await sleep(delayMs);
  }
  const error = new Error(`submitted, the chain has not confirmed it yet. Transaction ${txId} may still land; check the transaction id on the indexer.`);
  error.code = "TRACKING_INTERRUPTED";
  error.transactionId = txId;
  throw error;
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ----- wallet -----

export function tariProvider() {
  if (typeof window === "undefined") return null;
  // The Universe stub, when present, is the provider to use; otherwise
  // the extension's own provider.
  if (window.tariProviders && typeof window.tariProviders === "object") {
    const first = Object.values(window.tariProviders)[0];
    if (first) return first;
  }
  return window.tari || null;
}

export function walletAvailable() {
  const provider = tariProvider();
  return Boolean(provider && provider.isAvailable !== false);
}

// Wait briefly for the wallet provider to be injected (the extension
// injects at document_start, the connector on script load).
export async function waitForProvider({ timeoutMs = 4000 } = {}) {
  const existing = tariProvider();
  if (existing && existing.isAvailable !== false) return existing;
  return new Promise((resolve) => {
    const done = () => {
      const provider = tariProvider();
      resolve(provider && provider.isAvailable !== false ? provider : null);
    };
    const timer = setTimeout(done, timeoutMs);
    window.addEventListener(
      "tari#initialized",
      () => {
        clearTimeout(timer);
        done();
      },
      { once: true },
    );
  });
}

// Connect the user's wallet. Prefers the TariConnect picker when it
// loaded (extension, Sapient for Android, Tari Universe); falls back
// to the extension provider directly. Returns the connection:
// {provider, wallet, accounts, network, walletAddress, ownerKey}.
export async function connectWallet() {
  if (typeof window !== "undefined" && window.TariConnect) {
    const result = await window.TariConnect.open({ theme: "dark" });
    const provider = result.provider;
    const accounts = result.accounts || [];
    return finishConnect(provider, accounts, result.wallet || "sapient");
  }
  const provider = await waitForProvider();
  if (!provider) {
    throw new Error("no-wallet");
  }
  const accounts = await provider.request({ method: "tari_requestAccounts" });
  return finishConnect(provider, accounts, "sapient-extension");
}

// Reconnect silently to a wallet the user already authorized, without
// opening the picker or popping anything up. Reads the authorized
// accounts with tari_getAccounts, which never prompts; when the site
// is not authorized it returns no accounts. Returns the same
// connection shape as connectWallet, or null when there is nothing
// to restore (no provider, no accounts, locked wallet).
export async function restoreWallet({ timeoutMs = 4000 } = {}) {
  const provider = await waitForProvider({ timeoutMs });
  if (!provider) return null;
  let accounts;
  try {
    accounts = await provider.request({ method: "tari_getAccounts" });
  } catch {
    return null;
  }
  if (!Array.isArray(accounts) || accounts.length === 0) return null;
  try {
    return await finishConnect(provider, accounts, "sapient-extension");
  } catch {
    return null;
  }
}

async function finishConnect(provider, accounts, wallet) {
  if (!Array.isArray(accounts) || accounts.length === 0) {
    throw new Error("the wallet returned no accounts");
  }
  const network = await provider.request({ method: "tari_getNetwork" });
  const walletAddress = await provider.request({ method: "tari_getWalletAddress" });
  return {
    provider,
    wallet,
    accounts,
    account: accounts[0],
    network,
    walletAddress,
    ownerKey: ownerKeyOf(walletAddress),
  };
}

export async function disconnectWallet() {
  if (typeof window !== "undefined" && window.TariConnect) {
    try {
      await window.TariConnect.disconnect();
    } catch {
      // The wallet may not support disconnect; the UI just forgets.
    }
  }
  const provider = tariProvider();
  if (provider) {
    try {
      await provider.request({ method: "tari_disconnect" });
    } catch {
      // Not all wallets implement disconnect.
    }
  }
}

// ----- balances and capabilities -----

export async function fetchCapabilities(provider) {
  try {
    return await provider.request({ method: "tari_getCapabilities" });
  } catch {
    return {};
  }
}

// The user's TARI balance, from tari_getBalances. Returns
// {resourceAddress, symbol, divisibility, amount, confidentialAmount}
// with amounts as decimal strings in raw micro-Tari, or null when the
// wallet reports no TARI balance.
export async function fetchTariBalance(provider) {
  const balances = await provider.request({ method: "tari_getBalances" });
  if (!Array.isArray(balances)) return null;
  const tari = balances.find(
    (b) => b && (b.symbol === "TARI" || b.symbol === "XTR" || b.name === "TARI"),
  );
  if (!tari) return null;
  return {
    resourceAddress: tari.resourceAddress,
    symbol: tari.symbol,
    divisibility: tari.divisibility,
    amount: String(tari.amount ?? "0"),
    confidentialAmount: String(tari.confidentialAmount ?? "0"),
  };
}

// Ask for private-balance view access (read-only, never authorizes a
// spend) so the private balance reads as a real number instead of "0".
// Returns true when granted.
export async function requestPrivateView(provider) {
  try {
    const res = await provider.request({ method: "tari_requestViewAccess" });
    return Boolean(res && res.granted);
  } catch {
    return false;
  }
}

// Which funding path covers an amount, from the live balances.
// "stealth" when the private balance covers it, "revealed" when the
// public balance does, null when neither does.
export function chooseFundingPath(balance, amount) {
  if (!balance) return null;
  const need = BigInt(amount);
  if (BigInt(balance.confidentialAmount || "0") >= need) return "stealth";
  if (BigInt(balance.amount || "0") >= need) return "revealed";
  return null;
}

// ----- transaction submission (the trio) -----

// Submit one transaction-request operation through the wallet:
// create, poll until the user approves or rejects, then submit.
// Returns the operation result, which carries transactionId.
// onStatus receives short progress strings for the UI.
export async function submitOperation(provider, operation, { onStatus = null } = {}) {
  const { requestId } = await provider.request({
    method: "tari_createTransactionRequest",
    params: operation,
  });
  if (onStatus) onStatus("waiting for approval in the wallet");
  let summary = null;
  for (let i = 0; i < 90; i += 1) {
    await sleep(APPROVAL_POLL_DELAY_MS);
    summary = await provider.request({
      method: "tari_getTransactionRequest",
      params: { requestId },
    });
    if (!summary || summary.status === "pending") {
      if (onStatus && i % 5 === 0) onStatus("still waiting for approval in the wallet");
      continue;
    }
    break;
  }
  if (!summary || summary.status === "pending") {
    throw new Error("approval timed out: the request is still open in the wallet, approve or reject it there");
  }
  if (summary.status === "rejected") {
    const error = new Error(summary.note || "rejected in the wallet");
    error.code = 4001;
    throw error;
  }
  if (summary.status === "failed") {
    throw new Error(summary.error || summary.note || "the wallet request failed");
  }
  if (summary.status !== "approved") {
    throw new Error(summary.note || `the wallet request ended as ${summary.status}`);
  }
  if (onStatus) onStatus("approved, submitting");
  const result = await provider.request({
    method: "tari_submitTransactionRequest",
    params: { requestId },
  });
  return result || {};
}

// Submit an operation and track it to finalization on the indexer.
// Returns {transactionId, finalized}. When finalization tracking is
// interrupted after the wallet returned a transaction id, returns
// {transactionId, finalized: null, trackingInterrupted: true} instead
// of throwing: the transaction was submitted and may still land, and
// that is never a failure. Throws with the chain's reason when the
// wallet rejects, the user declines, or the call aborts.
export async function submitAndFinalize(provider, operation, { onStatus = null, waitTries = FINALIZE_POLL_TRIES, waitDelayMs = FINALIZE_POLL_DELAY_MS, fetchTimeoutMs = 30000, fetchRetries = 3 } = {}) {
  const result = await submitOperation(provider, operation, { onStatus });
  const txId = result.transactionId || result.transaction_id || null;
  if (!txId) {
    throw new Error("the wallet submitted the transaction but returned no transaction id");
  }
  // The full hash goes in the status at once, before finalization,
  // so the user can always verify the transaction independently.
  if (onStatus) onStatus(`submitted ${txId}, waiting for finalization`);
  let finalized;
  try {
    finalized = await waitFinalized(txId, {
      onStatus,
      tries: waitTries,
      delayMs: waitDelayMs,
      fetchTimeoutMs,
      fetchRetries,
    });
  } catch (error) {
    if (error && error.code === "TRACKING_INTERRUPTED") {
      return { transactionId: txId, finalized: null, trackingInterrupted: true };
    }
    throw error;
  }
  return { transactionId: txId, finalized };
}

export function shortTx(txId) {
  if (typeof txId !== "string") return "";
  return txId.length > 12 ? `${txId.slice(0, 8)}...` : txId;
}

// ----- vote salts (browser storage) -----

const saltKey = (disputeId, jurorKey) => `verdict:salt:${disputeId}:${jurorKey}`;

export function saveVoteSalt(disputeId, jurorKey, vote, saltHex) {
  try {
    localStorage.setItem(saltKey(disputeId, jurorKey), JSON.stringify({ vote, salt: saltHex }));
  } catch {
    // Storage full or unavailable; the reveal step will ask for the salt.
  }
}

export function loadVoteSalt(disputeId, jurorKey) {
  try {
    const raw = localStorage.getItem(saltKey(disputeId, jurorKey));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (typeof parsed.salt !== "string" || typeof parsed.vote !== "number") return null;
    return parsed;
  } catch {
    return null;
  }
}

export function clearVoteSalt(disputeId, jurorKey) {
  try {
    localStorage.removeItem(saltKey(disputeId, jurorKey));
  } catch {
    // Nothing to clear.
  }
}
