import test from "node:test";
import assert from "node:assert/strict";
import { hasPositiveSwapAmount, shortcutAmount, swapQuoteAction, validDecimalInput } from "../src/components/swapQuoteState.ts";

test("amount edits reject unsupported text and preserve token precision", () => {
  for (const value of ["a", "1e5", "+1", "-1", " 1", "1\n", "1..2", "1.0000001"]) assert.equal(validDecimalInput(value, 6), false);
  for (const value of ["", ".", ".1", "1.", "0.000001"]) assert.equal(validDecimalInput(value, 6), true);
  assert.equal(validDecimalInput("0.000000000000000001", 18), true);
});

test("ETH shortcuts reserve fees before halving and floor at zero", () => {
  assert.equal(shortcutAmount(101n, 10n, true), 45n);
  assert.equal(shortcutAmount(101n, 10n, false), 91n);
  assert.equal(shortcutAmount(9n, 10n, false), 0n);
});

test("token shortcuts preserve precision above Number.MAX_SAFE_INTEGER", () => {
  const balance = 999999999999999999n;
  assert.equal(shortcutAmount(balance, 0n, false), balance);
  assert.equal(shortcutAmount(balance, 0n, true), 499999999999999999n);
});

test("empty and zero inputs prompt for an amount even after a quote error", () => {
  for (const amount of ["", "0", "0.000", ".0"]) {
    assert.equal(hasPositiveSwapAmount(amount), false);
    assert.equal(swapQuoteAction({ amount, quoting: false, quoteFailed: true, quoteReady: false }), "enter");
  }
});

test("a changed quote context can clear its previous error and show loading", () => {
  assert.equal(swapQuoteAction({ amount: "1", quoting: true, quoteFailed: false, quoteReady: false }), "loading");
});

test("a working on-chain quote is reviewable independently of indexer state", () => {
  assert.equal(swapQuoteAction({ amount: "0.001", quoting: false, quoteFailed: false, quoteReady: true }), "review");
});

test("a genuine failed quote offers retry instead of review", () => {
  assert.equal(swapQuoteAction({ amount: "1", quoting: false, quoteFailed: true, quoteReady: false }), "retry");
});
