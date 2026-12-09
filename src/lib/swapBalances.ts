import { skipToken, type QueryClient } from "@tanstack/react-query";
import type { Address, PublicClient } from "viem";
import { GIWA_CHAIN_ID } from "./chain.ts";
import { erc20Abi, NATIVE_TOKEN_KEY, TOKEN_CONFIGS } from "./tokens.ts";

type BalanceSnapshot = { amount: bigint; blockNumber: bigint };
const retryDelays = [200, 400, 800, 1_500, 2_500] as const;
const pendingReads = new WeakMap<PublicClient, Map<string, Promise<bigint>>>();

export function swapReceiptBlockKey(account?: Address, chainId?: number) {
  return ["swap-receipt-block", chainId, account?.toLowerCase()] as const;
}

export function getSwapReceiptBlock(cache: QueryClient, account?: Address, chainId?: number): bigint {
  return cache.getQueryData<bigint>(swapReceiptBlockKey(account, chainId)) ?? 0n;
}

export function swapReceiptBlockOptions(account?: Address, chainId?: number) {
  return { queryKey: swapReceiptBlockKey(account, chainId), queryFn: skipToken, initialData: 0n, gcTime: Infinity } as const;
}

function balanceKey(account: Address | undefined, chainId: number | undefined, token: string) {
  return ["swap-balance", chainId, account?.toLowerCase(), token.toLowerCase()] as const;
}

export function getSwapBalance(cache: QueryClient, account: Address, chainId: number, token: string) {
  return cache.getQueryData<BalanceSnapshot>(balanceKey(account, chainId, token));
}

function readOnce(client: PublicClient, key: string, read: () => Promise<bigint>) {
  let reads = pendingReads.get(client);
  if (!reads) {
    reads = new Map();
    pendingReads.set(client, reads);
  }
  const existing = reads.get(key);
  if (existing) return existing;
  const pending = read().finally(() => reads.delete(key));
  reads.set(key, pending);
  return pending;
}

export function swapBalanceOptions(
  cache: QueryClient,
  client: PublicClient,
  account: Address | undefined,
  chainId: number | undefined,
  token: string,
) {
  const queryKey = balanceKey(account, chainId, token);
  const confirmedBlock = () => getSwapReceiptBlock(cache, account, chainId);
  const cachedBlock = () => cache.getQueryData<BalanceSnapshot>(queryKey)?.blockNumber ?? 0n;

  return {
    queryKey,
    enabled: Boolean(account && chainId === GIWA_CHAIN_ID),
    staleTime: 0,
    retry: false as const,
    refetchOnWindowFocus: true,
    refetchInterval: (query: { state: { status: string } }) =>
      query.state.status === "error" && cachedBlock() < confirmedBlock() ? 5_000 : false as const,
    async queryFn(): Promise<BalanceSnapshot> {
      if (!account || chainId !== GIWA_CHAIN_ID) throw new Error("GIWA wallet unavailable.");
      // Finish a receipt refresh even if the last observer leaves Swap.
      // A new receipt cancels publication of the old query and supersedes its retry loop.
      const receiptBlock = confirmedBlock();
      function checkReceipt() {
        if (receiptBlock !== confirmedBlock()) throw new Error("A newer receipt requires a fresh balance.");
      }
      for (let attempt = 0; ; attempt++) {
        checkReceipt();
        try {
          const minimum = cachedBlock();
          const blockNumber = attempt === 0 && receiptBlock > minimum
            ? receiptBlock
            : await readOnce(client, "head", () => client.getBlockNumber({ cacheTime: 0 }));
          checkReceipt();
          if (blockNumber < receiptBlock || blockNumber < cachedBlock()) {
            throw new Error("RPC head is behind the balance snapshot.");
          }
          const readKey = [account.toLowerCase(), token.toLowerCase(), blockNumber].join(":");
          const amount = await readOnce(client, readKey, () => token === NATIVE_TOKEN_KEY
            ? client.getBalance({ address: account, blockNumber })
            : client.readContract({ address: token as Address, abi: erc20Abi,
                functionName: "balanceOf", args: [account], blockNumber }));
          checkReceipt();
          if (blockNumber < cachedBlock()) throw new Error("A newer balance snapshot is required.");
          return { amount, blockNumber };
        } catch (error) {
          checkReceipt();
          if (attempt >= retryDelays.length) throw error;
          await new Promise(resolve => setTimeout(resolve, retryDelays[attempt]));
        }
      }
    },
  };
}

export async function synchronizeSwapBalances(
  cache: QueryClient,
  client: PublicClient,
  account: Address,
  chainId: number,
  blockNumber: bigint,
) {
  if (chainId !== GIWA_CHAIN_ID || blockNumber <= getSwapReceiptBlock(cache, account, chainId)) return;
  cache.setQueryData(swapReceiptBlockKey(account, chainId), blockNumber);
  const queries = TOKEN_CONFIGS.map(token => swapBalanceOptions(cache, client, account, chainId, token.address));
  await Promise.all(queries.map(({ queryKey }) => cache.cancelQueries({ queryKey, exact: true })));
  if (getSwapReceiptBlock(cache, account, chainId) !== blockNumber) return;
  await Promise.allSettled(queries.map(options => cache.fetchQuery(options)));
}
