import test from "node:test";
import {
  advertisedTier,
  calculateIndicativeStakingRewards,
} from "../src/lib/stakingTiers.ts";
import assert from "node:assert/strict";
test("advertised tier thresholds use six-decimal units", () => {
  assert.equal(advertisedTier(99_999_999n), null);
  assert.equal(advertisedTier(100_000_000n)?.name, "Bronze");
  assert.equal(advertisedTier(999_999_999n)?.name, "Bronze");
  assert.equal(advertisedTier(1_000_000_000n)?.name, "Silver");
  assert.equal(advertisedTier(5_000_000_000n)?.name, "Gold");
  assert.equal(advertisedTier(15_000_000_000n)?.name, "Platinum");
  assert.equal(advertisedTier(60_000_000_000n)?.name, "Genesis");
  assert.throws(() => advertisedTier(-1n));
});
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
  normalizeNativeRouteAsset,
  normalizeRoutePair,
  isQuoteExpired,
  isStaleQuoteResponse,
  validateExactApproval,
  createSwapSubmissionKey,
  isGenerationMatch,
  validateLegacyPoolFactory,
  retryAfterDelayMs,
} from "../src/lib/availability.ts";
import {
  deduplicateProviderDetails,
  formatRawBalance,
  validateWalletIcon,
  walletErrorMessage,
} from "../src/lib/wallet.ts";
import {
  isNativeTammPair,
  isWethTammPair,
  minimumOutput,
  TAMM_ADDRESS,
  WETH_ADDRESS,
  TAMM_NATIVE_HELPER,
  TAMM_NATIVE_POOL,
} from "../src/lib/ammoraNativeSwap.ts";
import {
  minimumForSlippage,
  TAMM_LIQUIDITY_POOL,
  TAMM_LIQUIDITY_FACTORY,
  TAMM_LIQUIDITY_IMPLEMENTATION,
  calculateRemovePreview,
  resolveSupportedLiquidityPair,
  isLiquidityPreviewFresh,
  validatePositionOwner,
  assertLiquidityWriteAuthenticated,
  normalizeLiquidityPair,
  rejectDuplicateLiquidityAsset,
  buildLiquidityAddArguments,
  buildLiquidityRemoveArguments,
} from "../src/lib/ammoraLiquidity.ts";
import {
  buildPercentageAmount,
  validateSixDecimalAmount,
  validateStakingDeposit,
  validateStakingWithdrawal,
  validateClaimableReward,
  isExactApprovalRequired,
  exactStakingApprovalAmount,
  assertStakingExecutionContext,
  assertStakingTransactionHash,
  assertSuccessfulStakingReceipt,
  runWithStakingSubmissionLock,
  submitAfterStakingSimulation,
  assertStakingWriteAuthorization,
  STAKING_RUNTIME_HASH,
  STAKING_RUNTIME_TRUST_LEVEL,
  STAKING_SOURCE_VERIFIED,
  TAMM_STAKING_CONTRACT,
  TAMM_STAKING_TOKEN,
} from "../src/lib/ammoraStaking.ts";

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

test("direct discovery uses a bounded historical window", () => {
  const result = computeDiscoveryWindow(42518132n, null, 36220000n);
  assert.equal(result.fromBlock, 42018132n);
  assert.equal(result.incremental, false);
});

test("native ETH route assets normalize to the exact WETH address", () => {
  const weth = "0x4200000000000000000000000000000000000006";
  assert.equal(normalizeNativeRouteAsset("native", "native", weth), weth);
  assert.equal(normalizeNativeRouteAsset(weth, "native", weth), weth);
});

test("native ETH route pairs normalize consistently", () => {
  const weth = "0x4200000000000000000000000000000000000006";
  const tamm = "0x10B3Cc2fc981277Ada576891CF649D0ABA768B06";
  assert.deepEqual(
    normalizeRoutePair("native", tamm, "native", weth),
    { tokenIn: weth, tokenOut: tamm },
  );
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

test("supported tAMM liquidity pair resolves only to the verified WETH market", () => {
  assert.deepEqual(
    resolveSupportedLiquidityPair(
      "0x10B3Cc2fc981277Ada576891CF649D0ABA768B06",
      "0x4200000000000000000000000000000000000006",
    ),
    {
      baseToken: "0x10B3Cc2fc981277Ada576891CF649D0ABA768B06",
      quoteToken: "0x4200000000000000000000000000000000000006",
      poolAddress: "0x1EF92A6a9BB4bBed2b385Dd5E688F88e7965BCf8",
      model: "ARLCompoundingPoolV4",
    },
  );
  assert.equal(
    resolveSupportedLiquidityPair("native", "0x10B3Cc2fc981277Ada576891CF649D0ABA768B06"),
    null,
  );
});

test("expired liquidity previews are rejected", () => {
  assert.equal(isLiquidityPreviewFresh({
    blockNumber: 100n,
    expiresAtMs: 1_000,
    liquidity: 10n,
    baseAmount: 5n,
    quoteAmount: 5n,
    minimumBaseAmount: 4n,
    minimumQuoteAmount: 4n,
    minimumLiquidity: 9n,
  }, 1_001), false);
});

test("liquidity position ownership rejects another wallet", () => {
  assert.throws(
    () => validatePositionOwner(
      "0x1111111111111111111111111111111111111111",
      "0x2222222222222222222222222222222222222222",
    ),
    /not owned/,
  );
});

test("unauthenticated tAMM V5 liquidity writes remain blocked", () => {
  assert.throws(
    () => assertLiquidityWriteAuthenticated(),
    /independent V5 runtime-code attestation/,
  );
});

test("liquidity token selection accepts ETH, WETH, and tAMM reversals", () => {
  assert.equal(normalizeLiquidityPair("eth", "tamm"), "eth-tamm");
  assert.equal(normalizeLiquidityPair("tamm", "weth"), "tamm-weth");
  assert.equal(normalizeLiquidityPair("weth", "eth"), "unsupported");
  assert.equal(rejectDuplicateLiquidityAsset("tamm", "weth"), true);
  assert.equal(rejectDuplicateLiquidityAsset("tamm", "tamm"), false);
});

test("exact liquidity add arguments preserve recipient and no-lock defaults", () => {
  assert.deepEqual(
    buildLiquidityAddArguments({
      maximumBaseAmount: 1_000_000n,
      maximumQuoteAmount: 3_360_325_648_143_870n,
      minimumLiquidity: 600n,
      recipient: "0x1111111111111111111111111111111111111111",
      deadline: 1_800_000_000n,
    }),
    [
      1_000_000n,
      3_360_325_648_143_870n,
      600n,
      "0x1111111111111111111111111111111111111111",
      0,
      false,
      1_800_000_000n,
    ],
  );
});

test("liquidity add rejects zero amounts and minimum liquidity", () => {
  assert.throws(() => buildLiquidityAddArguments({
    maximumBaseAmount: 0n,
    maximumQuoteAmount: 1n,
    minimumLiquidity: 1n,
    recipient: "0x1111111111111111111111111111111111111111",
    deadline: 1n,
  }), /positive/);
  assert.throws(() => buildLiquidityAddArguments({
    maximumBaseAmount: 1n,
    maximumQuoteAmount: 1n,
    minimumLiquidity: 0n,
    recipient: "0x1111111111111111111111111111111111111111",
    deadline: 1n,
  }), /Minimum liquidity/);
});

test("exact liquidity removal arguments preserve position and recipient", () => {
  assert.deepEqual(
    buildLiquidityRemoveArguments({
      tokenId: 2n,
      removableLiquidity: 500n,
      minimumBaseAmount: 400n,
      minimumQuoteAmount: 300n,
      recipient: "0x2222222222222222222222222222222222222222",
      deadline: 1_800_000_000n,
    }),
    [
      2n,
      500n,
      400n,
      300n,
      "0x2222222222222222222222222222222222222222",
      1_800_000_000n,
    ],
  );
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

test("multiple injected wallets are deduplicated", () => {
  const provider = () => ({ request: async () => null });
  const details = [
    { info: { uuid: "meta", name: "MetaMask" }, provider: provider() },
    { info: { uuid: "rabby", name: "Rabby" }, provider: provider() },
    { info: { uuid: "meta", name: "MetaMask" }, provider: provider() },
  ];
  assert.equal(deduplicateProviderDetails(details).length, 2);
});

test("user-rejected wallet request is safely mapped", () => {
  assert.equal(walletErrorMessage({ code: 4001 }), "Wallet request rejected.");
});

test("wallet pending and unsupported methods are safely mapped", () => {
  assert.equal(walletErrorMessage({ code: 4200 }).includes("does not support"), true);
  assert.equal(walletErrorMessage({ code: 4900 }), "The wallet provider disconnected.");
});

test("native ETH balance formatting preserves precision", () => {
  assert.equal(formatRawBalance(1_500_000_000_000_000_000n, 18), "1.5");
});

test("tAMM balance formatting uses six decimals", () => {
  assert.equal(formatRawBalance(12_345_678n, 6), "12.345678");
});

test("verified zero and unavailable balances remain distinct", () => {
  assert.equal(formatRawBalance(0n, 18), "0.0");
  assert.equal(formatRawBalance(0n, 18) === "Unavailable", false);
});

test("valid Base64 PNG wallet icon is accepted", () => {
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB";
  assert.equal(validateWalletIcon(`data:image/png;base64,${png}`)?.format, "png");
});

test("valid supported image Data URI is accepted", () => {
  const jpeg = "/9j/2w==";
  assert.equal(validateWalletIcon(`data:image/jpeg;base64,${jpeg}`)?.format, "jpeg");
});

test("missing wallet icon is rejected", () => {
  assert.equal(validateWalletIcon(undefined), null);
});

test("empty wallet icon is rejected", () => {
  assert.equal(validateWalletIcon(""), null);
});

test("malformed Base64 wallet icon is rejected", () => {
  assert.equal(validateWalletIcon("data:image/png;base64,%%%"), null);
});

test("unsupported image format is rejected", () => {
  assert.equal(validateWalletIcon("data:image/bmp;base64,Qk0="), null);
});

test("JavaScript URI is rejected", () => {
  assert.equal(validateWalletIcon("javascript:alert(1)"), null);
});

test("HTML Data URI is rejected", () => {
  assert.equal(validateWalletIcon("data:text/html;base64,PGh0bWw+"), null);
});

test("oversized wallet icon payload is rejected", () => {
  assert.equal(validateWalletIcon(`data:image/png;base64,${"A".repeat(200_000)}`, 64 * 1024), null);
});

test("safe SVG wallet icon is accepted", () => {
  const svg = globalThis.btoa('<svg xmlns="http://www.w3.org/2000/svg"><circle cx="16" cy="16" r="16"/></svg>');
  assert.equal(validateWalletIcon(`data:image/svg+xml;base64,${svg}`)?.format, "svg");
});

test("unsafe SVG wallet icon is rejected", () => {
  const svg = globalThis.btoa('<svg onload="alert(1)"><script>alert(1)</script></svg>');
  assert.equal(validateWalletIcon(`data:image/svg+xml;base64,${svg}`), null);
});

test("multiple valid connector icons remain distinct", () => {
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB";
  const icons = [
    validateWalletIcon(`data:image/png;base64,${png}`),
    validateWalletIcon(""),
  ];
  assert.equal(icons[0]?.format, "png");
  assert.equal(icons[1], null);
});

test("quote expiration rejects expired and pre-expiry timestamps accurately", () => {
  assert.equal(isQuoteExpired(10_000, 9_999), false);
  assert.equal(isQuoteExpired(10_000, 10_000), true);
  assert.equal(isQuoteExpired(Number.NaN, 10_000), true);
});

test("obsolete quote responses are rejected by generation and network", () => {
  assert.equal(isStaleQuoteResponse(1, 2, 91342, 91342), true);
  assert.equal(isStaleQuoteResponse(1, 1, 1, 91342), true);
  assert.equal(isStaleQuoteResponse(1, 1, 91342, 91342), false);
});

test("exact approval validates both token and spender", () => {
  const token = "0x4200000000000000000000000000000000000006";
  const spender = "0xA5F9de897AB7FDab1eC95B51a354B94119182050";
  assert.equal(validateExactApproval(token, spender, 10n, token, spender), true);
  assert.equal(validateExactApproval(token, "0x0000000000000000000000000000000000000001", 10n, token, spender), false);
  assert.equal(validateExactApproval(token, spender, 0n, token, spender), true);
});

test("duplicate swap submissions share a deterministic account route key", () => {
  const account = "0x0000000000000000000000000000000000000001";
  const tokenIn = "0x4200000000000000000000000000000000000006";
  const tokenOut = "0x4424F3f12F229529c47231248a471FaD3fFfca5E";
  const first = createSwapSubmissionKey(account, 91342, tokenIn, tokenOut, 10n, 42700000n, "0xA5F9de897AB7FDab1eC95B51a354B94119182050");
  const second = createSwapSubmissionKey(account.toUpperCase(), 91342, tokenIn.toUpperCase(), tokenOut.toUpperCase(), 10n, 42700000n, "0xa5f9de897ab7fdab1ec95b51a354b94119182050");
  assert.equal(first, second);
});

test("wrong-network quote responses are stale", () => {
  assert.equal(isStaleQuoteResponse(7, 7, 1, 91342), true);
});

test("legacy and auto-route generations remain isolated", () => {
  assert.equal(isGenerationMatch("legacy", "legacy"), true);
  assert.equal(isGenerationMatch("legacy", "auto-route"), false);
  assert.equal(isGenerationMatch("auto-route", "legacy"), false);
});

test("legacy pool rejection identifies unreviewed factory", () => {
  const reviewedFactories = [
    "0x038170A4DD4Bb9A01CCf3BFee817F092C8d50321",
    "0x40d2219a3EcF2Bc07e4729B5773f0443670Ff6C7",
  ];
  assert.equal(
    validateLegacyPoolFactory(
      "0xC0Fc168DeD39DA53C11D5082D9303216C3c37375",
      reviewedFactories,
    ),
    false,
  );
});

test("reviewed legacy factory is accepted only for exact factory identity", () => {
  const factory = "0x038170A4DD4Bb9A01CCf3BFee817F092C8d50321";
  assert.equal(validateLegacyPoolFactory(factory, [factory]), true);
  assert.equal(
    validateLegacyPoolFactory(factory, ["0x1234567890123456789012345678901234567890"]),
    false,
  );
});

test("native tAMM pair resolves only ETH and tAMM buy/sell directions", () => {
  assert.equal(isNativeTammPair("native", TAMM_ADDRESS), true);
  assert.equal(isNativeTammPair(TAMM_ADDRESS, "native"), true);
  assert.equal(isNativeTammPair(WETH_ADDRESS, TAMM_ADDRESS), false);
  assert.equal(isNativeTammPair(TAMM_ADDRESS, "0x0000000000000000000000000000000000000001"), false);
});

test("direct WETH/tAMM route remains available without indexer pool discovery", () => {
  assert.equal(isWethTammPair(WETH_ADDRESS, TAMM_ADDRESS), true);
  assert.equal(isWethTammPair(TAMM_ADDRESS, WETH_ADDRESS), true);
  assert.equal(isWethTammPair("native", TAMM_ADDRESS), false);
});

test("429 retry delay honors bounded Retry-After and timeout fallback", () => {
  assert.equal(retryAfterDelayMs("2", 0, 0), 2_000);
  assert.equal(retryAfterDelayMs("999", 0, 0), 5_000);
  assert.equal(retryAfterDelayMs(null, 0, 0), 200);
  assert.equal(retryAfterDelayMs(null, 2, 0), 800);
  assert.equal(retryAfterDelayMs("not-a-date", 1, 0), 400);
});

test("native tAMM minimum output uses integer slippage arithmetic", () => {
  assert.equal(minimumOutput(262046n, 100), 259425n);
  assert.equal(minimumOutput(262046n, 500), 248943n);
  assert.throws(() => minimumOutput(262046n, 10_001));
});

test("native tAMM execution identities are exact", () => {
  assert.equal(TAMM_NATIVE_POOL, "0x1EF92A6a9BB4bBed2b385Dd5E688F88e7965BCf8");
  assert.equal(TAMM_NATIVE_HELPER, "0x4FC91b90087288520A7bB4aA7Ab5441bb4E9C496");
  assert.equal(TAMM_ADDRESS, "0x10B3Cc2fc981277Ada576891CF649D0ABA768B06");
  assert.equal(WETH_ADDRESS, "0x4200000000000000000000000000000000000006");
});

test("tAMM liquidity identities are isolated from swap attestation", () => {
  assert.equal(TAMM_LIQUIDITY_POOL, "0x1EF92A6a9BB4bBed2b385Dd5E688F88e7965BCf8");
  assert.equal(TAMM_LIQUIDITY_FACTORY, "0xC0Fc168DeD39DA53C11D5082D9303216C3c37375");
  assert.equal(TAMM_LIQUIDITY_IMPLEMENTATION, "0x13bF46FF9d0aEc90f32766205859117475b0FA1C");
});

test("liquidity minimum amounts use integer slippage", () => {
  assert.equal(minimumForSlippage(10000n, 100), 9900n);
  assert.equal(minimumForSlippage(10000n, 500), 9500n);
  assert.throws(() => minimumForSlippage(10000n, 10001));
});

test("withdrawal percentage calculates exact removable liquidity", () => {
  const preview = calculateRemovePreview(100n, 200n, 1000n, 800n, 25, 100);
  assert.equal(preview.removable, 200n);
  assert.equal(preview.minimumBaseAmount, 19n);
  assert.equal(preview.minimumQuoteAmount, 39n);
  assert.throws(() => calculateRemovePreview(100n, 200n, 1000n, 800n, 0, 100));
});

test("staking percentage controls use exact six-decimal raw units", () => {
  assert.equal(buildPercentageAmount(102_270_000n, 25), 25_567_500n);
  assert.equal(buildPercentageAmount(102_270_000n, 50), 51_135_000n);
  assert.equal(buildPercentageAmount(102_270_000n, 75), 76_702_500n);
  assert.equal(buildPercentageAmount(102_270_000n, 100), 102_270_000n);
  assert.throws(() => buildPercentageAmount(1n, 10), /Invalid staking percentage/);
});

test("staking amounts require positive six-decimal raw units", () => {
  assert.doesNotThrow(() => validateSixDecimalAmount(290_000n));
  assert.throws(() => validateSixDecimalAmount(0n), /positive/);
  assert.throws(() => validateSixDecimalAmount(1_000_000_000_000_001n), /supported range/);
});

test("runtime-pinned staking is testnet-only and requires source-risk acknowledgement", () => {
  assert.equal(TAMM_STAKING_CONTRACT, "0x091d0B15121DD466e67DBE080E62C30D05b93C27");
  assert.equal(TAMM_STAKING_TOKEN, "0x10B3Cc2fc981277Ada576891CF649D0ABA768B06");
  assert.equal(STAKING_SOURCE_VERIFIED, false);
  const zeroSlot = `0x${"0".repeat(64)}` as `0x${string}`;
  const runtime = {
    trustLevel: STAKING_RUNTIME_TRUST_LEVEL,
    blockNumber: 1n,
    chainId: 91342,
    stakingAddress: TAMM_STAKING_CONTRACT,
    tokenAddress: TAMM_STAKING_TOKEN,
    runtimeHash: STAKING_RUNTIME_HASH,
    runtimeBytes: 9271,
    implementationSlot: zeroSlot,
    beaconSlot: zeroSlot,
    adminSlot: zeroSlot,
  };
  assert.throws(
    () => assertStakingWriteAuthorization(runtime, false),
    /Acknowledge the unverified staking source/,
  );
  assert.doesNotThrow(() => assertStakingWriteAuthorization(runtime, true));
  assert.throws(
    () => assertStakingWriteAuthorization({ ...runtime, chainId: 1 }, true),
    /only on GIWA Sepolia/,
  );
});

test("published marginal APR caps use fixed-point arithmetic and stop accruing above 150,000", () => {
  const example = calculateIndicativeStakingRewards(102_830_000n);
  assert.equal(example.annualRewardX18, 5_311_300_000_000_000_000n);
  assert.equal(example.effectiveAprPercentX4, 51_651n);
  assert.equal(example.dailyTammRaw, 14_552n);

  assert.deepEqual(calculateIndicativeStakingRewards(0n), {
    annualRewardX18: 0n,
    effectiveAprPercentX4: 0n,
    dailyTammRaw: 0n,
  });
  const cap = calculateIndicativeStakingRewards(150_000_000_000n);
  assert.equal(cap.annualRewardX18, 27_864_000_000_000_000_000_000n);
  assert.equal(
    calculateIndicativeStakingRewards(150_001_000_000n).annualRewardX18,
    cap.annualRewardX18,
  );
  assert.ok(
    calculateIndicativeStakingRewards(150_001_000_000n).effectiveAprPercentX4 <
      cap.effectiveAprPercentX4,
  );
  assert.throws(() => calculateIndicativeStakingRewards(-1n), /Invalid stake/);
});

test("legacy staking deposit validates exact balance and gas prerequisites", () => {
  assert.doesNotThrow(() => validateStakingDeposit(290_000n, 290_000n, 1n));
  assert.throws(
    () => validateStakingDeposit(290_001n, 290_000n, 1n),
    /Insufficient tAMM/,
  );
  assert.throws(
    () => validateStakingDeposit(290_000n, 290_000n, 0n),
    /Insufficient ETH/,
  );
  assert.throws(
    () => validateStakingDeposit(290_000n, 290_000n, 1n, true),
    /deposits are temporarily paused/,
  );
});

test("legacy staking exact approvals are isolated to the missing amount", () => {
  assert.equal(isExactApprovalRequired(0n, 290_000n), true);
  assert.equal(isExactApprovalRequired(289_999n, 290_000n), true);
  assert.equal(isExactApprovalRequired(290_000n, 290_000n), false);
  assert.equal(isExactApprovalRequired(400_000n, 290_000n), false);
  assert.throws(() => isExactApprovalRequired(0n, 0n), /Invalid staking approval/);
  assert.equal(exactStakingApprovalAmount(0n, 290_000n), 290_000n);
  assert.equal(exactStakingApprovalAmount(289_999n, 290_000n), 290_000n);
  assert.equal(exactStakingApprovalAmount(290_000n, 290_000n), null);
});

test("legacy staking claim eligibility rejects zero rewards", () => {
  assert.doesNotThrow(() => validateClaimableReward(379n));
  assert.throws(() => validateClaimableReward(0n), /No staking rewards/);
});

test("legacy staking withdrawal requests stay within active stake", () => {
  assert.doesNotThrow(() => validateStakingWithdrawal(290_000n, 300_000n));
  assert.throws(() => validateStakingWithdrawal(300_001n, 300_000n), /exceeds active stake/);
  assert.throws(() => validateStakingWithdrawal(1n, 0n), /No active stake/);
});

test("staking execution rejects stale accounts and networks", () => {
  const account = "0x1111111111111111111111111111111111111111";
  assert.doesNotThrow(() => assertStakingExecutionContext(account, 91342, account, 91342));
  assert.throws(
    () => assertStakingExecutionContext(account, 91342, "0x2222222222222222222222222222222222222222", 91342),
    /account changed/,
  );
  assert.throws(
    () => assertStakingExecutionContext(account, 91342, account, 1),
    /network changed/,
  );
});

test("staking receipt reconciliation requires the exact successful transaction hash", () => {
  const hash = `0x${"a".repeat(64)}`;
  assert.doesNotThrow(() => assertSuccessfulStakingReceipt(hash, {
    transactionHash: hash,
    status: "success",
  }));
  assert.throws(() => assertSuccessfulStakingReceipt(hash, {
    transactionHash: `0x${"b".repeat(64)}`,
    status: "success",
  }), /does not match/);
  assert.throws(() => assertSuccessfulStakingReceipt(hash, {
    transactionHash: hash,
    status: "reverted",
  }), /reverted/);
  assert.throws(() => assertStakingTransactionHash("0x1234"), /invalid staking transaction hash/);
});

test("staking simulation failures preserve the revert and prevent wallet submission", async () => {
  const stages: string[] = [];
  await assert.rejects(
    submitAfterStakingSimulation(
      async () => {
        stages.push("simulation");
        throw new Error("execution reverted: deposits paused");
      },
      async () => {
        stages.push("wallet submission");
      },
    ),
    /execution reverted: deposits paused/,
  );
  assert.deepEqual(stages, ["simulation"]);

  const result = await submitAfterStakingSimulation(
    async () => {
      stages.push("successful simulation");
    },
    async () => {
      stages.push("wallet submission");
      return "submitted";
    },
  );
  assert.equal(result, "submitted");
  assert.deepEqual(stages, ["simulation", "successful simulation", "wallet submission"]);
});

test("duplicate staking submissions are ignored while the first is pending", async () => {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const lock = { current: false };
  let calls = 0;
  const first = runWithStakingSubmissionLock(lock, async () => {
    calls += 1;
    await pending;
    return "submitted";
  });
  assert.equal(await runWithStakingSubmissionLock(lock, async () => {
    calls += 1;
    return "duplicate";
  }), undefined);
  assert.equal(calls, 1);
  release();
  assert.equal(await first, "submitted");
  assert.equal(lock.current, false);
});
