import { queryOptions, type QueryClient } from "@tanstack/react-query";
import { decodeFunctionResult, encodeFunctionData, type Address, type PublicClient } from "viem";
import { GIWA_STAKING_CHAIN_ID, TAMM_STAKING_CONTRACT, tammStakingAbi } from "./ammoraStaking.ts";

export const STAKING_REWARDS_INTERVAL = 5_000;
type RewardsSnapshot = { blockNumber: bigint; amount: bigint };

export function stakingRewardsOptions(
  cache: QueryClient,
  client: PublicClient,
  account: Address | undefined,
  chainId: number | undefined,
  minimumBlock: () => bigint,
  receiptBlock?: bigint,
) {
  const queryKey = ["staking-rewards", chainId, account?.toLowerCase()] as const;
  const cachedBlock = () => cache.getQueryData<RewardsSnapshot>(queryKey)?.blockNumber ?? 0n;
  return queryOptions<RewardsSnapshot, Error, RewardsSnapshot, typeof queryKey>({
    queryKey,
    enabled: Boolean(account && chainId === GIWA_STAKING_CHAIN_ID),
    staleTime: 0,
    retry: 2,
    retryDelay: failure => 250 * 2 ** failure,
    async queryFn({ signal }): Promise<RewardsSnapshot> {
      if (!account || chainId !== GIWA_STAKING_CHAIN_ID) throw new Error("GIWA wallet unavailable.");
      const requestOptions = { signal, retryCount: 0 };
      const blockNumber = receiptBlock !== undefined && receiptBlock >= minimumBlock() && receiptBlock >= cachedBlock()
        ? receiptBlock
        : BigInt(await client.request({ method: "eth_blockNumber" }, requestOptions));
      function checkBlock() {
        signal.throwIfAborted();
        if (blockNumber < minimumBlock() || blockNumber < cachedBlock()) {
          throw new Error("RPC block is behind the confirmed staking rewards.");
        }
      }
      checkBlock();
      const call = { abi: tammStakingAbi, functionName: "claimable", args: [account] } as const;
      const { data } = await client.call({
        to: TAMM_STAKING_CONTRACT, blockNumber, data: encodeFunctionData(call), requestOptions,
      });
      checkBlock();
      return { blockNumber, amount: decodeFunctionResult({ ...call, data: data ?? "0x" }) };
    },
  });
}

export async function refreshStakingRewards(
  cache: QueryClient,
  options: ReturnType<typeof stakingRewardsOptions>,
) {
  if (!options.enabled) return;
  // fetchQuery shares an in-flight read across manual refreshes and timer ticks.
  await cache.fetchQuery(options).catch(() => {}); // Keep the last confirmed result after RPC errors.
}

export async function refreshStakingRewardsAfterReceipt(
  cache: QueryClient,
  options: ReturnType<typeof stakingRewardsOptions>,
) {
  // Abort a pre-receipt read before starting the receipt-bound read for this wallet.
  await cache.cancelQueries({ queryKey: options.queryKey, exact: true });
  await refreshStakingRewards(cache, options);
}

export function scheduleStakingRewards(
  page: Pick<Document, "visibilityState" | "addEventListener" | "removeEventListener">,
  refresh: () => void,
) {
  let timer: ReturnType<typeof setInterval> | undefined;
  function updateVisibility() {
    if (page.visibilityState !== "visible") {
      clearInterval(timer);
      timer = undefined;
    } else if (timer === undefined) {
      refresh();
      timer = setInterval(refresh, STAKING_REWARDS_INTERVAL);
    }
  }
  page.addEventListener("visibilitychange", updateVisibility);
  updateVisibility();
  return () => {
    clearInterval(timer);
    page.removeEventListener("visibilitychange", updateVisibility);
  };
}
