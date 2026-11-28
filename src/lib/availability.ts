export type AmmoraDataAvailability =
  | "available"
  | "empty"
  | "partial"
  | "stale"
  | "unavailable"
  | "invalid";

export type CacheEntry<T> = {
  value: T;
  retrievedAt: number;
};

export type CachePolicy = {
  freshMs: number;
  staleMs: number;
  maxEntries: number;
};

export const DEFAULT_AMMORA_CACHE_POLICY: CachePolicy = {
  freshMs: 15_000,
  staleMs: 5 * 60_000,
  maxEntries: 64,
};

export function readBoundedCache<T>(
  cache: Map<string, CacheEntry<T>>,
  key: string,
  now: number,
  policy: CachePolicy,
): { value: T; stale: boolean } | null {
  const entry = cache.get(key);
  if (!entry) return null;
  const age = now - entry.retrievedAt;
  if (age > policy.staleMs) {
    cache.delete(key);
    return null;
  }
  return { value: entry.value, stale: age > policy.freshMs };
}

export function writeBoundedCache<T>(
  cache: Map<string, CacheEntry<T>>,
  key: string,
  value: T,
  now: number,
  policy: CachePolicy,
): void {
  cache.set(key, { value, retrievedAt: now });
  while (cache.size > policy.maxEntries) {
    const oldest = cache.keys().next().value as string | undefined;
    if (!oldest) break;
    cache.delete(oldest);
  }
}

export function ownerCacheScope(owner?: string): string {
  return owner?.toLowerCase() ?? "public";
}

export function deriveAvailability(
  requestedSourceCount: number,
  failedSourceCount: number,
  resultCount: number,
): AmmoraDataAvailability {
  if (failedSourceCount > 0) {
    return failedSourceCount < requestedSourceCount ? "partial" : "unavailable";
  }
  return resultCount === 0 ? "empty" : "available";
}

export function assertTransactionGuard(
  chainId: number | undefined,
  status: "pending" | "verified" | "failed" | "unavailable" | "expired",
  retrievedAt: number,
  now = Date.now(),
  validityMs = 10 * 60_000,
): void {
  if (chainId !== 91342) throw new Error("Ammora protocol writes require GIWA Sepolia.");
  if (status !== "verified") throw new Error("Ammora deployment verification is required.");
  if (now - retrievedAt >= validityMs) throw new Error("Ammora deployment attestation expired.");
}

export function computeDiscoveryWindow(
  latestBlock: bigint,
  checkpoint: bigint | null,
  deploymentStartBlock: bigint,
  windowBlocks = 100_000n,
): { fromBlock: bigint; incremental: boolean } {
  if (checkpoint !== null) {
    return { fromBlock: checkpoint > deploymentStartBlock ? checkpoint : deploymentStartBlock, incremental: true };
  }
  const start = latestBlock > windowBlocks ? latestBlock - windowBlocks : deploymentStartBlock;
  return { fromBlock: start > deploymentStartBlock ? start : deploymentStartBlock, incremental: false };
}

export function nextAdaptiveWindow(
  current: bigint,
  rangeLimitError: boolean,
  minimum = 1_000n,
): bigint {
  if (!rangeLimitError) return current;
  const reduced = current / 2n;
  return reduced < minimum ? minimum : reduced;
}

export function deduplicatePoolAddresses<T extends { poolAddress: string }>(pools: readonly T[]): T[] {
  return Array.from(new Map(pools.map((pool) => [pool.poolAddress.toLowerCase(), pool])).values());
}

export function isValidPoolAddress(address: string): boolean {
  return /^0x[0-9a-fA-F]{40}$/.test(address);
}

export type AttestationLifecycle =
  | "pending"
  | "verified"
  | "failed"
  | "unavailable"
  | "expired";

export function validateOperationTarget(
  target: string,
  verifiedTargets: readonly string[],
): boolean {
  if (!isValidPoolAddress(target)) return false;
  const normalized = target.toLowerCase();
  return verifiedTargets.some((candidate) => candidate.toLowerCase() === normalized);
}

export function validateAttestedApprovalSpender(
  spender: string,
  attestedTargets: readonly string[],
): boolean {
  return validateOperationTarget(spender, attestedTargets);
}

export function isAttestationUsable(
  status: AttestationLifecycle,
  chainId: number | undefined,
  retrievedAt: number,
  now = Date.now(),
  validityMs = 10 * 60_000,
): boolean {
  return (
    chainId === 91342 &&
    status === "verified" &&
    now - retrievedAt >= 0 &&
    now - retrievedAt < validityMs
  );
}
