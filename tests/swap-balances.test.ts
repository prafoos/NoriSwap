import assert from "node:assert/strict";
import test from "node:test";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import type { Address, PublicClient } from "viem";
import { GIWA_CHAIN_ID } from "../src/lib/chain.ts";
import { NATIVE_TOKEN_KEY, TAMM_ADDRESS, WRAPPED_NATIVE_ADDRESS } from "../src/lib/tokens.ts";
import { getSwapBalance, getSwapReceiptBlock, swapBalanceOptions, synchronizeSwapBalances } from "../src/lib/swapBalances.ts";

const owner = "0x1111111111111111111111111111111111111111";
const other = "0x2222222222222222222222222222222222222222";
const tokens = [NATIVE_TOKEN_KEY, WRAPPED_NATIVE_ADDRESS, TAMM_ADDRESS] as const;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

function mockClient(read: (token: string, block: bigint, account: Address) => Promise<bigint>,
  head = async () => 101n) {
  return {
    getBlockNumber: async (options: { cacheTime: number }) => {
      assert.equal(options.cacheTime, 0);
      return head();
    },
    getBalance: ({ address, blockNumber }: { address: Address; blockNumber: bigint }) =>
      read(NATIVE_TOKEN_KEY, blockNumber, address),
    readContract: ({ address, args, functionName, blockNumber }:
      { address: Address; args: [Address]; functionName: string; blockNumber: bigint }) => {
      assert.equal(functionName, "balanceOf");
      return read(address, blockNumber, args[0]);
    },
  } as unknown as PublicClient;
}

function cacheFor(t: { after: (fn: () => void) => void }) {
  const cache = new QueryClient();
  t.after(() => cache.clear());
  return cache;
}

test("receipt starts three exact-block reads together and publishes each independently", async t => {
  const cache = cacheFor(t);
  const requests = new Map<string, ReturnType<typeof deferred<bigint>>>();
  const published = deferred<void>();
  const native = 1_234_567_890_123_456_789n - 30_000_000_000_000n;
  const client = mockClient(async (token, block, account) => {
    assert.equal(block, 101n);
    assert.equal(account, owner);
    const result = deferred<bigint>();
    requests.set(token, result);
    return result.promise;
  }, async () => { throw new Error("First attempt should use the receipt block directly"); });
  const stop = cache.getQueryCache().subscribe(event => {
    if (event.type === "updated" && getSwapBalance(cache, owner, GIWA_CHAIN_ID, NATIVE_TOKEN_KEY)?.amount === native) {
      published.resolve();
    }
  });
  t.after(stop);
  const sync = synchronizeSwapBalances(cache, client, owner, GIWA_CHAIN_ID, 101n);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual([...requests.keys()], tokens);
  requests.get(NATIVE_TOKEN_KEY)!.resolve(native);
  await published.promise;
  assert.deepEqual(getSwapBalance(cache, owner, GIWA_CHAIN_ID, NATIVE_TOKEN_KEY), { amount: native, blockNumber: 101n });
  assert.equal(getSwapBalance(cache, owner, GIWA_CHAIN_ID, TAMM_ADDRESS), undefined);
  requests.get(WRAPPED_NATIVE_ADDRESS)!.resolve(999_999_999_999_999_999n);
  requests.get(TAMM_ADDRESS)!.resolve(10_123_456n);
  await sync;
  assert.equal(getSwapBalance(cache, owner, GIWA_CHAIN_ID, TAMM_ADDRESS)?.amount, 10_123_456n);
});

test("one-block lag retains last known funds and skips stale RPC heads", async t => {
  const cache = cacheFor(t);
  let head = 100n;
  const calls: bigint[] = [];
  const readHead = deferred<void>();
  const client = mockClient(async (token, block) => {
    if (token === TAMM_ADDRESS) calls.push(block);
    if (token === TAMM_ADDRESS && block === 101n && head < block) throw new Error("Block not indexed");
    return block === 100n ? 15n : 9n;
  }, async () => {
    const current = head;
    if (calls.includes(101n)) readHead.resolve();
    return current;
  });
  await synchronizeSwapBalances(cache, client, owner, GIWA_CHAIN_ID, 100n);
  const sync = synchronizeSwapBalances(cache, client, owner, GIWA_CHAIN_ID, 101n);
  await readHead.promise;
  assert.equal(getSwapReceiptBlock(cache, owner, GIWA_CHAIN_ID), 101n);
  assert.deepEqual(getSwapBalance(cache, owner, GIWA_CHAIN_ID, TAMM_ADDRESS), { amount: 15n, blockNumber: 100n });
  assert.deepEqual(getSwapBalance(cache, owner, GIWA_CHAIN_ID, WRAPPED_NATIVE_ADDRESS), { amount: 9n, blockNumber: 101n });
  head = 102n;
  await sync;
  assert.deepEqual(calls, [100n, 101n, 102n]);
});

test("a late pre-swap response cannot replace a confirmed snapshot", async t => {
  const cache = cacheFor(t);
  const delayed = deferred<bigint>();
  const started = deferred<void>();
  const client = mockClient(async (token, block) => {
    if (token === TAMM_ADDRESS && block === 100n) {
      started.resolve();
      return delayed.promise;
    }
    return block;
  }, async () => 100n);
  const old = cache.fetchQuery(swapBalanceOptions(cache, client, owner, GIWA_CHAIN_ID, TAMM_ADDRESS)).catch(() => {});
  await started.promise;
  await synchronizeSwapBalances(cache, client, owner, GIWA_CHAIN_ID, 101n);
  delayed.resolve(999n);
  await old;
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(getSwapBalance(cache, owner, GIWA_CHAIN_ID, TAMM_ADDRESS), { amount: 101n, blockNumber: 101n });
});

test("consecutive receipts supersede earlier reads and duplicate receipts share the same refresh", async t => {
  const cache = cacheFor(t);
  const delayed = deferred<bigint>();
  const started = deferred<void>();
  const calls: bigint[] = [];
  const client = mockClient(async (token, block) => {
    if (token === TAMM_ADDRESS) {
      calls.push(block);
      if (block === 101n) {
        started.resolve();
        return delayed.promise;
      }
    }
    return block;
  });
  const first = synchronizeSwapBalances(cache, client, owner, GIWA_CHAIN_ID, 101n);
  await started.promise;
  await synchronizeSwapBalances(cache, client, owner, GIWA_CHAIN_ID, 102n);
  await synchronizeSwapBalances(cache, client, owner, GIWA_CHAIN_ID, 102n);
  delayed.resolve(101n);
  await first;
  assert.deepEqual(calls, [101n, 102n]);
  assert.deepEqual(getSwapBalance(cache, owner, GIWA_CHAIN_ID, TAMM_ADDRESS), { amount: 102n, blockNumber: 102n });
});

test("receipt reads finish after navigation and stay scoped to the original account and chain", async t => {
  const cache = cacheFor(t);
  const delayed = deferred<bigint>();
  const started = deferred<void>();
  const client = mockClient(async (token, block, account) => {
    if (token === TAMM_ADDRESS && block === 101n && account === owner) {
      started.resolve();
      return delayed.promise;
    }
    return account === other ? 23n : 42n;
  }, async () => 100n);
  const observer = new QueryObserver(cache, swapBalanceOptions(cache, client, owner, GIWA_CHAIN_ID, TAMM_ADDRESS));
  const leaveSwap = observer.subscribe(() => {});
  t.after(leaveSwap);
  const sync = synchronizeSwapBalances(cache, client, owner, GIWA_CHAIN_ID, 101n);
  await started.promise;
  leaveSwap();
  await cache.fetchQuery(swapBalanceOptions(cache, client, other, GIWA_CHAIN_ID, TAMM_ADDRESS));
  await synchronizeSwapBalances(cache, client, owner, 1, 102n);
  delayed.resolve(77n);
  await sync;
  assert.equal(getSwapBalance(cache, owner, GIWA_CHAIN_ID, TAMM_ADDRESS)?.amount, 77n);
  assert.equal(getSwapBalance(cache, other, GIWA_CHAIN_ID, TAMM_ADDRESS)?.amount, 23n);
  assert.equal(getSwapReceiptBlock(cache, other, GIWA_CHAIN_ID), 0n);
  assert.equal(getSwapReceiptBlock(cache, owner, 1), 0n);
  assert.equal(swapBalanceOptions(cache, client, owner, 1, TAMM_ADDRESS).enabled, false);
  assert.equal(swapBalanceOptions(cache, client, undefined, GIWA_CHAIN_ID, TAMM_ADDRESS).enabled, false);
});

test("a claim receipt seeds a newly mounted Swap observer with actual tAMM and gas-adjusted ETH", async t => {
  const cache = cacheFor(t);
  const reads: string[] = [];
  const values = new Map<string, bigint>([
    [TAMM_ADDRESS, 1_246_912n],
    [WRAPPED_NATIVE_ADDRESS, 1_000_000_000_000_000_000n],
    [NATIVE_TOKEN_KEY, 999_970_000_000_000_000n],
  ]);
  const client = mockClient(async (token, block) => {
    assert.equal(block, 101n);
    reads.push(token);
    return values.get(token)!;
  });
  await synchronizeSwapBalances(cache, client, owner, GIWA_CHAIN_ID, 101n);
  assert.deepEqual(reads, tokens);
  const swap = new QueryObserver(cache, swapBalanceOptions(cache, client, owner, GIWA_CHAIN_ID, TAMM_ADDRESS));
  assert.deepEqual(swap.getCurrentResult().data, { amount: 1_246_912n, blockNumber: 101n });
  assert.equal(getSwapBalance(cache, owner, GIWA_CHAIN_ID, NATIVE_TOKEN_KEY)?.amount, values.get(NATIVE_TOKEN_KEY));
});
