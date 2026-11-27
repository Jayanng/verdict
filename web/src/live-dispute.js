// Live mainnet dispute. Every value here was read back from Tari mainnet
// on 27 November 2026, after the dispute settled. The payer, payee, and
// jurors are test accounts run by the team, disclosed as such on every
// page that shows them. This is not a real client dispute, and no real
// user is behind any party.
// Fee claims: each juror is owed 5,000 micro-Tari. All three claims
// landed on chain at 14:30-14:31 UTC on 27 November 2026, so every fee
// below is marked claimed with its claim transaction hash.

export const LIVE = {
  live: true,
  network: "Tari mainnet",
  date: "27 November 2026",
  courtTemplate:
    "template_8e6ffa95e2139aecd38f1ecfc6e2040b3f087f8ddda33fbbcc4d7ca7ef5e5515",
  courtTemplateTx:
    "ea77bf72e1f7d2146b99746c7e5614d89c1a07943f17666c4876d34f645bd1b9",
  courtTemplateFee: 3593108,
  courtComponent:
    "component_c10f3cdd3dca1a72aa193541085ddf0371ba9714911b69787c05d8c55964eeb8",
  milestoneEscrowTemplate:
    "template_7f4f64ae9fd2e0f3b1062071fe6c169feb84c671c2b0cafda882ba82b1f07262",
  milestoneEscrowTemplateTx:
    "61462a2d97c922a7db42c3c01b1298d61185f52f658ace5d80fd94fbcb7a2570",
  milestoneEscrowTemplateFee: 1543843,
  paymentEscrowTemplate:
    "template_8cdf3c6c92f4c5454b9866a5b77621227153d76df9169b43030cad052cf32f0a",
  paymentEscrowTemplateTx:
    "a627857007ea42eb2be06fe99594c10a80daa51d5ecf2711196596650bed80ca",
  paymentEscrowTemplateFee: 1429558,
  escrowComponent:
    "component_f691739dd1aeeece373c8a8b8a91bd22ba2a4f11e47d31a48709e6e091d0ec4d",
  dispute: {
    id: 0,
    title: "Payment for a milestone, work never marked delivered",
    escrowType: "Payment escrow",
    principal: 500000,
    payerKey:
      "50219c1fcc63ad6fd00f30f27d6e3f58c32bb66583fdb54c8c1db6794ca7445a",
    payeeKey:
      "cee42687f686ceaa8e6381c54f3ac21fd2f3cf418502dddccdd746d09f224743",
    openEpoch: 39566,
    openTx:
      "7acf7943504dbeda6238bf42729824ac30dbbe39713770c6fa20d201090e8a92",
    openTxFee: 4805,
    fundTx:
      "9dd0f78314a66be2488e12d9cc31c1a0bcc4cace491790c8e5278bc96bb1ca33",
    fundTxFee: 3417,
    drawEpoch: 39568,
    drawTx: "319913fd",
    drawTxFee: 3620,
    commitDeadlineEpoch: 39569,
    commitTxs: ["a802aea7", "31190404", "cb51df6a"],
    revealEpoch: 39570,
    revealTxs: ["dcaa3191", "befcd9d8", "0c28e581"],
    settleEpoch: 39571,
    settleTx: "81c99091",
    settleTxFee: 8021,
    status: "settled",
    outcome: "refund",
    votes: [1, 1, 1],
    ruling:
      "Refund. All three jurors ruled refund: the payee never marked the work delivered. The payer gets 485,000 micro-Tari back, the principal less the 15,000 juror fees, paid first from the principal. The payee gets nothing.",
    payeeAmount: 0,
    payerAmount: 485000,
    fees: 15000,
    jurorFee: 5000,
    panel: [
      {
        label: "Juror 1",
        key: "a4bf8db3c19c514d152a7f6d44a0a0a0249b38569d53502edb0aee9e74384b5b",
        vote: 1,
        commitTx: "a802aea7",
        revealTx: "dcaa3191",
      },
      {
        label: "Juror 2",
        key: "d4ccce4dd1ea26caf260ef3f44ac934297b90c043369cbb3af50751d7381d722",
        vote: 1,
        commitTx: "31190404",
        revealTx: "befcd9d8",
      },
      {
        label: "Juror 3",
        key: "d4bea44d57ef13fcddec1d8f12dbd8584341e9ff45132035722a69fda4c4c11a",
        vote: 1,
        commitTx: "cb51df6a",
        revealTx: "0c28e581",
      },
    ],
    feeClaims: [
      { label: "Juror 1", amount: 5000, claimed: true, claimTx: "2fa1e107" },
      { label: "Juror 2", amount: 5000, claimed: true, claimTx: "f56cee61" },
      { label: "Juror 3", amount: 5000, claimed: true, claimTx: "3b41b0a4" },
    ],
  },
};
