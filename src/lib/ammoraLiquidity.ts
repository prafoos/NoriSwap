import { parseAbi, type Address, type PublicClient } from "viem";

export const GIWA_LIQUIDITY_CHAIN_ID = 91_342;
export const TAMM_LIQUIDITY_POOL =
  "0x1EF92A6a9BB4bBed2b385Dd5E688F88e7965BCf8" as Address;
export const TAMM_LIQUIDITY_FACTORY =
  "0xC0Fc168DeD39DA53C11D5082D9303216C3c37375" as Address;
export const TAMM_LIQUIDITY_IMPLEMENTATION =
  "0x13bF46FF9d0aEc90f32766205859117475b0FA1C" as Address;
export const TAMM_LIQUIDITY_ADDRESS =
  "0x10B3Cc2fc981277Ada576891CF649D0ABA768B06" as Address;
export const WETH_LIQUIDITY_ADDRESS =
  "0x4200000000000000000000000000000000000006" as Address;

export const TAMM_LIQUIDITY_WRITES_AUTHENTICATED = false;

export type LiquidityAssetKey = "eth" | "weth" | "tamm";

export function normalizeLiquidityPair(
  first: LiquidityAssetKey,
  second: LiquidityAssetKey,
): "tamm-weth" | "eth-tamm" | "unsupported" {
  if (first === second) return "unsupported";
  const pair = new Set([first, second]);
  if (pair.has("tamm") && pair.has("weth")) return "tamm-weth";
  if (pair.has("eth") && pair.has("tamm")) return "eth-tamm";
  return "unsupported";
}

export function rejectDuplicateLiquidityAsset(
  first: LiquidityAssetKey,
  second: LiquidityAssetKey,
): boolean {
  return first !== second;
}

export const tammLiquidityAbi = parseAbi([
  "function baseToken() view returns (address)",
  "function quoteToken() view returns (address)",
  "function factory() view returns (address)",
  "function authorizedFactory() view returns (address)",
  "function isActive() view returns (bool)",
  "function feeBps() view returns (uint16)",
  "function compoundingFeeBps() view returns (uint16)",
  "function currentFeeBps() view returns (uint16)",
  "function reserveBase() view returns (uint256)",
  "function reserveQuote() view returns (uint256)",
  "function totalLiquidity() view returns (uint256)",
  "function nextPositionId() view returns (uint256)",
  "function ownerOf(uint256 tokenId) view returns (address)",
  "function balanceOf(address owner) view returns (uint256)",
  "function getPosition(uint256 tokenId) view returns ((uint256 liquidity,uint40 lockReleasePoint,bool permanentlyLocked,uint256 feeGrowthQuoteLastX128,uint256 tokensOwedQuote,uint256[2] rewardGrowthLastX128,uint256[2] rewardsOwed))",
  "function previewAddLiquidity(uint256 maximumBaseAmount,uint256 maximumQuoteAmount) view returns (uint256 liquidity,uint256 baseAmount,uint256 quoteAmount)",
  "function previewRemoveLiquidity(uint256 liquidity) view returns (uint256 baseAmount,uint256 quoteAmount)",
  "function addLiquidity(uint256 maximumBaseAmount,uint256 maximumQuoteAmount,uint256 minimumLiquidity,address recipient,uint40 lockDuration,bool permanentLock,uint256 deadline) returns (uint256 tokenId,uint256 liquidity,uint256 baseAmount,uint256 quoteAmount)",
  "function removeLiquidity(uint256 tokenId,uint256 liquidity,uint256 minimumBaseAmount,uint256 minimumQuoteAmount,address recipient,uint256 deadline) returns (uint256 baseAmount,uint256 quoteAmount)",
  "function claimPositionFees(uint256 tokenId,address recipient) returns (uint256 amount)",
]);

export type LiquidityPosition = {
  tokenId: bigint;
  owner: Address;
  liquidity: bigint;
  lockReleasePoint: number;
  permanentlyLocked: boolean;
  claimableQuote: bigint;
};

export type LiquidityPreview = {
  blockNumber: bigint;
  expiresAtMs: number;
  liquidity: bigint;
  baseAmount: bigint;
  quoteAmount: bigint;
  minimumBaseAmount: bigint;
  minimumQuoteAmount: bigint;
  minimumLiquidity: bigint;
};

export type SupportedLiquidityPair = {
  baseToken: typeof TAMM_LIQUIDITY_ADDRESS;
  quoteToken: typeof WETH_LIQUIDITY_ADDRESS;
  poolAddress: typeof TAMM_LIQUIDITY_POOL;
  model: "ARLCompoundingPoolV4";
};

export function resolveSupportedLiquidityPair(
  baseToken: string,
  quoteToken: string,
): SupportedLiquidityPair | null {
  if (
    baseToken.toLowerCase() === TAMM_LIQUIDITY_ADDRESS.toLowerCase() &&
    quoteToken.toLowerCase() === WETH_LIQUIDITY_ADDRESS.toLowerCase()
  ) {
    return {
      baseToken: TAMM_LIQUIDITY_ADDRESS,
      quoteToken: WETH_LIQUIDITY_ADDRESS,
      poolAddress: TAMM_LIQUIDITY_POOL,
      model: "ARLCompoundingPoolV4",
    };
  }
  return null;
}

export function minimumForSlippage(amount: bigint, slippageBps: number): bigint {
  if (amount < 0n || slippageBps < 0 || slippageBps > 10_000) {
    throw new Error("Invalid slippage.");
  }
  return amount * BigInt(10_000 - slippageBps) / 10_000n;
}

export function isLiquidityPreviewFresh(preview: LiquidityPreview, nowMs: number): boolean {
  return preview.expiresAtMs > nowMs && preview.blockNumber > 0n &&
    preview.liquidity > 0n &&
    preview.baseAmount >= 0n &&
    preview.quoteAmount >= 0n;
}

export function validatePositionOwner(owner: Address, account: Address): void {
  if (owner.toLowerCase() !== account.toLowerCase()) {
    throw new Error("The liquidity position is not owned by the connected wallet.");
  }
}

export function assertLiquidityWriteAuthenticated(): void {
  if (!TAMM_LIQUIDITY_WRITES_AUTHENTICATED) {
    throw new Error(
      "tAMM liquidity writes remain disabled: independent V5 runtime-code attestation for this pool is missing.",
    );
  }
}

export type LiquidityAddArguments = readonly [
  bigint,
  bigint,
  bigint,
  Address,
  number,
  boolean,
  bigint,
];

export function buildLiquidityAddArguments(input: {
  maximumBaseAmount: bigint;
  maximumQuoteAmount: bigint;
  minimumLiquidity: bigint;
  recipient: Address;
  lockDuration?: number;
  permanentLock?: boolean;
  deadline: bigint;
}): LiquidityAddArguments {
  if (input.maximumBaseAmount <= 0n || input.maximumQuoteAmount <= 0n) {
    throw new Error("Liquidity deposit amounts must be positive.");
  }
  if (input.minimumLiquidity <= 0n) throw new Error("Minimum liquidity must be positive.");
  if (input.deadline <= 0n) throw new Error("A valid deadline is required.");
  if ((input.lockDuration ?? 0) < 0 || (input.lockDuration ?? 0) > 0xffffffffff) {
    throw new Error("Invalid liquidity lock duration.");
  }
  return [
    input.maximumBaseAmount,
    input.maximumQuoteAmount,
    input.minimumLiquidity,
    input.recipient,
    input.lockDuration ?? 0,
    input.permanentLock ?? false,
    input.deadline,
  ];
}

export type LiquidityRemoveArguments = readonly [
  bigint,
  bigint,
  bigint,
  bigint,
  Address,
  bigint,
];

export function buildLiquidityRemoveArguments(input: {
  tokenId: bigint;
  removableLiquidity: bigint;
  minimumBaseAmount: bigint;
  minimumQuoteAmount: bigint;
  recipient: Address;
  deadline: bigint;
}): LiquidityRemoveArguments {
  if (input.tokenId < 0n) throw new Error("Invalid position identifier.");
  if (input.removableLiquidity <= 0n) throw new Error("Removal liquidity must be positive.");
  if (input.minimumBaseAmount <= 0n || input.minimumQuoteAmount <= 0n) {
    throw new Error("Removal minimum amounts must be positive.");
  }
  if (input.deadline <= 0n) throw new Error("A valid deadline is required.");
  return [
    input.tokenId,
    input.removableLiquidity,
    input.minimumBaseAmount,
    input.minimumQuoteAmount,
    input.recipient,
    input.deadline,
  ];
}

export function calculateRemovePreview(
  baseAmount: bigint,
  quoteAmount: bigint,
  liquidity: bigint,
  positionLiquidity: bigint,
  percentage: number,
  slippageBps: number,
) {
  if (liquidity < 0n || positionLiquidity <= 0n || percentage < 1 || percentage > 100) {
    throw new Error("Invalid removal parameters.");
  }
  const removable = positionLiquidity * BigInt(percentage) / 100n;
  if (removable <= 0n) throw new Error("Removal amount is too small.");
  return {
    removable,
    minimumBaseAmount: baseAmount * BigInt(liquidity - removable) >= 0n
      ? minimumForSlippage(baseAmount * removable / liquidity, slippageBps)
      : 0n,
    minimumQuoteAmount: quoteAmount * BigInt(liquidity - removable) >= 0n
      ? minimumForSlippage(quoteAmount * removable / liquidity, slippageBps)
      : 0n,
  };
}

export async function verifyLiquidityPool(client: PublicClient): Promise<void> {
  const chainId = await client.getChainId();
  if (chainId !== GIWA_LIQUIDITY_CHAIN_ID) {
    throw new Error("Liquidity requires GIWA Sepolia.");
  }
  const [baseToken, quoteToken, factory, authorizedFactory, active, code] = await Promise.all([
    client.readContract({ address: TAMM_LIQUIDITY_POOL, abi: tammLiquidityAbi, functionName: "baseToken" }),
    client.readContract({ address: TAMM_LIQUIDITY_POOL, abi: tammLiquidityAbi, functionName: "quoteToken" }),
    client.readContract({ address: TAMM_LIQUIDITY_POOL, abi: tammLiquidityAbi, functionName: "factory" }),
    client.readContract({ address: TAMM_LIQUIDITY_POOL, abi: tammLiquidityAbi, functionName: "authorizedFactory" }),
    client.readContract({ address: TAMM_LIQUIDITY_POOL, abi: tammLiquidityAbi, functionName: "isActive" }),
    client.getBytecode({ address: TAMM_LIQUIDITY_POOL }),
  ]);
  if (baseToken.toLowerCase() !== TAMM_LIQUIDITY_ADDRESS.toLowerCase()) {
    throw new Error("Unexpected tAMM base token.");
  }
  if (quoteToken.toLowerCase() !== WETH_LIQUIDITY_ADDRESS.toLowerCase()) {
    throw new Error("Unexpected WETH quote token.");
  }
  if (factory.toLowerCase() !== TAMM_LIQUIDITY_FACTORY.toLowerCase()) {
    throw new Error("Pool is not from the verified V5 factory.");
  }
  if (authorizedFactory.toLowerCase() !== TAMM_LIQUIDITY_FACTORY.toLowerCase()) {
    throw new Error("The pool does not authorize the verified V5 factory.");
  }
  if (!active) throw new Error("The tAMM pool is not active.");
  if (!code || code === "0x" || !code.toLowerCase().includes(TAMM_LIQUIDITY_IMPLEMENTATION.slice(2).toLowerCase())) {
    throw new Error("The pool implementation could not be verified.");
  }
}

export async function previewLiquidity(
  client: PublicClient,
  maximumBaseAmount: bigint,
  maximumQuoteAmount: bigint,
  slippageBps: number,
): Promise<LiquidityPreview> {
  await verifyLiquidityPool(client);
  if (maximumBaseAmount <= 0n || maximumQuoteAmount <= 0n) {
    throw new Error("Enter both tAMM and WETH amounts.");
  }
  const blockNumber = await client.getBlockNumber();
  const [liquidity, baseAmount, quoteAmount] = await client.readContract({
    address: TAMM_LIQUIDITY_POOL,
    abi: tammLiquidityAbi,
    functionName: "previewAddLiquidity",
    args: [maximumBaseAmount, maximumQuoteAmount],
    blockNumber,
  });
  if (liquidity <= 0n) throw new Error("The pool preview returned no liquidity.");
  return {
    blockNumber,
    expiresAtMs: Date.now() + 30_000,
    liquidity,
    baseAmount,
    quoteAmount,
    minimumBaseAmount: minimumForSlippage(baseAmount, slippageBps),
    minimumQuoteAmount: minimumForSlippage(quoteAmount, slippageBps),
    minimumLiquidity: minimumForSlippage(liquidity, slippageBps),
  };
}

export async function findLiquidityPositions(
  client: PublicClient,
  account: Address,
): Promise<{ positions: LiquidityPosition[]; coverage: "complete" | "partial" }> {
  await verifyLiquidityPool(client);
  const [nextPositionId, accountCount] = await Promise.all([
    client.readContract({ address: TAMM_LIQUIDITY_POOL, abi: tammLiquidityAbi, functionName: "nextPositionId" }),
    client.readContract({ address: TAMM_LIQUIDITY_POOL, abi: tammLiquidityAbi, functionName: "balanceOf", args: [account] }),
  ]);
  const next = nextPositionId;
  const latestStart = next > 501n ? next - 500n : 1n;
  const positions: LiquidityPosition[] = [];
  for (let id = next - 1n; id >= latestStart; id -= 1n) {
    try {
      const owner = await client.readContract({
        address: TAMM_LIQUIDITY_POOL,
        abi: tammLiquidityAbi,
        functionName: "ownerOf",
        args: [id],
      });
      if (owner.toLowerCase() !== account.toLowerCase()) continue;
      const position = await client.readContract({
        address: TAMM_LIQUIDITY_POOL,
        abi: tammLiquidityAbi,
        functionName: "getPosition",
        args: [id],
      });
      positions.push({
        tokenId: id,
        owner,
        liquidity: position.liquidity,
        lockReleasePoint: Number(position.lockReleasePoint),
        permanentlyLocked: position.permanentlyLocked,
        claimableQuote: position.tokensOwedQuote,
      });
    } catch {
      continue;
    }
  }
  return {
    positions,
    coverage: next - latestStart < 500n && accountCount === BigInt(positions.length)
      ? "complete"
      : "partial",
  };
}
