// Tests for the wallet gate and the landing-only footer.
// Run from web/: node --test tests/gate.test.js
// No wallet or browser is needed: the footer rule is a pure function
// of the hash, and the wallet gate is a pure decision (proceed or
// show the modal) with the modal itself injected as a callback.

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { routeNameOf, isLandingRoute } from "../src/routes.js";
import { requireWallet } from "../src/wallet-gate.js";

describe("footer: landing page only", () => {
  test("the landing page is the empty hash, '#', or '#/'", () => {
    assert.equal(isLandingRoute(""), true);
    assert.equal(isLandingRoute("#"), true);
    assert.equal(isLandingRoute("#/"), true);
  });

  test("every main app route is not the landing page", () => {
    assert.equal(isLandingRoute("#/app"), false);
    assert.equal(isLandingRoute("#/dispute/0"), false);
    assert.equal(isLandingRoute("#/dispute/12"), false);
    assert.equal(isLandingRoute("#/open"), false);
    assert.equal(isLandingRoute("#/juror"), false);
    assert.equal(isLandingRoute("#/live"), false);
  });

  test("routeNameOf names each route", () => {
    assert.equal(routeNameOf("#/"), "");
    assert.equal(routeNameOf("#/app"), "app");
    assert.equal(routeNameOf("#/dispute/0"), "dispute");
    assert.equal(routeNameOf("#/open"), "open");
    assert.equal(routeNameOf("#/juror"), "juror");
  });
});

describe("wallet gate: no action without a connected wallet", () => {
  test("no wallet shows the modal and blocks the action", () => {
    let shown = 0;
    const showModal = () => {
      shown += 1;
    };
    assert.equal(requireWallet(null, showModal), false);
    assert.equal(shown, 1);
  });

  test("an undefined wallet also shows the modal and blocks", () => {
    let shown = 0;
    assert.equal(requireWallet(undefined, () => { shown += 1; }), false);
    assert.equal(shown, 1);
  });

  test("a connected wallet proceeds and never shows the modal", () => {
    let shown = 0;
    const wallet = { account: "component_abc", ownerKey: "00".repeat(32) };
    assert.equal(requireWallet(wallet, () => { shown += 1; }), true);
    assert.equal(shown, 0);
  });

  test("the gate works without a modal callback too", () => {
    assert.equal(requireWallet(null), false);
    assert.equal(requireWallet({ account: "component_abc" }), true);
  });
});
