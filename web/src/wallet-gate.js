// Wallet gate for the Verdict web app.
//
// No action in the main app may run without a connected wallet.
// Every action handler and the transaction runner call requireWallet
// first: when the wallet is connected it returns true and the action
// proceeds; when it is not, it shows the connect-wallet modal and
// returns false, and the action must stop there. Nothing reaches the
// transaction step without a wallet. Kept free of the DOM except for
// the show callback the app passes in, so the decision is testable
// in node.

// True when the action may proceed. Shows the modal and returns
// false when no wallet is connected.
export function requireWallet(wallet, showModal) {
  if (wallet) return true;
  if (typeof showModal === "function") showModal();
  return false;
}
