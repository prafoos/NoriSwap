import assert from "node:assert/strict";
import test from "node:test";
import { QueryClient } from "@tanstack/react-query";
import { decodeFunctionData, encodeFunctionResult, type Hex, type PublicClient } from "viem";
import { GIWA_STAKING_CHAIN_ID, TAMM_STAKING_CONTRACT, tammStakingAbi } from "../src/lib/ammoraStaking.ts";
import { refreshStakingRewards, refreshStakingRewardsAfterReceipt, scheduleStakingRewards, stakingRewardsOptions } from "../src/lib/stakingRewards.ts";

const owner = "0x1111111111111111111111111111111111111111";
const other = "0x2222222222222222222222222222222222222222";

function rewardClient(read: (block: bigint, signal: AbortSignal) => Promise<bigint>, head: () => bigint) {
  return {
    request: async ({ method }: { method: string }) => {
      assert.equal(method, "eth_blockNumber");
      return "0x" + head().toString(16);
    },
    call: async ({ to, blockNumber, data, requestOptions }: {
      to: string; blockNumber: bigint; data: Hex; requestOptions: { signal: AbortSignal; retryCount: number };
    }) => {
      assert.equal(to, TAMM_STAKING_CONTRACT);
      assert.deepEqual(decodeFunctionData({ abi: tammStakingAbi, data }), { functionName: "claimable", args: [owner] });
      assert.equal(requestOptions.retryCount, 0);
      const result = await read(blockNumber, requestOptions.signal);
      return { data: encodeFunctionResult({ abi: tammStakingAbi, functionName: "claimable", result }) };
    },
  } as unknown as PublicClient;
}

test("the receipt block reconciles zero and later reads follow the live head", async t => {
  const cache = new QueryClient();
  t.after(() => cache.clear());
  const blocks: bigint[] = [];
  let head = 100n;
  let floor = 0n;
  const client = rewardClient(async block => {
    blocks.push(block);
    return block === 101n ? 0n : 101_234_567n;
  }, () => head);
  const options = stakingRewardsOptions(cache, client, owner, GIWA_STAKING_CHAIN_ID, () => floor);
  assert.equal((await cache.fetchQuery(options)).amount, 101_234_567n);
  floor = 101n;
  await refreshStakingRewardsAfterReceipt(cache, stakingRewardsOptions(cache, client, owner, GIWA_STAKING_CHAIN_ID, () => floor, floor));
  assert.deepEqual(cache.getQueryData(options.queryKey), { blockNumber: 101n, amount: 0n });
  head = 102n;
  assert.deepEqual(await cache.fetchQuery(options), { blockNumber: 102n, amount: 101_234_567n });
  assert.deepEqual(blocks, [100n, 101n, 102n]);
});

test("receipt reconciliation aborts and supersedes a delayed pre-claim response", async t => {
  const cache = new QueryClient();
  t.after(() => cache.clear());
  const oldReply = Promise.withResolvers<bigint>();
  const oldSignal = Promise.withResolvers<AbortSignal>();
  let floor = 0n;
  const client = rewardClient(async (block, signal) => {
    if (block === 100n) {
      oldSignal.resolve(signal);
      return oldReply.promise;
    }
    return 0n;
  }, () => 100n);
  const options = stakingRewardsOptions(cache, client, owner, GIWA_STAKING_CHAIN_ID, () => floor);
  const delayed = cache.fetchQuery(options).catch(() => {});
  const signal = await oldSignal.promise;
  floor = 101n;
  await refreshStakingRewardsAfterReceipt(cache, stakingRewardsOptions(cache, client, owner, GIWA_STAKING_CHAIN_ID, () => floor, floor));
  assert.equal(signal.aborted, true);
  oldReply.resolve(500n);
  await delayed;
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(cache.getQueryData(options.queryKey), { blockNumber: 101n, amount: 0n });
});

test("RPC failures retain the last value and recovered reads remain account and chain scoped", async t => {
  const cache = new QueryClient();
  t.after(() => cache.clear());
  let head = 100n;
  let failures = 0;
  const client = rewardClient(async block => {
    if (failures > 0) {
      failures--;
      throw new Error("Unavailable RPC");
    }
    return block;
  }, () => head);
  const options = stakingRewardsOptions(cache, client, owner, GIWA_STAKING_CHAIN_ID, () => 0n);
  await cache.fetchQuery(options);
  failures = 1;
  await assert.rejects(cache.fetchQuery({ ...options, retry: false }), /Unavailable RPC/);
  assert.deepEqual(cache.getQueryData(options.queryKey), { blockNumber: 100n, amount: 100n });
  head = 101n;
  failures = 1;
  assert.deepEqual(await cache.fetchQuery(options), { blockNumber: 101n, amount: 101n });
  assert.equal(cache.getQueryData(stakingRewardsOptions(cache, client, other, GIWA_STAKING_CHAIN_ID, () => 0n).queryKey), undefined);
  assert.equal(stakingRewardsOptions(cache, client, owner, 1, () => 0n).enabled, false);
  assert.equal(stakingRewardsOptions(cache, client, undefined, GIWA_STAKING_CHAIN_ID, () => 0n).enabled, false);
});

test("one scheduler refreshes on entry and visibility changes, then stops on cleanup", t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  class Page extends EventTarget {
    visibilityState: DocumentVisibilityState = "visible";
  }
  const page = new Page();
  const visibilityChange = () => page.dispatchEvent(new Event("visibilitychange"));
  let refreshes = 0;
  const stop = scheduleStakingRewards(page, () => { refreshes++; });
  t.after(stop);
  assert.equal(refreshes, 1);
  visibilityChange();
  t.mock.timers.tick(4_999);
  assert.equal(refreshes, 1);
  t.mock.timers.tick(1);
  assert.equal(refreshes, 2);
  page.visibilityState = "hidden";
  visibilityChange();
  t.mock.timers.tick(10_000);
  assert.equal(refreshes, 2);
  page.visibilityState = "visible";
  visibilityChange();
  assert.equal(refreshes, 3);
  t.mock.timers.tick(5_000);
  assert.equal(refreshes, 4);
  stop();
  visibilityChange();
  t.mock.timers.tick(10_000);
  assert.equal(refreshes, 4);
});

test("manual and automatic refreshes deduplicate and publish to the same reward cache", async t => {
  const cache = new QueryClient();
  t.after(() => cache.clear());
  const reply = Promise.withResolvers<bigint>();
  let reads = 0;
  const client = rewardClient(async () => {
    reads++;
    return reply.promise;
  }, () => 101n);
  const options = stakingRewardsOptions(cache, client, owner, GIWA_STAKING_CHAIN_ID, () => 0n);
  const automatic = refreshStakingRewards(cache, options);
  const manual = refreshStakingRewards(cache, options);
  reply.resolve(0n);
  await Promise.all([automatic, manual]);
  assert.equal(reads, 1);
  assert.deepEqual(cache.getQueryData(options.queryKey), { blockNumber: 101n, amount: 0n });
  await refreshStakingRewards(cache, options);
  assert.equal(reads, 2);
});
