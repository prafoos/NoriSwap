import {
  AmmoraDataApiClient,
  type AmmoraAmmPoolMetrics,
  type AmmoraAmmUserPosition,
  type AmmoraIndexedRecord,
  type AmmoraPoolMetrics,
} from "@ammora-protocol/sdk";
import { isAddress, type Address } from "viem";
import type { AmmoraDataResponse, AmmoraIndexedALMMPosition } from "@/lib/ammora";
import { TAMM_ADDRESS, WRAPPED_NATIVE_ADDRESS } from "@/lib/tokens";

const DATA_API_URL = "https://ammora-giwa-sepolia-data.fly.dev";
const REQUEST_TIMEOUT_MS = 5_000;
export const maxDuration = 55;

type DataApiResponse = {
  ok: boolean;
  status: number;
  statusText: string;
  json(): Promise<unknown>;
  text(): Promise<string>;
};

async function fetchWithTimeout(
  input: string,
  init?: RequestInit,
): Promise<DataApiResponse> {
  const parentSignal = init?.signal;
  if (parentSignal?.aborted) {
    throw new Error("Ammora data request was cancelled.");
  }

  const controller = new AbortController();
  let timedOut = false;
  const abortFromParent = () => controller.abort(parentSignal?.reason);
  parentSignal?.addEventListener("abort", abortFromParent, { once: true });
  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, REQUEST_TIMEOUT_MS);

  try {
    const response = await fetch(input, {
      ...init,
      cache: "no-store",
      signal: controller.signal,
    });
    const body = await response.text();
    return {
      ok: response.ok,
      status: response.status,
      statusText: response.statusText,
      json: async () => JSON.parse(body) as unknown,
      text: async () => body,
    };
  } catch (error) {
    if (parentSignal?.aborted) {
      throw new Error("Ammora data request was cancelled.");
    }
    if (timedOut) {
      throw new Error(`Ammora Data API request timed out after ${REQUEST_TIMEOUT_MS / 1_000} seconds.`);
    }
    throw error instanceof Error ? error : new Error("Ammora Data API request failed.");
  } finally {
    clearTimeout(timeout);
    parentSignal?.removeEventListener("abort", abortFromParent);
  }
}

const dataClient = new AmmoraDataApiClient(DATA_API_URL, fetchWithTimeout);

async function capture<T>(
  errors: Record<string, string>,
  key: string,
  fallback: T,
  request: () => Promise<T>,
): Promise<T> {
  try {
    return await request();
  } catch (error) {
    const apiError = error as { status?: unknown; body?: unknown };
    const status =
      typeof apiError.status === "number" ? `HTTP ${apiError.status}: ` : "";
    const body =
      apiError.body && typeof apiError.body === "object"
        ? JSON.stringify(apiError.body)
        : typeof apiError.body === "string"
          ? apiError.body
          : "";
    errors[key] = `${status}${body || (error instanceof Error ? error.message : "The data request failed.")}`;
    return fallback;
  }
}

function summarizeErrors(errors: Record<string, string>): string | null {
  const entries = Object.entries(errors);
  return entries.length
    ? entries.map(([source, message]) => `${source}: ${message}`).join(" · ")
    : null;
}

function jsonResponse(data: AmmoraDataResponse, status = 200): Response {
  return new Response(
    JSON.stringify(data, (_key, value: unknown) =>
      typeof value === "bigint" ? value.toString() : value,
    ),
    {
      status,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      },
    },
  );
}

export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const scope = url.searchParams.get("scope") ?? "all";
  const ownerValue = url.searchParams.get("owner");
  const poolValue = url.searchParams.get("pool");

  if (!["all", "positions", "activity"].includes(scope)) {
    return jsonResponse({
      pools: [],
      almmPools: [],
      tokens: [],
      positions: [],
      almmPositions: [],
      activity: [],
      errors: { request: "Unsupported Ammora data request scope." },
      error: "Unsupported Ammora data request scope.",
    }, 400);
  }
  if (ownerValue && !isAddress(ownerValue)) {
    return jsonResponse({
      pools: [],
      almmPools: [],
      tokens: [],
      positions: [],
      almmPositions: [],
      activity: [],
      errors: { request: "The owner address is invalid." },
      error: "The owner address is invalid.",
    }, 400);
  }
  if (poolValue && !isAddress(poolValue)) {
    return jsonResponse({
      pools: [],
      almmPools: [],
      tokens: [],
      positions: [],
      almmPositions: [],
      activity: [],
      errors: { request: "The pool address is invalid." },
      error: "The pool address is invalid.",
    }, 400);
  }
  if (scope === "positions" && !ownerValue) {
    return jsonResponse({
      pools: [],
      almmPools: [],
      tokens: [],
      positions: [],
      almmPositions: [],
      activity: [],
      errors: { request: "An owner address is required for position discovery." },
      error: "An owner address is required for position discovery.",
    }, 400);
  }
  if (scope === "activity" && !poolValue) {
    return jsonResponse({
      pools: [],
      almmPools: [],
      tokens: [],
      positions: [],
      almmPositions: [],
      activity: [],
      errors: { request: "A pool address is required for activity discovery." },
      error: "A pool address is required for activity discovery.",
    }, 400);
  }

  const errors: Record<string, string> = {};
  let pools: AmmoraAmmPoolMetrics[] = [];
  let almmPools: AmmoraPoolMetrics[] = [];
  let positions: AmmoraAmmUserPosition[] = [];
  let almmPositions: AmmoraIndexedALMMPosition[] = [];
  let activity: AmmoraIndexedRecord[] = [];
  let launchTokens: Address[] = [];

  if (scope !== "activity") {
    const includePools = scope === "all";
    const includePositions = Boolean(ownerValue);
    const [poolSearchResult, poolGroupsResult, almmResult, launchesResult, positionResult, portfolioResult] = await Promise.all([
      includePools
        ? capture(errors, "pools", [], async () => {
            const result = await dataClient.searchAmmPools({
              chainId: 91_342n,
              limit: 50,
              sortBy: "tvl",
              direction: "desc",
              signal: request.signal,
            });
            return result.items
              .map((item) => item.metrics)
              .filter((pool) => pool.poolStatus === "ACTIVE");
          })
        : Promise.resolve([] as AmmoraAmmPoolMetrics[]),
      includePools
        ? capture(errors, "poolGroups", [], async () => {
            const result = await dataClient.getAmmPoolGroups({
              chainId: 91_342n,
              signal: request.signal,
            });
            return result.items.flatMap((group) =>
              group.items.filter((pool) => pool.poolStatus === "ACTIVE"),
            );
          })
        : Promise.resolve([] as AmmoraAmmPoolMetrics[]),
      includePools
        ? capture(errors, "almmPools", [], async () => {
            const result = await dataClient.searchALMMPools({
              chainId: 91_342n,
              limit: 50,
              sortBy: "tvl",
              direction: "desc",
              signal: request.signal,
            });
            return result.items.map((item) => item.metrics);
          })
        : Promise.resolve([] as AmmoraPoolMetrics[]),
      includePools
        ? capture(errors, "launches", [], async () => {
            const result = await dataClient.getLaunches({
              chainId: 91_342n,
              signal: request.signal,
            });
            return result.items.map((launch) => launch.address);
          })
        : Promise.resolve([] as Address[]),
      includePositions
        ? capture(errors, "positions", [], async () => {
            const result = await dataClient.getAmmUserPositions(
              91_342n,
              ownerValue as Address,
              request.signal,
            );
            return result.items;
          })
        : Promise.resolve([] as AmmoraAmmUserPosition[]),
      includePositions
        ? capture(errors, "almmPositions", [], async () => {
            const result = await dataClient.getPortfolio(
              91_342n,
              ownerValue as Address,
              request.signal,
            );
            return result.openPositions.slice(0, 100).map((position) => ({
              tokenId: position.tokenId,
              poolAddress: position.poolAddress,
              baseToken: position.baseToken,
              quoteToken: position.quoteToken,
            }));
          })
        : Promise.resolve([] as AmmoraIndexedALMMPosition[]),
    ]);
    pools = Array.from(
      new Map(
        [...poolSearchResult, ...poolGroupsResult].map((pool) => [
          pool.poolAddress.toLowerCase(),
          pool,
        ]),
      ).values(),
    );
    almmPools = almmResult;
    launchTokens = launchesResult;
    positions = positionResult;
    almmPositions = portfolioResult;

  }

  if (poolValue && (scope === "activity" || scope === "all")) {
    activity = await capture(errors, "activity", [], async () => {
      const result = await dataClient.getAmmPoolSwaps({
        chainId: 91_342n,
        poolAddress: poolValue as Address,
        signal: request.signal,
      });
      return result.items.slice(0, 20);
    });
  }

  const tokens = Array.from(
    new Set(
      [...pools, ...almmPools].flatMap((pool) => [
        pool.baseToken.toLowerCase(),
        pool.quoteToken.toLowerCase(),
      ]).concat(
        launchTokens.map((address) => address.toLowerCase()),
        [TAMM_ADDRESS.toLowerCase(), WRAPPED_NATIVE_ADDRESS.toLowerCase()],
      ),
    ),
  ).map((address) => address as Address);

  return jsonResponse({
    pools,
    almmPools,
    tokens,
    positions,
    almmPositions,
    activity,
    errors,
    error: summarizeErrors(errors),
  });
}
