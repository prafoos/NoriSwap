import {
  AmmoraSwapClient,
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
};

const swapClients = new Map<number, Promise<AmmoraSwapClient>>();
const poolDiscoveries = new Map<number, Promise<AmmoraPoolOption[]>>();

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
  const cached = poolDiscoveries.get(GIWA_CHAIN_ID);
  if (cached) return cached;

  const discovering = (async () => {
    const latestBlock = await publicClient.getBlockNumber();
    const fromBlock = giwaSepoliaAutoRouteDeployment.startBlock;
    if (fromBlock > latestBlock) return [];

    const discovered = await discoverAmmoraPools({
      clients: [publicClient],
      deployment: giwaSepoliaAutoRoute,
      fromBlock,
      toBlock: latestBlock,
      initialWindow: 10_000n,
      maximumWindow: 10_000n,
    });
    return discovered.flatMap((pool) => {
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
      return poolType
        ? [{
            poolAddress: pool.pool,
            baseToken: pool.baseToken,
            quoteToken: pool.quoteToken,
            poolType,
          }]
        : [];
    });
  })();
  poolDiscoveries.set(GIWA_CHAIN_ID, discovering);
  void discovering.catch(() => {
    if (poolDiscoveries.get(GIWA_CHAIN_ID) === discovering) {
      poolDiscoveries.delete(GIWA_CHAIN_ID);
    }
  });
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
