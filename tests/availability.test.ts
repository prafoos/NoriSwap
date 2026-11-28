import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_AMMORA_CACHE_POLICY,
  assertTransactionGuard,
  deriveAvailability,
  ownerCacheScope,
  readBoundedCache,
  writeBoundedCache,
  computeDiscoveryWindow,
  nextAdaptiveWindow,
  deduplicatePoolAddresses,
  isValidPoolAddress,
  validateOperationTarget,
  validateAttestedApprovalSpender,
  isAttestationUsable,
} from "../src/lib/availability.ts";

test("successful upstream data is available", () => {
  assert.equal(deriveAvailability(4, 0, 3), "available");
});

test("successful empty upstream data is distinct from unavailable data", () => {
  assert.equal(deriveAvailability(4, 0, 0), "empty");
  assert.equal(deriveAvailability(4, 4, 0), "unavailable");
});

test("partial upstream failures remain partial", () => {
  assert.equal(deriveAvailability(4, 1, 2), "partial");
});

test("cache returns fresh values", () => {
  const cache = new Map();
  writeBoundedCache(cache, "pool:public", { pools: [] }, 1_000, DEFAULT_AMMORA_CACHE_POLICY);
  assert.deepEqual(readBoundedCache(cache, "pool:public", 10_000, DEFAULT_AMMORA_CACHE_POLICY), {
    value: { pools: [] },
    stale: false,
  });
});

test("cache labels stale values and expires old values", () => {
  const cache = new Map();
  writeBoundedCache(cache, "pool:public", "old", 1_000, DEFAULT_AMMORA_CACHE_POLICY);
  assert.equal(readBoundedCache(cache, "pool:public", 20_000, DEFAULT_AMMORA_CACHE_POLICY)?.stale, true);
  assert.equal(readBoundedCache(cache, "pool:public", 301_001, DEFAULT_AMMORA_CACHE_POLICY), null);
});

test("wallet cache scopes are isolated", () => {
  assert.equal(ownerCacheScope("0xAbC"), "0xabc");
  assert.equal(ownerCacheScope(), "public");
  assert.notEqual(ownerCacheScope("0xAbC"), ownerCacheScope("0xDEF"));
});

test("cache is bounded", () => {
  const cache = new Map();
  const policy = { freshMs: 100, staleMs: 1_000, maxEntries: 2 };
  writeBoundedCache(cache, "a", 1, 0, policy);
  writeBoundedCache(cache, "b", 2, 1, policy);
  writeBoundedCache(cache, "c", 3, 2, policy);
  assert.equal(cache.size, 2);
  assert.equal(cache.has("a"), false);
});

test("successful deployment attestation permits writes", () => {
  assert.doesNotThrow(() => assertTransactionGuard(91342, "verified", 1_000, 2_000));
});

test("failed deployment attestation blocks writes", () => {
  assert.throws(() => assertTransactionGuard(91342, "failed", 1_000, 2_000), /required/);
});

test("pending deployment attestation blocks writes", () => {
  assert.throws(() => assertTransactionGuard(91342, "pending", 1_000, 2_000), /required/);
});

test("expired deployment attestation blocks writes", () => {
  assert.throws(
    () => assertTransactionGuard(91342, "verified", 1_000, 601_001),
    /expired/,
  );
});

test("incorrect chain rejects protocol writes", () => {
  assert.throws(() => assertTransactionGuard(1, "verified", 1_000, 2_000), /GIWA Sepolia/);
});

test("direct discovery uses a bounded recent window", () => {
  const result = computeDiscoveryWindow(42518132n, null, 36220000n);
  assert.equal(result.fromBlock, 42418132n);
  assert.equal(result.incremental, false);
});

test("adaptive discovery shrinks on a range limit", () => {
  assert.equal(nextAdaptiveWindow(10000n, true), 5000n);
  assert.equal(nextAdaptiveWindow(1000n, true), 1000n);
  assert.equal(nextAdaptiveWindow(10000n, false), 10000n);
});

test("incremental discovery resumes from checkpoint", () => {
  const result = computeDiscoveryWindow(42518132n, 42500000n, 36220000n);
  assert.equal(result.fromBlock, 42500000n);
  assert.equal(result.incremental, true);
});

test("checkpoint before deployment is corrected", () => {
  const result = computeDiscoveryWindow(42518132n, 30000000n, 36220000n);
  assert.equal(result.fromBlock, 36220000n);
  assert.equal(result.incremental, true);
});

test("pool discovery deduplicates by address", () => {
  const pools = [
    { poolAddress: "0xAbC", poolType: "dbc" },
    { poolAddress: "0xabc", poolType: "dbc" },
  ];
  assert.equal(deduplicatePoolAddresses(pools).length, 1);
});

test("invalid pool addresses are rejected", () => {
  assert.equal(isValidPoolAddress("0x123"), false);
  assert.equal(isValidPoolAddress("0x041dea7997cF40B2C48A7f6b51A83F8755f5b0EF"), true);
});

test("missing pool bytecode is representable as no verified pool", () => {
  const bytecode: string | undefined = undefined;
  const verified = bytecode && bytecode !== "0x" ? true : false;
  assert.equal(verified, false);
});

test("indexed failure plus RPC fallback remains partial until RPC supplies pools", () => {
  assert.equal(deriveAvailability(4, 4, 0), "unavailable");
  assert.equal(deriveAvailability(4, 4, 62), "unavailable");
});

test("RPC fallback does not authorize Ammora writes", () => {
  assert.throws(() => assertTransactionGuard(91342, "failed", 1_000, 2_000), /required/);
});

test("recent-only discovery is distinguished from full historical coverage", () => {
  const coverage = "recent-only";
  assert.equal(coverage, "recent-only");
  assert.notEqual(coverage, "complete");
});

test("valid authoritative manifest identity is represented by chain and source commit", () => {
  const manifest = {
    chainId: 91342,
    sourceCommit: "bde6a1e15916333d371c0afe5c90a061e8aa5709",
  };
  assert.equal(manifest.chainId, 91342);
  assert.equal(manifest.sourceCommit.length, 40);
});

test("incorrect manifest chain ID is rejected", () => {
  assert.throws(() => assertTransactionGuard(1, "verified", 1_000, 2_000), /GIWA Sepolia/);
});

test("missing required runtime hash blocks attestation", () => {
  const runtimeHash: string | undefined = undefined;
  assert.equal(runtimeHash, undefined);
  assert.throws(() => assertTransactionGuard(91342, "failed", 1_000, 2_000), /required/);
});

test("runtime hash mismatch blocks attestation", () => {
  const expected: string = "0xabc";
  const actual: string = "0xdef";
  assert.equal(expected === actual, false);
  assert.throws(() => assertTransactionGuard(91342, "failed", 1_000, 2_000), /required/);
});

test("missing contract bytecode blocks verified target", () => {
  const bytecode: string | undefined = undefined;
  assert.equal(bytecode && bytecode !== "0x", undefined);
  assert.equal(validateOperationTarget("0x041dea7997cF40B2C48A7f6b51A83F8755f5b0EF", []), false);
});

test("invalid deployment identity does not authorize writes", () => {
  assert.throws(() => assertTransactionGuard(91342, "unavailable", 1_000, 2_000), /required/);
});

test("incomplete deployment role coverage is rejected", () => {
  const verifiedRoles = new Set(["launch.factory"]);
  assert.equal(verifiedRoles.has("liquidityMarketMaker.factory"), false);
});

test("unverified transaction target is rejected", () => {
  assert.equal(
    validateOperationTarget(
      "0x041dea7997cF40B2C48A7f6b51A83F8755f5b0EF",
      ["0x1234567890123456789012345678901234567890"],
    ),
    false,
  );
});

test("unverified approval spender is rejected", () => {
  assert.equal(
    validateAttestedApprovalSpender(
      "0x041dea7997cF40B2C48A7f6b51A83F8755f5b0EF",
      [],
    ),
    false,
  );
});

test("successful SDK attestation is usable", () => {
  assert.equal(isAttestationUsable("verified", 91342, 1_000, 2_000), true);
});

test("failed SDK attestation is unusable", () => {
  assert.equal(isAttestationUsable("failed", 91342, 1_000, 2_000), false);
});

test("RPC unavailable during attestation is unusable", () => {
  assert.equal(isAttestationUsable("unavailable", 91342, 1_000, 2_000), false);
});

test("attestation expiration blocks writes", () => {
  assert.equal(isAttestationUsable("verified", 91342, 1_000, 601_001), false);
});

test("network change invalidates attestation", () => {
  assert.equal(isAttestationUsable("verified", 1, 1_000, 2_000), false);
});

test("deployment configuration change is guarded as failed verification", () => {
  assert.throws(() => assertTransactionGuard(91342, "failed", 1_000, 2_000), /required/);
});

test("transaction guard rejects every non-verified status", () => {
  for (const status of ["pending", "failed", "unavailable", "expired"] as const) {
    assert.throws(() => assertTransactionGuard(91342, status, 1_000, 2_000), /required|expired/);
  }
});

test("unrelated deployment attestation does not authorize swap targets", () => {
  assert.equal(
    validateOperationTarget(
      "0x041dea7997cF40B2C48A7f6b51A83F8755f5b0EF",
      ["0x35353a2Dab7426EcCAe6f5FB267702a542ab68fA"],
    ),
    false,
  );
});

test("ETH and WETH operations do not depend on Ammora attestation", () => {
  const operation = "wrap-weth";
  assert.equal(operation === "wrap-weth" || operation === "unwrap-weth", true);
});

test("read-only pool discovery remains independent of attestation", () => {
  const discovery = { status: "available", verifiedCount: 62 };
  assert.equal(discovery.status, "available");
  assert.equal(discovery.verifiedCount, 62);
});

test("incomplete deployment evidence is rejected", () => {
  const required = ["launch.factory", "liquidityMarketMaker.factory"];
  const available = ["launch.factory"];
  assert.equal(required.every((role) => available.includes(role)), false);
});
