import { queryOptions, type QueryClient } from "@tanstack/react-query";
import type { Address, PublicClient } from "viem";
import {
  GIWA_STAKING_CHAIN_ID,
  isWithdrawalReady,
  readPendingStakingWithdrawals,
  remainingWithdrawalCooldown,
} from "./ammoraStaking.ts";

export const WITHDRAWAL_POLL_INTERVAL = 5_000;

type WithdrawalSnapshot = {
  blockNumber: bigint;
  timestamp: bigint;
  observedAt: number;
  checkedAt: number;
  requests: Awaited<ReturnType<typeof readPendingStakingWithdrawals>>;
};

export function withdrawalStatus(
  request: WithdrawalSnapshot["requests"][number],
  timestamp: bigint,
  elapsedMs: number,
) {
  return {
    ready: request.amount > 0n && request.unlockAt > 0n && isWithdrawalReady(request.unlockAt, timestamp),
    remaining: remainingWithdrawalCooldown(request.unlockAt, timestamp + BigInt(Math.floor(Math.max(0, elapsedMs) / 1_000))),
  };
}

export function stakingWithdrawalsOptions(
  cache: QueryClient,
  client: PublicClient,
  account: Address | undefined,
  chainId: number | undefined,
  minimumBlock: () => bigint,
  receiptBlock?: bigint,
) {
  const queryKey = ["staking-withdrawals", chainId, account?.toLowerCase()] as const;
  const cachedBlock = () => cache.getQueryData<WithdrawalSnapshot>(queryKey)?.blockNumber ?? 0n;
  return queryOptions<WithdrawalSnapshot, Error, WithdrawalSnapshot, typeof queryKey>({
    queryKey,
    enabled: Boolean(account && chainId === GIWA_STAKING_CHAIN_ID),
    staleTime: 0,
    refetchOnWindowFocus: "always",
    refetchIntervalInBackground: false,
    refetchInterval: ({ state }) => {
      const data = state.data;
      if (!data || state.status === "error") return WITHDRAWAL_POLL_INTERVAL;
      return data.requests.reduce((interval, request) => {
        const delay = (request.unlockAt - data.timestamp) * 1_000n;
        return delay > 0n && delay < BigInt(interval) ? Number(delay) : interval;
      }, WITHDRAWAL_POLL_INTERVAL);
    },
    retry: 1,
    retryDelay: 500,
    async queryFn({ signal }) {
      if (!account || chainId !== GIWA_STAKING_CHAIN_ID) throw new Error("GIWA wallet unavailable.");
      const blockNumber = receiptBlock !== undefined && receiptBlock >= minimumBlock() && receiptBlock >= cachedBlock()
        ? receiptBlock
        : await client.getBlockNumber({ cacheTime: 0 });
      function checkBlock() {
        signal.throwIfAborted();
        if (blockNumber < minimumBlock() || blockNumber < cachedBlock()) {
          throw new Error("RPC block is behind the confirmed withdrawals.");
        }
      }
      checkBlock();
      const block = await client.getBlock({ blockNumber });
      if (block.number !== blockNumber) throw new Error("Withdrawal block does not match the requested block.");
      const previous = cache.getQueryData<WithdrawalSnapshot>(queryKey);
      const observedAt = previous?.blockNumber === blockNumber ? previous.observedAt : performance.now();
      const requests = await readPendingStakingWithdrawals(client, account, blockNumber);
      checkBlock();
      return { blockNumber, timestamp: block.timestamp, observedAt, checkedAt: performance.now(), requests };
    },
  });
}
