import test from "node:test";
import assert from "node:assert/strict";
import { stakingReviewAcknowledged } from "../src/components/stakingReviewFlow.ts";

test("previewing a staking transaction records no consent until its review is confirmed", () => {
  const review = { operation: "claim" };
  assert.equal(stakingReviewAcknowledged(review), false);
  assert.equal(stakingReviewAcknowledged(review, review), true);
});

test("consent applies only to the exact staking review confirmed by the user", () => {
  const claim = { operation: "claim" };
  assert.equal(stakingReviewAcknowledged({ ...claim }, claim), false);
  assert.equal(stakingReviewAcknowledged({ operation: "withdraw" }, claim), false);
});
