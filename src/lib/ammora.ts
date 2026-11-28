import {
  AmmoraSwapClient,
  AmmoraDeploymentAttestationError,
  attestAmmoraDeployment,
  createAmmoraDeploymentSource,
  discoverAmmoraPools,
  giwaSepoliaAutoRoute,
  giwaSepoliaAutoRouteDeployment,
  giwaSepoliaAutoRouteDeploymentCatalog,
  giwaSepoliaAutoRoutePoolProfiles,
  type AmmoraAmmPoolMetrics,
  type AmmoraAmmUserPosition,
  type AmmoraIndexedRecord,
  type AmmoraPoolMetrics,
  type AmmoraSwapModel,
} from "@ammora-protocol/sdk";
import { getAddress, type Address, type PublicClient } from "viem";
import { GIWA_CHAIN_ID } from "./chain";
import { publicClient } from "./web3";
import { TAMM_ADDRESS, WRAPPED_NATIVE_ADDRESS } from "./tokens";

export { NATIVE_TOKEN_KEY, TAMM_ADDRESS, WRAPPED_NATIVE_ADDRESS } from "./tokens";

export type AmmoraPoolOption = Pick<
  AmmoraAmmPoolMetrics,
  "poolAddress" | "baseToken" | "quoteToken"
> & {
  poolType: AmmoraAmmPoolMetrics["poolType"] | "DBC";
};

export type AmmoraIndexedALMMPosition = {
  tokenId: string;
  poolAddress: Address;
  baseToken: Address;
  quoteToken: Address;
};

export type AmmoraDataResponse = {
  pools: AmmoraAmmPoolMetrics[];
  almmPools: AmmoraPoolMetrics[];
  tokens: Address[];
  positions: AmmoraAmmUserPosition[];
  almmPositions: AmmoraIndexedALMMPosition[];
  activity: AmmoraIndexedRecord[];
  errors: Record<string, string>;
  error: string | null;
  availability: "available" | "empty" | "partial" | "stale" | "unavailable" | "invalid";
  dataSource: "ammora-indexer" | "rpc" | "mixed";
  retrievedAt: string;
  stale: boolean;
  blockNumber: string | null;
};

const swapClients = new Map<number, Promise<AmmoraSwapClient>>();
const poolDiscoveries = new Map<number, Promise<AmmoraPoolOption[]>>();
const poolDiscoveryDetails = new Map<number, Promise<AmmoraPoolDiscoveryResult>>();
const poolDiscoveryTimes = new Map<number, number>();
let poolDiscoveryCheckpoint: bigint | null = null;
const poolDiscoveryKnownPools = new Map<string, AmmoraPoolOption>();

export type AmmoraPoolDiscoveryResult = {
  pools: AmmoraPoolOption[];
  status: "available" | "partial" | "unavailable";
  coverage: "recent-only";
  fromBlock: string;
  toBlock: string | null;
  retrievedAt: string;
  durationMs: number;
  discoveredCount: number;
  verifiedCount: number;
  reason: string | null;
};
export type AmmoraAttestationStatus = "pending" | "verified" | "failed" | "unavailable" | "expired";
export type AmmoraAttestationResult = {
  status: AmmoraAttestationStatus;
  retrievedAt: number;
  chainId: number;
  reason: string | null;
};

let attestationResult: AmmoraAttestationResult | null = null;
let attestationPromise: Promise<AmmoraAttestationResult> | null = null;
const ATTESTATION_VALIDITY_MS = 10 * 60_000;

export async function attestGiwaDeployment(): Promise<AmmoraAttestationResult> {
  const now = Date.now();
  if (
    attestationResult?.status === "verified" &&
    attestationResult.chainId === GIWA_CHAIN_ID &&
    now - attestationResult.retrievedAt < ATTESTATION_VALIDITY_MS
  ) {
    return attestationResult;
  }
  if (
    attestationResult?.status === "failed" &&
    now - attestationResult.retrievedAt < 30_000
  ) {
    return attestationResult;
  }
  if (
    attestationResult?.status === "verified" &&
    attestationResult.chainId === GIWA_CHAIN_ID &&
    now - attestationResult.retrievedAt >= ATTESTATION_VALIDITY_MS
  ) {
    attestationResult = {
      status: "expired",
      retrievedAt: now,
      chainId: GIWA_CHAIN_ID,
      reason: "Ammora deployment attestation expired.",
    };
  }
  if (attestationPromise) return attestationPromise;

  attestationPromise = (async () => {
    attestationResult = {
      status: "pending",
      retrievedAt: now,
      chainId: GIWA_CHAIN_ID,
      reason: null,
    };
    try {
      const chainId = await publicClient.getChainId();
      if (chainId !== GIWA_CHAIN_ID) {
        attestationResult = {
          status: "failed",
          retrievedAt: Date.now(),
          chainId,
          reason: `Attestation requires GIWA Sepolia (chain ${GIWA_CHAIN_ID}).`,
        };
        return attestationResult;
      }
      const source = createAmmoraDeploymentSource([giwaSepoliaAutoRouteDeployment]);
      await attestAmmoraDeployment({
        source,
        chainId: GIWA_CHAIN_ID,
        providers: [{ id: "giwa-primary", client: publicClient }],
      });
      attestationResult = {
        status: "verified",
        retrievedAt: Date.now(),
        chainId: GIWA_CHAIN_ID,
        reason: null,
      };
    } catch (error) {
      const reason = error instanceof AmmoraDeploymentAttestationError
        ? error.evidence.failure.reason
        : error instanceof Error
          ? "Deployment attestation could not be completed."
          : "Deployment attestation is unavailable.";
      attestationResult = {
        status: "failed",
        retrievedAt: Date.now(),
        chainId: GIWA_CHAIN_ID,
        reason,
      };
    }
    return attestationResult;
  })();
  try {
    return await attestationPromise;
  } finally {
    attestationPromise = null;
  }
}

export function invalidateGiwaAttestation(reason: string): void {
  attestationPromise = null;
  attestationResult = {
    status: "failed",
    retrievedAt: Date.now(),
    chainId: GIWA_CHAIN_ID,
    reason,
  };
}

export async function assertAmmoraWriteAllowed(): Promise<void> {
  const result = await attestGiwaDeployment();
  if (result.status !== "verified") {
    throw new Error(result.reason ?? "Ammora deployment verification is required before protocol writes.");
  }
}

export function ammoraAttestedStaticTargets(): Address[] {
  const contracts = giwaSepoliaAutoRouteDeployment.contracts;
  return [
    contracts.launch.factory,
    contracts.launch.firstBuyExecutor,
    contracts.launch.configRegistry,
    contracts.launch.graduationAdapter,
    contracts.launch.concentratedFactory,
    contracts.launch.concentratedPositionManager,
    contracts.launch.compoundingFactory,
    contracts.liquidityMarketMaker.factory,
    contracts.liquidityMarketMaker.positionManager,
    contracts.liquidityMarketMaker.binLens,
    contracts.liquidityMarketMaker.zapRouter,
    contracts.routers.native,
    contracts.routers.executionRegistry,
    contracts.routers.zap,
  ];
}

export function assertAmmoraStaticTarget(
  address: Address,
  label = "transaction target",
  additionalTargets: readonly Address[] = [],
): void {
  const targets = [...ammoraAttestedStaticTargets(), ...additionalTargets];
  if (!targets.some((candidate) => candidate.toLowerCase() === address.toLowerCase())) {
    throw new Error(`Unverified Ammora ${label}.`);
  }
}

export async function fetchAmmoraData(options: {
  owner?: Address;
  pool?: Address;
  scope?: "all" | "positions" | "activity";
  signal?: AbortSignal;
} = {}): Promise<AmmoraDataResponse> {
  const query = new URLSearchParams();
  if (options.owner) query.set("owner", options.owner);
  if (options.pool) query.set("pool", options.pool);
  if (options.scope && options.scope !== "all") query.set("scope", options.scope);
  const response = await fetch(`/api/ammora${query.size ? `?${query}` : ""}`, {
    signal: options.signal,
    cache: "no-store",
  });
  const payload = (await response.json()) as AmmoraDataResponse;
  if (!response.ok) {
    throw new Error(
      payload.error ??
        payload.errors?.request ??
        `Ammora data request failed with HTTP ${response.status}.`,
    );
  }
  return payload;
}

export function discoverGiwaOnchainPools(): Promise<AmmoraPoolOption[]> {
  return discoverGiwaOnchainPoolsDetailed().then((result) => result.pools);
}

export function discoverGiwaOnchainPoolsDetailed(): Promise<AmmoraPoolDiscoveryResult> {
  const cached = poolDiscoveryDetails.get(GIWA_CHAIN_ID);
  const cachedAt = poolDiscoveryTimes.get(GIWA_CHAIN_ID) ?? 0;
  if (cached && Date.now() - cachedAt < 5 * 60_000) return cached;
  if (cached) poolDiscoveryDetails.delete(GIWA_CHAIN_ID);

  const startedAt = Date.now();
  const discovering = (async (): Promise<AmmoraPoolDiscoveryResult> => {
    let latestBlock: bigint;
    let fromBlock: bigint;
    try {
    latestBlock = await Promise.race([
      publicClient.getBlockNumber(),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("GIWA RPC pool discovery timed out.")), 12_000),
      ),
    ]);
    const chainId = await publicClient.getChainId();
    if (chainId !== GIWA_CHAIN_ID) {
      throw new Error(`On-chain discovery requires GIWA Sepolia (chain ${GIWA_CHAIN_ID}).`);
    }
      const requestedLatest = poolDiscoveryCheckpoint && poolDiscoveryCheckpoint < latestBlock
        ? latestBlock
        : latestBlock;
      fromBlock = poolDiscoveryCheckpoint
        ? poolDiscoveryCheckpoint
        : (latestBlock > 100_000n ? latestBlock - 100_000n : giwaSepoliaAutoRouteDeployment.startBlock);
      if (fromBlock > requestedLatest) fromBlock = requestedLatest;
    } catch (error) {
      return {
        pools: [],
        status: "unavailable",
        coverage: "recent-only",
        fromBlock: giwaSepoliaAutoRouteDeployment.startBlock.toString(),
        toBlock: null,
        retrievedAt: new Date().toISOString(),
        durationMs: Date.now() - startedAt,
        discoveredCount: 0,
        verifiedCount: 0,
        reason: error instanceof Error ? error.message : "RPC pool discovery is unavailable.",
      };
    }

    let discovered: Awaited<ReturnType<typeof discoverAmmoraPools>>;
    try {
      discovered = await Promise.race([
        discoverAmmoraPools({
          clients: [publicClient],
          deployment: giwaSepoliaAutoRoute,
          fromBlock,
          toBlock: latestBlock,
          initialWindow: 10_000n,
          minimumWindow: 1_000n,
          maximumWindow: 10_000n,
          retriesPerClient: 2,
          retryBaseDelayMs: 150,
        }),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("GIWA RPC pool discovery exceeded its deadline.")), 60_000),
        ),
      ]);
    } catch (error) {
      return {
        pools: [],
        status: "partial",
        coverage: "recent-only",
        fromBlock: fromBlock.toString(),
        toBlock: null,
        retrievedAt: new Date().toISOString(),
        durationMs: Date.now() - startedAt,
        discoveredCount: 0,
        verifiedCount: 0,
        reason: error instanceof Error ? error.message : "RPC pool discovery timed out.",
      };
    }
    poolDiscoveryCheckpoint = latestBlock;
    const deduplicated = new Map<string, AmmoraPoolOption>();
    for (const pool of discovered) {
      const poolType: AmmoraPoolOption["poolType"] | null =
        pool.model === "dbc"
          ? "DBC"
          : pool.model === "concentrated"
            ? "ARLORA_CONCENTRATED_V3"
            : pool.model === "compounding"
              ? "ARLORA_COMPOUNDING_V3"
              : pool.model === "almm"
                ? "ARL"
                : null;
      if (!poolType) continue;
      deduplicated.set(pool.pool.toLowerCase(), {
        poolAddress: pool.pool,
        baseToken: pool.baseToken,
        quoteToken: pool.quoteToken,
        poolType,
      });
    }
    const candidates = Array.from(deduplicated.values());
    const verified: AmmoraPoolOption[] = [];
    const concurrency = 6;
    for (let index = 0; index < candidates.length; index += concurrency) {
      const batch = candidates.slice(index, index + concurrency);
      const results = await Promise.all(batch.map(async (pool) => {
        try {
          const bytecode = await publicClient.getBytecode({ address: pool.poolAddress });
          return bytecode && bytecode !== "0x" ? pool : null;
        } catch {
          return null;
        }
      }));
      verified.push(...results.filter((pool): pool is AmmoraPoolOption => pool !== null));
    }
    for (const pool of verified) {
      poolDiscoveryKnownPools.set(pool.poolAddress.toLowerCase(), pool);
    }
    const mergedPools = poolDiscoveryCheckpoint === latestBlock
      ? Array.from(poolDiscoveryKnownPools.values())
      : verified;
    return {
      pools: mergedPools,
      status: "available",
      coverage: "recent-only",
      fromBlock: fromBlock.toString(),
      toBlock: latestBlock.toString(),
      retrievedAt: new Date().toISOString(),
      durationMs: Date.now() - startedAt,
      discoveredCount: poolDiscoveryKnownPools.size,
      verifiedCount: mergedPools.length,
      reason: null,
    };
  })();
  poolDiscoveryDetails.set(GIWA_CHAIN_ID, discovering as Promise<AmmoraPoolDiscoveryResult>);
  poolDiscoveries.set(GIWA_CHAIN_ID, discovering.then((result) => result.pools));
  poolDiscoveryTimes.set(GIWA_CHAIN_ID, Date.now());
  return discovering;
}

export function createGiwaSwapClient(
  client: PublicClient = publicClient,
): Promise<AmmoraSwapClient> {
  const chainId = client.chain?.id;
  if (chainId !== GIWA_CHAIN_ID) {
    throw new Error(`Swap client requires GIWA Sepolia (chain ${GIWA_CHAIN_ID}).`);
  }
  const cached = swapClients.get(chainId);
  if (cached) return cached;

  const creating = AmmoraSwapClient.create(client, {
    deploymentCatalog: giwaSepoliaAutoRouteDeploymentCatalog,
    factoryProfiles: giwaSepoliaAutoRoutePoolProfiles,
  });
  swapClients.set(chainId, creating);
  void creating.catch(() => {
    if (swapClients.get(chainId) === creating) swapClients.delete(chainId);
  });
  return creating;
}

export function poolModel(pool: { poolType: AmmoraPoolOption["poolType"] }): AmmoraSwapModel | null {
  switch (pool.poolType) {
    case "DBC":
      return "dbc";
    case "ARL":
      return "almm";
    case "ARLORA_CONCENTRATED_V3":
      return "concentrated";
    case "ARLORA_COMPOUNDING_V3":
    case "ARL_COMPOUNDING":
      return "compounding";
    default:
      return null;
  }
}

export function shortAddress(address: Address | string): string {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

export function tokenLabel(address: Address): string {
  if (address.toLowerCase() === WRAPPED_NATIVE_ADDRESS.toLowerCase()) {
    return "WETH";
  }
  if (getAddress(address) === TAMM_ADDRESS) {
    return "tAMM";
  }
  return shortAddress(address);
}

export async function readTokenDecimals(
  address: Address,
  client: PublicClient = publicClient,
): Promise<number> {
  const decimals = await client.readContract({
    address,
    abi: [
      {
        type: "function",
        name: "decimals",
        stateMutability: "view",
        inputs: [],
        outputs: [{ type: "uint8" }],
      },
    ],
    functionName: "decimals",
  });
  if (decimals > 36) throw new Error("Token decimals are outside the supported range.");
  return decimals;
}

export async function readTokenSymbol(address: Address): Promise<string | null> {
  try {
    const symbol = await publicClient.readContract({
      address,
      abi: [
        {
          type: "function",
          name: "symbol",
          stateMutability: "view",
          inputs: [],
          outputs: [{ type: "string" }],
        },
      ],
      functionName: "symbol",
    });
    return /^[a-zA-Z0-9._-]{1,14}$/.test(symbol) ? symbol : null;
  } catch {
    return null;
  }
}

export async function readTokenName(address: Address): Promise<string | null> {
  try {
    const name = await publicClient.readContract({
      address,
      abi: [
        {
          type: "function",
          name: "name",
          stateMutability: "view",
          inputs: [],
          outputs: [{ type: "string" }],
        },
      ],
      functionName: "name",
    });
    return name.trim().slice(0, 40) || null;
  } catch {
    return null;
  }
}
