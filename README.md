# Verdict

**The Ootle jury court.**

When an Ootle escrow deal goes wrong, three bonded strangers rule it and the loser pays, the court never touches the money, the ownerless escrow executes the ruling, and any escrow can ship with the court built in.

Verdict is an entry in the Tari November Build Contest, theme MVP.

Live: https://verdict-tari.vercel.app/

## Live on mainnet

The court and both escrows are published on Tari mainnet. The app reads from the public mainnet indexer and writes through the user's own Sapient wallet.

| Template | Address |
|---|---|
| Court | `template_8e6ffa95e2139aecd38f1ecfc6e2040b3f087f8ddda33fbbcc4d7ca7ef5e5515` |
| Milestone escrow | `template_7f4f64ae9fd2e0f3b1062071fe6c169feb84c671c2b0cafda882ba82b1f07262` |
| Payment escrow | `template_8cdf3c6c92f4c5454b9866a5b77621227153d76df9169b43030cad052cf32f0a` |

Court component: `component_c10f3cdd3dca1a72aa193541085ddf0371ba9714911b69787c05d8c55964eeb8`

## Dispute 0, finished on mainnet

The first dispute ran end to end on mainnet and finished with a refund ruling. The payer got 485,000 micro-Tari back, the payee got nothing, and each of the three jurors claimed a 5,000 micro-Tari fee. The parties were test accounts run by the team.

## Use it

Connect a Sapient wallet on mainnet. The connection stays across refreshes, and a Disconnect button sits next to the address.

- Become a juror: register with a 30,000 micro-Tari bond, earn a 5,000 micro-Tari fee per ruling.
- Open a dispute: create the escrow, fund it, open the dispute. The deadline is the live epoch plus 2, the draw delay is 1, and each step (draw, commit, reveal, settle) runs at the fastest time the court allows.
- Disputes: draw the jury, commit and reveal votes, settle, appeal, claim fees.

## What ships

| Artifact | What it is |
|---|---|
| `templates/verdict` | The ownerless court: juror pool (XTM bond), disputes, evidence hashes, future-epoch jury draw, commit-reveal voting, settlement, appeal, and fee ledger. |
| `templates/milestone-escrow` | A milestone escrow that ships with the court built in: the client funds milestone amounts, the freelancer marks each delivered, the client approves, and approval releases exactly that milestone's slice. |
| `templates/payment-escrow` | A single-payment escrow that ships with the court built in: one amount, one delivery, the payer approves to release, the deadline refunds. |
| `web/` | Landing page and app: fully live on mainnet, reads from the public indexer, writes through the user's own Sapient wallet. |

## How it works

The court never touches the money. It issues a ruling; the escrow's own ownerless code executes it, and its settlement method accepts calls from exactly one component: the court.

An escrow adopts Verdict by implementing the two-method interface in [docs/ADAPTER-SPEC.md](docs/ADAPTER-SPEC.md) and naming the court at creation.

## Docs

- [docs/ADAPTER-SPEC.md](docs/ADAPTER-SPEC.md): the interface any escrow implements to ship with a court.
- [docs/SETTLEMENT.md](docs/SETTLEMENT.md): how rulings settle, and the rule that every settlement path conserves microTari exactly.

## License

MIT. See [LICENSE](LICENSE).
