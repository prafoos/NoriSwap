import {
  AmmoraDataApiClient,
  type AmmoraAmmPoolMetrics,
  type AmmoraAmmUserPosition,
  type AmmoraIndexedRecord,
  type AmmoraPoolMetrics,
} from "@ammora-protocol/sdk";
import { isAddress, type Address } from "viem";
import type { AmmoraDataResponse, AmmoraIndexedALMMPosition } from "@/lib/ammora";
import {
  DEFAULT_AMMORA_CACHE_POLICY,
  readBoundedCache,
  writeBoundedCache,
  type CacheEntry,
} from "@/lib/availability";
import { TAMM_ADDRESS, WRAPPED_NATIVE_ADDRESS } from "@/lib/tokens";

const DATA_API_URL = "https://ammora-giwa-sepolia-data.fly.dev";
const REQUEST_TIMEOUT_MS = 4_000;
const OVERALL_TIMEOUT_MS = 12_000;
const MAX_ATTEMPTS = 2;
export const maxDuration = 55;

type JsonResponse = {
  ok: boolean;
  status: number;
  statusText: string;
  json(): Promise<unknown>;
  text(): Promise<string>;
};

const cache = new Map<string, CacheEntry<AmmoraDataResponse>>();

function delay(attempt: number): Promise<void> {
  const base = 200 * (2 ** attempt);
  const jitter = Math.floor(Math.random() * 150);
  return new Promise((resolve) => setTimeout(resolve, base + jitter));
}

async function fetchWithTimeout(input: string, init?: RequestInit): Promise<JsonResponse> {
  let timedOut = false;
  const controller = new AbortController();
  const parent = init?.signal;
  if (parent?.aborted) throw new Error("Ammora data request was cancelled.");
  const abortFromParent = () => controller.abort(parent?.reason);
  parent?.addEventListener("abort", abortFromParent, { once: true });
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
    if (parent?.aborted) throw new Error("Ammora data request was cancelled.");
    if (timedOut) throw new Error(`Ammora Data API timed out after ${REQUEST_TIMEOUT_MS / 1_000} seconds.`);
    throw error instanceof Error ? error : new Error("Ammora Data API request failed.");
  } finally {
    clearTimeout(timeout);
    parent?.removeEventListener("abort", abortFromParent);
  }
}

async function retriedFetch(input: string, init?: RequestInit): Promise<JsonResponse> {
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    try {
      const response = await fetchWithTimeout(input, init);
      if (response.status === 429 || response.status >= 500) {
        if (attempt + 1 < MAX_ATTEMPTS) {
          await delay(attempt);
          continue;
        }
      }
      return response;
    } catch (error) {
      if (init?.signal?.aborted) throw error;
      if (attempt + 1 < MAX_ATTEMPTS) {
        await delay(attempt);
        continue;
      }
      throw error;
    }
  }
  throw new Error("Ammora Data API request failed.");
}

const dataClient = new AmmoraDataApiClient(DATA_API_URL, retriedFetch);

function errorCategory(error: unknown): "timeout" | "rpc" | "upstream" | "invalid" | "cancelled" {
  const message = error instanceof Error ? error.message : "";
  if (/cancel/i.test(message)) return "cancelled";
  if (/tim(e|ed)out/i.test(message) || /timeout/i.test(message)) return "timeout";
  const status = (error as { status?: unknown }).status;
  if (typeof status === "number" && status >= 400 && status < 500) return "invalid";
  if (typeof status === "number") return "upstream";
  return "upstream";
}

function safeError(error: unknown): string {
  const category = errorCategory(error);
  if (category === "timeout") return "The Ammora Data API timed out.";
  if (category === "invalid") return "The Ammora Data API rejected the request.";
  if (category === "cancelled") return "The Ammora Data API request was cancelled.";
  return "The Ammora Data API is temporarily unavailable.";
}

async function capture<T>(
  errors: Record<string, string>,
  categories: Record<string, string>,
  key: string,
  fallback: T,
  request: () => Promise<T>,
): Promise<T> {
  try {
    return await request();
  } catch (error) {
    categories[key] = errorCategory(error);
    errors[key] = safeError(error);
    return fallback;
  }
}

function emptyResponse(
  errors: Record<string, string> = {},
  availability: AmmoraDataResponse["availability"] = "unavailable",
): AmmoraDataResponse & { __status?: number } {
  return {
    pools: [],
    almmPools: [],
    tokens: [],
    positions: [],
    almmPositions: [],
    activity: [],
    errors,
    error: Object.values(errors)[0] ?? null,
    availability,
    dataSource: "ammora-indexer",
    retrievedAt: new Date().toISOString(),
    stale: false,
    blockNumber: null,
  };
}

function jsonResponse(data: AmmoraDataResponse, status = 200): Response {
  return new Response(
    JSON.stringify(data, (_key, value: unknown) =>
      typeof value === "bigint" ? value.toString() : value,
    ),
    { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } },
  );
}

export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const scope = url.searchParams.get("scope") ?? "all";
  const ownerValue = url.searchParams.get("owner");
  const poolValue = url.searchParams.get("pool");

  if (!["all", "positions", "activity"].includes(scope)) {
    return jsonResponse(emptyResponse({ request: "Unsupported Ammora data request scope." }, "invalid"), 400);
  }
  if (ownerValue && !isAddress(ownerValue)) {
    return jsonResponse(emptyResponse({ request: "The owner address is invalid." }, "invalid"), 400);
  }
  if (poolValue && !isAddress(poolValue)) {
    return jsonResponse(emptyResponse({ request: "The pool address is invalid." }, "invalid"), 400);
  }
  if (scope === "positions" && !ownerValue) {
    return jsonResponse(emptyResponse({ request: "An owner address is required for position discovery." }, "invalid"), 400);
  }
  if (scope === "activity" && !poolValue) {
    return jsonResponse(emptyResponse({ request: "A pool address is required for activity discovery." }, "invalid"), 400);
  }

  const cacheKey = `${scope}:${ownerValue?.toLowerCase() ?? "public"}:${poolValue?.toLowerCase() ?? "none"}`;
  const now = Date.now();
  const cached = readBoundedCache(cache, cacheKey, now, DEFAULT_AMMORA_CACHE_POLICY);

  const deadlineController = new AbortController();
  const parent = request.signal;
  const abortFromParent = () => deadlineController.abort(parent.reason);
  parent?.addEventListener("abort", abortFromParent, { once: true });
  const deadline = setTimeout(() => deadlineController.abort(), OVERALL_TIMEOUT_MS);

  try {
    const errors: Record<string, string> = {};
    const categories: Record<string, string> = {};
    let pools: AmmoraAmmPoolMetrics[] = [];
    let almmPools: AmmoraPoolMetrics[] = [];
    let positions: AmmoraAmmUserPosition[] = [];
    let almmPositions: AmmoraIndexedALMMPosition[] = [];
    let activity: AmmoraIndexedRecord[] = [];
    let launchTokens: Address[] = [];

    if (scope !== "activity") {
      const includePools = scope === "all";
      const includePositions = Boolean(ownerValue);
      const [
        poolSearchResult,
        poolGroupsResult,
        almmResult,
        launchesResult,
        positionResult,
        portfolioResult,
      ] = await Promise.all([
        includePools
          ? capture(errors, categories, "pools", [], () => dataClient.searchAmmPools({
              chainId: 91_342n, limit: 50, sortBy: "tvl", direction: "desc", signal: deadlineController.signal,
            }).then((result) => result.items.map((item) => item.metrics).filter((pool) => pool.poolStatus === "ACTIVE")))
          : Promise.resolve([] as AmmoraAmmPoolMetrics[]),
        includePools
          ? capture(errors, categories, "poolGroups", [], () => dataClient.getAmmPoolGroups({
              chainId: 91_342n, signal: deadlineController.signal,
            }).then((result) => result.items.flatMap((group) => group.items.filter((pool) => pool.poolStatus === "ACTIVE"))))
          : Promise.resolve([] as AmmoraAmmPoolMetrics[]),
        includePools
          ? capture(errors, categories, "almmPools", [], () => dataClient.searchALMMPools({
              chainId: 91_342n, limit: 50, sortBy: "tvl", direction: "desc", signal: deadlineController.signal,
            }).then((result) => result.items.map((item) => item.metrics)))
          : Promise.resolve([] as AmmoraPoolMetrics[]),
        includePools
          ? capture(errors, categories, "launches", [], () => dataClient.getLaunches({
              chainId: 91_342n, signal: deadlineController.signal,
            }).then((result) => result.items.map((launch) => launch.address)))
          : Promise.resolve([] as Address[]),
        includePositions
          ? capture(errors, categories, "positions", [], () => dataClient.getAmmUserPositions(
              91_342n, ownerValue as Address, deadlineController.signal,
            ).then((result) => result.items))
          : Promise.resolve([] as AmmoraAmmUserPosition[]),
        includePositions
          ? capture(errors, categories, "almmPositions", [], () => dataClient.getPortfolio(
              91_342n, ownerValue as Address, deadlineController.signal,
            ).then((result) => result.openPositions.slice(0, 100).map((position) => ({
              tokenId: position.tokenId,
              poolAddress: position.poolAddress,
              baseToken: position.baseToken,
              quoteToken: position.quoteToken,
            }))))
          : Promise.resolve([] as AmmoraIndexedALMMPosition[]),
      ]);
      pools = Array.from(new Map(
        [...poolSearchResult, ...poolGroupsResult].map((pool) => [pool.poolAddress.toLowerCase(), pool]),
      ).values());
      almmPools = almmResult;
      launchTokens = launchesResult;
      positions = positionResult;
      almmPositions = portfolioResult;
    }

    if (poolValue && (scope === "activity" || scope === "all")) {
      activity = await capture(errors, categories, "activity", [], () =>
        dataClient.getAmmPoolSwaps({
          chainId: 91_342n,
          poolAddress: poolValue as Address,
          signal: deadlineController.signal,
        }).then((result) => result.items.slice(0, 20)),
      );
    }

    const tokens = Array.from(new Set(
      [...pools, ...almmPools].flatMap((pool) => [pool.baseToken.toLowerCase(), pool.quoteToken.toLowerCase()])
        .concat(launchTokens.map((address) => address.toLowerCase()))
        .concat([TAMM_ADDRESS.toLowerCase(), WRAPPED_NATIVE_ADDRESS.toLowerCase()]),
    )).map((address) => address as Address);

    const hasRequestedSources = scope === "all" ? 4 : scope === "positions" ? 2 : 1;
    const failedSources = Object.keys(errors).length;
    let availability: AmmoraDataResponse["availability"];
    if (failedSources > 0) {
      availability = failedSources < hasRequestedSources ? "partial" : "unavailable";
    } else {
      availability =
        pools.length === 0 && almmPools.length === 0 && positions.length === 0 &&
        almmPositions.length === 0 && activity.length === 0
          ? "empty"
          : "available";
    }

    const response: AmmoraDataResponse = {
      pools,
      almmPools,
      tokens,
      positions,
      almmPositions,
      activity,
      errors,
      error: Object.values(errors)[0] ?? null,
      availability,
      dataSource: "ammora-indexer",
      retrievedAt: new Date().toISOString(),
      stale: false,
      blockNumber: null,
    };

    if (availability === "available" || availability === "empty" || availability === "partial") {
      writeBoundedCache(cache, cacheKey, response, now, DEFAULT_AMMORA_CACHE_POLICY);
    } else if (cached) {
      return jsonResponse({ ...cached.value, availability: "stale", stale: true });
    }
    return jsonResponse(response);
  } catch (error) {
    if (cached) return jsonResponse({ ...cached.value, availability: "stale", stale: true });
    return jsonResponse(emptyResponse({ request: safeError(error) }, "unavailable"));
  } finally {
    clearTimeout(deadline);
    parent?.removeEventListener("abort", abortFromParent);
  }
}
