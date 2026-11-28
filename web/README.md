# Web app

Landing page and app for Verdict, the Ootle jury court. Static site, no build
step. Live at https://verdict-tari.vercel.app/. Everything on the page is
live: reads come from the public mainnet indexer, writes go through the
user's own Sapient wallet. There is no simulation, no sample data, and no
hardcoded dispute value anywhere. The wallet connection stays across
refreshes, and a Disconnect button sits next to the address.

## Run it

```sh
npm run serve   # serves web/ on http://localhost:8000
```

Open http://localhost:8000/index.html. Pages are hash routed: `#/` home,
`#/app` disputes, `#/dispute/0` dispute detail, `#/open` open a dispute,
`#/juror` become a juror. `#/live` redirects to `#/dispute/0`.

The home page's Dispute 0 record is populated from a live indexer read of
the court component. If the indexer cannot be reached, the page says so
plainly instead of showing stale values.

## What is built

- Home: the one-liner, the trust story, the live Dispute 0 record (ruling,
  amounts, timeline, and the first-dispute stat, all read from the court),
  How it works, and FAQ.
- Disputes: every dispute on the court, read live from the indexer, each row
  opening its detail page.
- Dispute detail: the live escrow state, the panel with commits and reveals,
  the evidence with per-item hash checks, the juror fee claims, the timing
  windows (draw, commit, reveal, settle) against the live epoch, and the
  actions the connected wallet can take right now: draw, reschedule,
  replace, commit and reveal a vote, settle, close with no ruling, open an
  appeal, claim a fee, post evidence, mark delivered, and release an escrow.
  The panel can be verified in the browser: it recomputes the panel from the
  live draw hash and the eligible pool and compares it to the panel on chain.
- Open a dispute: three live transactions, each approved in the wallet:
  create the escrow, fund it, open the dispute. The escrow component
  address and the dispute id come back from the transaction result, not from
  a form.
- Become a juror: the live juror list, the bond floor (30,000 micro-Tari),
  the fee (5,000 micro-Tari per ruling), and registration from the wallet.

## The live path

Reads go straight from the browser to the public mainnet indexer,
https://indexer-a.ootle.tari.com. The indexer returns component state as
base64 CBOR; `src/state.js` decodes it (serde tuple format, structs as
arrays in field order, enums as [variant index, ...]) and `src/app.js`
renders it. The live epoch comes from `GET /network`.

Writes go through the user's Sapient wallet via the transaction-request
trio: `tari_createTransactionRequest`, poll `tari_getTransactionRequest`
until the user approves, then `tari_submitTransactionRequest`. The UI tracks
each transaction to finalization on the indexer and shows the transaction
hash. The Sapient connector scripts load from universe.tari.mw
(`tari-connector.js` for `window.tari`, `tari-connect.js` for the
`window.TariConnect` picker); when neither is present the page shows the
install-Sapient prompt instead of pretending a wallet exists.

The instruction shapes are the proven ones from the mainnet run:
`transactions.submit_instruction` with CallFunction/CallMethod, args as
`{"Literal": "<CBOR hex>"}` or `{"Workspace": {"id": n}}`, u64 as a plain
CBOR uint, ComponentAddress as tag 128, ResourceAddress as tag 131, a raw
32-byte value as a byte string. Every component referenced is listed in the
transaction inputs. `src/cbor.js` encodes the args, `src/live.js` builds the
instructions.

Bucket-taking calls (register_juror, fund, open_appeal) take the private
path when the wallet's private balance covers the amount
(`withdrawStealthAndExecute`, the bucket revealed on workspace id 1) and the
revealed path when the public balance does (account `withdraw`, then
`PutLastInstructionOutputOnWorkspace` key 0, then the target call with a
workspace 0 arg). The path is chosen from the live balances; when neither
covers the amount the page says so with the actual balances. The fee always
comes from the revealed balance.

Vote salts are generated in the browser with `crypto.getRandomValues` at
commit time, kept in localStorage with the vote, and used at reveal time.
They are never shown as a secret to copy by hand. The commitment is
SHA-256(vote as little-endian u64, salt, dispute id as little-endian u64,
juror key), exactly as the template builds it.

Timing windows are read from the live epoch: draw only at epoch D, commit
valid up to D+1, reveal only at D+2, settle, replace, and close valid from
D+3. The dispute page shows the live epoch, which windows are open now, and
the next window by name. The escrow deadline defaults to the live epoch
plus 2 and the draw delay defaults to 1, the fastest the court allows.

## Files

- `src/verdict.js`: the shared rules, mirrored from
  `templates/verdict/src/lib.rs`. Pure logic, no DOM, no network.
- `src/cbor.js`: CBOR encoding for transaction arguments.
- `src/state.js`: CBOR decoding of indexer substates (court, payment and
  milestone escrows).
- `src/address.js`: bech32m decoding of otl_ addresses to owner keys.
- `src/live.js`: instruction builders, timing windows, vote commitments,
  and the live constants (templates, components, indexer URL, max fee).
- `src/live-client.js`: the indexer client and the Sapient wallet client
  (connect, balances, the transaction-request trio, finalization tracking,
  vote salt storage).
- `src/app.js`: the hash router and the pages.

## Tests

```sh
npm test   # node --test tests/verdict.test.js tests/live.test.js, 99 tests
```

`tests/verdict.test.js` checks the shared rules (panel derivation, vote
commitment bytes, the pure JavaScript SHA-256 against node:crypto vectors,
majority and split math, settlement amounts, the caller rule) and that the
live Dispute 0 fixture is internally consistent: the panel is really derived
from its draw hash, every commitment is really SHA-256 of vote, salt,
dispute, and juror (salts 0x51, 0x52, 0x53 from the live mainnet run), the
majority matches the recorded outcome, and the amounts conserve exactly.

`tests/live.test.js` checks the live path with no wallet: the CBOR vectors,
the instruction encoding (register_juror, fund, open_appeal, the stealth
follow-ups on workspace id 1, escrow creation, commit, reveal, settle,
claim, evidence), the vote commitment vector against the commitment on
chain, the timing windows at each epoch of Dispute 0, the indexer response
decoding from the real mainnet substates saved in `tests/fixtures/`, the
address decoding, the funding path choice, the silent wallet restore
(`restoreWallet` reads the already-authorized accounts with
`tari_getAccounts` and never opens the picker), and a static check that the
Disconnect button exists in the header.

The fixtures are the real mainnet court and payment escrow substates,
fetched from the public indexer on 2026-11-27, plus the network response.
They are read-only test data, not live state: the app always reads the
indexer, never the fixtures.

## Design

OKX theme: OKXSans, lime `#bcff2f`, dark midnight hero, daisyUI components.
`styles.css` holds the brand tokens and page layout.

## Honest limit

No transaction can be submitted from this repo or from a test. Every write
needs a funded Sapient wallet on mainnet, and the user approves each one in
the wallet. The app verifies everything up to the approval prompt.
