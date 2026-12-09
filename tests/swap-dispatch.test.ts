import test from "node:test";
import assert from "node:assert/strict";
import { swapDirection, tammExecutionPlan, TAMM_ADDRESS, WETH_ADDRESS } from "../src/lib/ammoraNativeSwap.ts";

test("quote and submission dispatch distinguish all supported asset pairs", () => {
  const assets = { ETH: "native", WETH: WETH_ADDRESS, tAMM: TAMM_ADDRESS };
  for (const [from, input] of Object.entries(assets)) {
    for (const [to, output] of Object.entries(assets)) {
      assert.equal(swapDirection(input, output), from === to ? null : `${from}/${to}`);
    }
    assert.equal(swapDirection(input, "unknown"), null);
  }
});

test("every direction keeps the execution asset identity and transaction value", () => {
  const assets = { ETH: "native", WETH: WETH_ADDRESS, tAMM: TAMM_ADDRESS };
  assert.deepEqual(tammExecutionPlan(assets.ETH, assets.WETH), {
    direction: "ETH/WETH", kind: "wrap", requiresApproval: false, value: "amountIn",
  });
  assert.deepEqual(tammExecutionPlan(assets.WETH, assets.ETH), {
    direction: "WETH/ETH", kind: "unwrap", requiresApproval: false, value: 0n,
  });
  assert.deepEqual(tammExecutionPlan(assets.ETH, assets.tAMM), {
    direction: "ETH/tAMM", kind: "native-input", requiresApproval: false, value: "amountIn",
  });
  assert.equal(tammExecutionPlan(assets.WETH, assets.tAMM)?.kind, "erc20-pool");
  assert.equal(tammExecutionPlan(assets.tAMM, assets.WETH)?.value, 0n);
  assert.equal(tammExecutionPlan(assets.tAMM, assets.ETH)?.kind, "erc20-pool-then-unwrap");
  assert.equal(tammExecutionPlan(assets.ETH, assets.ETH), null);
});
