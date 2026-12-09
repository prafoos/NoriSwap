import assert from "node:assert/strict";
import test from "node:test";
import { QueryClient } from "@tanstack/react-query";
import type { Address, PublicClient } from "viem";
import { GIWA_STAKING_CHAIN_ID, TAMM_STAKING_CONTRACT } from "../src/lib/ammoraStaking.ts";
import { stakingWithdrawalsOptions, withdrawalStatus } from "../src/lib/stakingWithdrawals.ts";

const owner = "0x1111111111111111111111111111111111111111";
const other = "0x2222222222222222222222222222222222222222";
const first = { id: 7n, amount: 1_000_007n, unlockAt: 110n, requestedAt: null };
const second = { id: 11n, amount: 2_000_000n, unlockAt: 130n, requestedAt: null };

test("withdrawal countdowns progress independently and only block time can unlock a request", () => {
  assert.deepEqual(withdrawalStatus(first, 107n, 1_100), { remaining: 2n, ready: false });
  assert.deepEqual(withdrawalStatus(first, 109n, 2_000), { remaining: 0n, ready: false });
  assert.deepEqual(withdrawalStatus(first, 110n, 0), { remaining: 0n, ready: true });
  assert.deepEqual(withdrawalStatus(second, 110n, 1_000), { remaining: 19n, ready: false });
  assert.equal(withdrawalStatus({ ...first, amount: 0n }, 110n, 0).ready, false);
  assert.equal(withdrawalStatus({ ...first, unlockAt: 0n }, 110n, 0).ready, false);
});

test("receipt-bound pending reads retain the previous list until removal is confirmed", async t => {
  const cache = new QueryClient();
  t.after(() => cache.clear());
  let head = 100n;
  let floor = 0n;
  let unavailable = false;
  const reads: { owner: Address; block: bigint }[] = [];
  const client = {
    getBlockNumber: async (options: { cacheTime: number }) => {
      assert.equal(options.cacheTime, 0);
      return head;
    },
    getBlock: async ({ blockNumber }: { blockNumber: bigint }) => ({
      number: blockNumber, timestamp: blockNumber+10n,
    }),
    readContract: async (request: { address: Address; blockNumber: bigint; functionName: string; args: [Address, bigint?] }) => {
      assert.equal(request.address, TAMM_STAKING_CONTRACT);
      reads.push({ owner: request.args[0], block: request.blockNumber });
      if (unavailable) throw new Error("RPC unavailable");
      if (request.functionName === "pendingWithdrawalIds") return request.blockNumber === 100n ? [first.id, second.id] : [second.id];
      assert.equal(request.functionName, "withdrawals");
      const item = request.args[1] === first.id ? first : second;
      return [item.amount, item.unlockAt];
    },
  } as unknown as PublicClient;
  const options = stakingWithdrawalsOptions(cache, client, owner, GIWA_STAKING_CHAIN_ID, () => floor);
  assert.deepEqual((await cache.fetchQuery(options)).requests, [first, second]);
  floor = 101n;
  await assert.rejects(cache.fetchQuery({ ...options, retry: false }), /behind/);
  assert.deepEqual(cache.getQueryData(options.queryKey)?.requests, [first, second]);
  const receipt = stakingWithdrawalsOptions(cache, client, owner, GIWA_STAKING_CHAIN_ID, () => floor, 101n);
  unavailable = true;
  await assert.rejects(cache.fetchQuery({ ...receipt, retry: false }), /unavailable/);
  assert.deepEqual(cache.getQueryData(options.queryKey)?.requests, [first, second]);
  unavailable = false;
  assert.deepEqual((await cache.fetchQuery(receipt)).requests, [second]);
  assert.ok(reads.every(read => read.owner === owner));
  assert.deepEqual(reads.map(read => read.block), [100n, 100n, 100n, 101n, 101n, 101n]);
  head = 102n;
  const current = await cache.fetchQuery(options);
  assert.deepEqual(current.requests, [second]);
  const sameHead = await cache.fetchQuery(options);
  assert.equal(sameHead.observedAt, current.observedAt);
  assert.ok(sameHead.checkedAt >= current.checkedAt);
  assert.equal(stakingWithdrawalsOptions(cache, client, owner, 1, () => 0n).enabled, false);
  assert.equal(cache.getQueryData(stakingWithdrawalsOptions(cache, client, other, GIWA_STAKING_CHAIN_ID, () => 0n).queryKey), undefined);
});
