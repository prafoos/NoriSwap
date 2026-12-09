import assert from "node:assert/strict";
import test from "node:test";
import type { Hash, PublicClient } from "viem";
import {
  prepareTammDirectSwap,
  readTammSwapAllowance,
  TAMM_NATIVE_POOL,
  waitForSwapReceipt,
  WETH_ADDRESS,
  type NativeTammQuote,
  type TrackedSwapHash,
} from "../src/lib/ammoraNativeSwap.ts";

const owner = "0x0000000000000000000000000000000000000001";

test("allowance synchronization skips lagging heads and retries using uncached block reads", async () => {
  const heads = [9n, 10n, 11n];
  const reads: bigint[] = [];
  const result = await readTammSwapAllowance({
    async getBlockNumber(options) {
      assert.equal(options?.cacheTime, 0);
      return heads.shift()!;
    },
    readContract: (async ({ blockNumber, args, address }) => {
      assert.equal(address, WETH_ADDRESS);
      assert.deepEqual(args, [owner, TAMM_NATIVE_POOL]);
      reads.push(blockNumber!);
      return blockNumber === 10n ? 4n : 5n;
    }) as PublicClient["readContract"],
  }, owner, WETH_ADDRESS, 5n, 10n, undefined, [0, 0]);
  assert.deepEqual(reads, [10n, 11n]);
  assert.deepEqual(result, { blockNumber: 11n, allowance: 5n });
});

test("allowance synchronization stops when the reviewed wallet changes", async () => {
  let requests = 0;
  let checks = 0;
  const client = {
    async getBlockNumber() { requests++; return 9n; },
    readContract: () => { throw new Error("Read attempted before receipt block"); },
  };
  await assert.rejects(readTammSwapAllowance(client, owner, WETH_ADDRESS, 5n, 10n, async () => {
    if (++checks > 1) throw new Error("Wallet changed");
  }, [0, 0]), /Wallet changed/);
  assert.equal(requests, 1);
});

test("a refreshed quote simulates with the reviewed minimum and receipt-aware block", async () => {
  const quote: NativeTammQuote = {
    blockNumber: 11n, expiresAtMs: Date.now() + 10_000, amountIn: 5n, amountOut: 101n,
    minimumAmountOut: 99n, direction: "buy", feeBps: 100,
  };
  let simulations = 0;
  const client = {
    async getBlock({ blockNumber }: { blockNumber: bigint }) {
      assert.equal(blockNumber, quote.blockNumber);
      return { number: blockNumber, timestamp: 100n };
    },
    async simulateContract(request: { blockNumber: bigint; args: readonly unknown[] }) {
      simulations++;
      assert.equal(request.blockNumber, quote.blockNumber);
      assert.deepEqual(request.args.slice(0, 5), [WETH_ADDRESS, 5n, 100n, owner, 1000n]);
    },
  } as unknown as PublicClient;
  const request = await prepareTammDirectSwap(client, owner, 5n, quote, 100n);
  assert.equal(request.to, TAMM_NATIVE_POOL);
  await assert.rejects(prepareTammDirectSwap(client, owner, 5n, { ...quote, amountOut: 99n }, 100n));
  assert.equal(simulations, 1);
});

for (const reason of ["repriced", "cancelled", "replaced"] as const) {
  test(`receipt tracking keeps the ${reason} hash when confirmation is interrupted`, async () => {
    const original = `0x${"1".repeat(64)}` satisfies Hash;
    const replacement = `0x${"2".repeat(64)}` satisfies Hash;
    const pending: TrackedSwapHash = { hash: original };
    const observed: Hash[] = [];
    let notifications = 0;
    const client = {
      waitForTransactionReceipt: (async ({ hash, onReplaced }) => {
        observed.push(hash);
        if (hash === original) {
          onReplaced?.({ reason, transaction: { hash: replacement } } as never);
          throw new Error("Timed out");
        }
        return { transactionHash: replacement };
      }) as PublicClient["waitForTransactionReceipt"],
    };
    await assert.rejects(waitForSwapReceipt(client, pending, () => { notifications++; }), /Timed out/);
    assert.equal(pending.replacement, reason);
    assert.equal((await waitForSwapReceipt(client, pending, () => { notifications++; })).transactionHash, replacement);
    assert.deepEqual(observed, [original, replacement]);
    assert.equal(notifications, 1);
  });
}
