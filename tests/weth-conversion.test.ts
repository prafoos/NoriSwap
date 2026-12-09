import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import type { Hex, PublicClient } from "viem";
import { buildWethConversion, simulateWethConversion, verifyGiwaWeth } from "../src/lib/giwaWeth.ts";
import { tammExecutionPlan } from "../src/lib/ammoraNativeSwap.ts";

const weth = "0x4200000000000000000000000000000000000006";
const account = "0x0000000000000000000000000000000000000001";
const runtime = readFileSync(new URL("fixtures/giwa-weth-runtime.hex", import.meta.url), "utf8").trim() as Hex;
const amount = 10_000_000_000_000n;

test("ETH to WETH dispatch pays the exact amount to deposit with no approval", () => {
  assert.deepEqual(tammExecutionPlan("native", weth), { direction: "ETH/WETH", kind: "wrap", requiresApproval: false, value: "amountIn" });
  assert.deepEqual(buildWethConversion("wrap", amount), { to: weth, data: "0xd0e30db0", value: amount });
});

test("WETH to ETH dispatch encodes the exact withdraw amount and sends zero value", () => {
  assert.deepEqual(tammExecutionPlan(weth, "native"), { direction: "WETH/ETH", kind: "unwrap", requiresApproval: false, value: 0n });
  assert.deepEqual(buildWethConversion("unwrap", amount), {
    to: weth, data: `0x2e1a7d4d${amount.toString(16).padStart(64, "0")}`, value: 0n,
  });
});

test("direct conversion checks the existing GIWA WETH runtime pin, chain and decimals", async () => {
  const client = (chainId: number, code: Hex, decimals: number) => ({
    getChainId: async () => chainId,
    getCode: async ({ address }: { address: string }) => { assert.equal(address, weth); return code; },
    readContract: async ({ address, functionName }: { address: string; functionName: string }) => {
      assert.equal(address, weth);
      assert.equal(functionName, "decimals");
      return decimals;
    },
  }) as unknown as Parameters<typeof verifyGiwaWeth>[0];
  assert.equal(await verifyGiwaWeth(client(91_342, runtime, 18)), true);
  await assert.rejects(verifyGiwaWeth(client(91_342, "0x6000", 18)));
  await assert.rejects(verifyGiwaWeth(client(1, runtime, 18)));
  await assert.rejects(verifyGiwaWeth(client(91_342, runtime, 6)));
});

test("both directions simulate and estimate the exact wallet payload with only public RPC actions", async () => {
  for (const kind of ["wrap", "unwrap"] as const) {
    const calls: unknown[] = [];
    const client = {
      call: async (request: unknown) => { calls.push(request); return {}; },
      estimateGas: async (request: unknown) => { calls.push(request); return 35_000n; },
    } as Pick<PublicClient, "call" | "estimateGas">;
    const transaction = buildWethConversion(kind, amount);
    assert.equal(await simulateWethConversion(client, account, transaction), 35_000n);
    assert.deepEqual(calls, Array(2).fill({ account, ...transaction }));
  }
});
