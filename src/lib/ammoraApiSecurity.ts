import { isAddress } from "viem";

export const AMMORA_DATA_ORIGIN = "https://ammora-giwa-sepolia-data.fly.dev";
const PUBLIC_PATHS = new Set(["/v1/pools/search", "/v1/pools/groups", "/v1/almm/pools/search", "/v1/tokens"]);
const SCOPED_PATH = /^\/v1\/(?:pools\/91342\/0x[a-f0-9]{40}\/swaps|pools\/users\/91342\/0x[a-f0-9]{40}\/positions|almm\/users\/91342\/0x[a-f0-9]{40}\/portfolio)$/i;

export function parseAmmoraQuery(url: URL) {
  if (url.search.length > 256) return null;
  const params = url.searchParams;
  const keys = new Set<string>();
  for (const key of params.keys()) {
    if (!["scope", "owner", "pool"].includes(key) || keys.has(key)) return null;
    keys.add(key);
  }
  const scope = params.get("scope") ?? "all";
  const owner = params.get("owner");
  const pool = params.get("pool");
  if (!["all", "positions", "activity"].includes(scope)) return null;
  if ((owner !== null && !isAddress(owner)) || (pool !== null && !isAddress(pool))) return null;
  if (scope === "positions" && (!owner || pool !== null)) return null;
  if (scope === "activity" && (!pool || owner !== null)) return null;
  return { scope, ownerValue: owner, poolValue: pool };
}

export async function fetchAmmoraResponse(url: string, init?: RequestInit) {
  const target = new URL(url);
  if (target.origin !== AMMORA_DATA_ORIGIN || target.username || target.password ||
      target.hash || (!PUBLIC_PATHS.has(target.pathname) && !SCOPED_PATH.test(target.pathname)) ||
      (init?.method && init.method.toUpperCase() !== "GET") || init?.body != null) {
    throw new Error("Unexpected Ammora upstream request.");
  }
  const response = await fetch(target, { ...init, cache: "no-store", redirect: "error" });
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel();
    throw new Error("Unexpected Ammora upstream redirect.");
  }
  return response;
}

export async function readLimitedAmmoraBody(response: Response, maximumBytes = 512 * 1024): Promise<string> {
  if (Number(response.headers.get("content-length")) > maximumBytes) {
    await response.body?.cancel();
    throw new Error("Ammora response exceeded the size limit.");
  }
  if (response.ok && !/^application\/(?:json|[a-z0-9.+-]+\+json)(?:\s*;|$)/i.test(response.headers.get("content-type") ?? "")) {
    await response.body?.cancel();
    throw new Error("Ammora response has an invalid content type.");
  }
  if (!response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0;
  let body = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return body + decoder.decode();
      size += value.byteLength;
      if (size > maximumBytes) throw new Error("Ammora response exceeded the size limit.");
      body += decoder.decode(value, { stream: true });
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
}

export function parseAmmoraUpstreamJson(url: string, body: string, successful: boolean): unknown {
  const payload = JSON.parse(body) as unknown;
  if (!successful) return payload;
  const path = new URL(url).pathname;
  const isRecord = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === "object" && !Array.isArray(value);
  const isBoundedArray = (value: unknown): value is Record<string, unknown>[] =>
    Array.isArray(value) && value.length <= 1_000 && value.every(isRecord);
  const isPool = (value: unknown) => isRecord(value) &&
    ["poolAddress", "baseToken", "quoteToken"].every(key => typeof value[key] === "string" && isAddress(value[key] as string, { strict: false }));
  const items = isRecord(payload) ? payload[path.endsWith("/portfolio") ? "openPositions" : "items"] : undefined;
  if (!isBoundedArray(items) ||
      (path.endsWith("/pools/search") && !items.every(item => isPool(item.metrics))) ||
      (path === "/v1/pools/groups" && !items.every(group => isBoundedArray(group.items) && group.items.every(isPool))) ||
      (path === "/v1/tokens" && !items.every(item => typeof item.address === "string" && isAddress(item.address, { strict: false })))) {
    throw new Error("Ammora response has an invalid schema.");
  }
  return payload;
}
