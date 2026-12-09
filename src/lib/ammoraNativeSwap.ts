import {
  ammoraV3NativeRouterAbi,
} from "@ammora-protocol/sdk";
import {
  getAddress,
  keccak256,
  parseAbi,
  type Address,
  type Hash,
  type PublicClient,
} from "viem";
import runtimePins from "./runtime-pins.giwa.json" with { type: "json" };

export const GIWA_NATIVE_SWAP_CHAIN_ID = 91_342;
export const TAMM_NATIVE_POOL =
  "0x1EF92A6a9BB4bBed2b385Dd5E688F88e7965BCf8" as Address;
export const TAMM_NATIVE_FACTORY =
  "0xC0Fc168DeD39DA53C11D5082D9303216C3c37375" as Address;
export const TAMM_NATIVE_IMPLEMENTATION =
  "0x13bF46FF9d0aEc90f32766205859117475b0FA1C" as Address;
export const TAMM_NATIVE_HELPER =
  "0x4FC91b90087288520A7bB4aA7Ab5441bb4E9C496" as Address;
export const TAMM_ADDRESS =
  "0x10B3Cc2fc981277Ada576891CF649D0ABA768B06" as Address;
export const WETH_ADDRESS =
  "0x4200000000000000000000000000000000000006" as Address;
export const NATIVE_TAMM_SLIPPAGE_BPS = 100;
const marketPins = runtimePins.tammDirectMarket;
const decimalsAbi = parseAbi(["function decimals() view returns (uint8)"]);

export function swapDirection(input: string, output: string) {
  const token = (address: string) => address === "native" ? "ETH"
    : address.toLowerCase() === WETH_ADDRESS.toLowerCase() ? "WETH"
    : address.toLowerCase() === TAMM_ADDRESS.toLowerCase() ? "tAMM" : null;
  const from = token(input);
  const to = token(output);
  return from && to && from !== to ? `${from}/${to}` as const : null;
}

/**
 * This deliberately uses the user-selected assets, rather than the WETH
 * addresses used to locate the pool.  Pool discovery can normalize ETH to
 * WETH; execution must not: ETH has a value transfer while WETH is ERC-20.
 */
export type TammExecutionPlan =
  | { direction: "ETH/WETH"; kind: "wrap"; requiresApproval: false; value: "amountIn" }
  | { direction: "WETH/ETH"; kind: "unwrap"; requiresApproval: false; value: 0n }
  | { direction: "ETH/tAMM"; kind: "native-input"; requiresApproval: false; value: "amountIn" }
  | { direction: "WETH/tAMM"; kind: "erc20-pool"; requiresApproval: true; value: 0n }
  | { direction: "tAMM/WETH"; kind: "erc20-pool"; requiresApproval: true; value: 0n }
  | { direction: "tAMM/ETH"; kind: "erc20-pool-then-unwrap"; requiresApproval: true; value: 0n };

export function tammExecutionPlan(input: string, output: string): TammExecutionPlan | null {
  switch (swapDirection(input, output)) {
    case "ETH/WETH": return { direction: "ETH/WETH", kind: "wrap", requiresApproval: false, value: "amountIn" };
    case "WETH/ETH": return { direction: "WETH/ETH", kind: "unwrap", requiresApproval: false, value: 0n };
    case "ETH/tAMM": return { direction: "ETH/tAMM", kind: "native-input", requiresApproval: false, value: "amountIn" };
    case "WETH/tAMM": return { direction: "WETH/tAMM", kind: "erc20-pool", requiresApproval: true, value: 0n };
    case "tAMM/WETH": return { direction: "tAMM/WETH", kind: "erc20-pool", requiresApproval: true, value: 0n };
    // The reviewed native router has a native-input function only. The exact
    // native-output route is therefore a reviewed pool sale followed by an
    // explicitly user-confirmed WETH withdrawal.
    case "tAMM/ETH": return { direction: "tAMM/ETH", kind: "erc20-pool-then-unwrap", requiresApproval: true, value: 0n };
    default: return null;
  }
}

export const tammPoolAbi = parseAbi([
  "function baseToken() view returns (address)",
  "function quoteToken() view returns (address)",
  "function factory() view returns (address)",
  "function authorizedFactory() view returns (address)",
  "function isActive() view returns (bool)",
  "function reserveBase() view returns (uint256)",
  "function reserveQuote() view returns (uint256)",
  "function quoteExactIn(address tokenIn, uint256 amountIn) view returns (uint256 amountOut)",
  "function swapExactIn(address tokenIn, uint256 amountIn, uint256 minimumAmountOut, address recipient, uint256 deadline, address referrer) returns (uint256 amountOut)",
]);

export type NativeTammQuote = {
  blockNumber: bigint;
  expiresAtMs: number;
  amountIn: bigint;
  amountOut: bigint;
  minimumAmountOut: bigint;
  direction: "buy" | "sell";
  feeBps: number;
};

export function minimumOutput(amountOut: bigint, slippageBps: number): bigint {
  if (amountOut < 0n || slippageBps < 0 || slippageBps > 10_000) {
    throw new Error("Invalid minimum-output parameters.");
  }
  return amountOut * BigInt(10_000 - slippageBps) / 10_000n;
}

export function isNativeTammPair(inputAddress: string, outputAddress: string): boolean {
  return (
    inputAddress === "native" && outputAddress.toLowerCase() === TAMM_ADDRESS.toLowerCase()
  ) || (
    inputAddress.toLowerCase() === TAMM_ADDRESS.toLowerCase() &&
    outputAddress === "native"
  );
}

export function isWethTammPair(inputAddress: string, outputAddress: string): boolean {
  return (
    inputAddress.toLowerCase() === WETH_ADDRESS.toLowerCase() &&
    outputAddress.toLowerCase() === TAMM_ADDRESS.toLowerCase()
  ) || (
    inputAddress.toLowerCase() === TAMM_ADDRESS.toLowerCase() &&
    outputAddress.toLowerCase() === WETH_ADDRESS.toLowerCase()
  );
}

const marketChecks = new WeakMap<PublicClient, { promise: Promise<void>; validUntil: number }>();

export function verifyTammDirectMarket(client: PublicClient, reuseRecent = false): Promise<void> {
  const previous = marketChecks.get(client);
  if (previous && (previous.validUntil === 0 || (reuseRecent && Date.now() < previous.validUntil))) {
    return previous.promise;
  }
  const check = {
    validUntil: 0,
    promise: checkTammDirectMarket(client).then(
      () => { check.validUntil = Date.now() + 10_000; },
      (error: unknown) => {
        marketChecks.delete(client);
        throw error;
      },
    ),
  };
  marketChecks.set(client, check);
  return check.promise;
}

async function checkTammDirectMarket(client: PublicClient): Promise<void> {
  const [chainId, blockNumber] = await Promise.all([client.getChainId(), client.getBlockNumber({ cacheTime: 0 })]);
  if (chainId !== GIWA_NATIVE_SWAP_CHAIN_ID) {
    throw new Error("The native tAMM market requires GIWA Sepolia.");
  }
  const [baseToken, quoteToken, factory, authorizedFactory, active, code, implementationCode, factoryCode, tokenCode,
    tokenImplementationCode, wethCode, tammDecimals, wethDecimals] =
    await Promise.all([
      client.readContract({ address: TAMM_NATIVE_POOL, abi: tammPoolAbi, functionName: "baseToken", blockNumber }),
      client.readContract({ address: TAMM_NATIVE_POOL, abi: tammPoolAbi, functionName: "quoteToken", blockNumber }),
      client.readContract({ address: TAMM_NATIVE_POOL, abi: tammPoolAbi, functionName: "factory", blockNumber }),
      client.readContract({ address: TAMM_NATIVE_POOL, abi: tammPoolAbi, functionName: "authorizedFactory", blockNumber }),
      client.readContract({ address: TAMM_NATIVE_POOL, abi: tammPoolAbi, functionName: "isActive", blockNumber }),
      client.getBytecode({ address: TAMM_NATIVE_POOL, blockNumber }),
      client.getBytecode({ address: TAMM_NATIVE_IMPLEMENTATION, blockNumber }),
      client.getBytecode({ address: TAMM_NATIVE_FACTORY, blockNumber }),
      client.getBytecode({ address: TAMM_ADDRESS, blockNumber }),
      client.getBytecode({ address: marketPins.tammImplementation as Address, blockNumber }),
      client.getBytecode({ address: WETH_ADDRESS, blockNumber }),
      client.readContract({ address: TAMM_ADDRESS, abi: decimalsAbi, functionName: "decimals", blockNumber }),
      client.readContract({ address: WETH_ADDRESS, abi: decimalsAbi, functionName: "decimals", blockNumber }),
    ]);
  if (getAddress(baseToken) !== TAMM_ADDRESS) {
    throw new Error("The verified tAMM pool uses an unexpected base token.");
  }
  if (getAddress(quoteToken) !== WETH_ADDRESS) {
    throw new Error("The verified tAMM pool uses an unexpected quote token.");
  }
  if (
    getAddress(factory) !== TAMM_NATIVE_FACTORY ||
    getAddress(authorizedFactory) !== TAMM_NATIVE_FACTORY
  ) {
    throw new Error("The tAMM pool is not created by the verified V5 factory.");
  }
  if (!active) {
    throw new Error("The tAMM pool is not currently active.");
  }
  if (!code || keccak256(code) !== marketPins.pool || !implementationCode || keccak256(implementationCode) !== marketPins.implementation ||
      !factoryCode || keccak256(factoryCode) !== marketPins.factory ||
      !tokenCode || keccak256(tokenCode) !== marketPins.tamm || !tokenImplementationCode || keccak256(tokenImplementationCode) !== marketPins.tammImplementationHash ||
      !wethCode || keccak256(wethCode) !== runtimePins.deployments.legacy.runtimeCodeHashes["0x4200000000000000000000000000000000000006"] ||
      tammDecimals !== 6 || wethDecimals !== 18) {
    throw new Error("The tAMM pool implementation could not be verified.");
  }
}

export async function verifyTammNativeMarket(client: PublicClient, reuseRecent = false): Promise<void> {
  const [, helperCode] = await Promise.all([
    verifyTammDirectMarket(client, reuseRecent),
    client.getBytecode({ address: TAMM_NATIVE_HELPER }),
  ]);
  if (!helperCode || keccak256(helperCode) !== marketPins.helper) {
    throw new Error("The verified native execution contract is unavailable.");
  }
}

export async function quoteNativeTamm(
  client: PublicClient,
  direction: "buy" | "sell",
  amountIn: bigint,
  slippageBps: number,
  atBlock?: bigint,
): Promise<NativeTammQuote> {
  if (amountIn <= 0n) {
    throw new Error("Enter an amount greater than zero.");
  }
  const tokenIn = direction === "buy" ? WETH_ADDRESS : TAMM_ADDRESS;
  const [, { blockNumber, amountOut }] = await Promise.all([
    verifyTammDirectMarket(client, true),
    (atBlock === undefined ? client.getBlockNumber() : Promise.resolve(atBlock)).then(async blockNumber => ({
      blockNumber,
      amountOut: await client.readContract({
        address: TAMM_NATIVE_POOL,
        abi: tammPoolAbi,
        functionName: "quoteExactIn",
        args: [tokenIn, amountIn],
        blockNumber,
      }),
    })),
  ]);
  if (amountOut <= 0n) {
    throw new Error("The current pool quote returned no output.");
  }
  return {
    blockNumber,
    expiresAtMs: Date.now() + 30_000,
    amountIn,
    amountOut,
    minimumAmountOut: minimumOutput(amountOut, slippageBps),
    direction,
    feeBps: 100,
  };
}

export async function prepareNativeBuy(
  client: PublicClient,
  account: Address,
  amountIn: bigint,
  quote: NativeTammQuote,
) {
  if (quote.direction !== "buy" || quote.amountIn !== amountIn) {
    throw new Error("The native buy quote no longer matches the entered amount.");
  }
  if (Date.now() >= quote.expiresAtMs) {
    throw new Error("The quote expired. Obtain a fresh quote.");
  }
  const [, block] = await Promise.all([
    verifyTammNativeMarket(client, true),
    client.getBlock(),
  ]);
  const deadline = block.timestamp + 900n;
  const args = [
    TAMM_NATIVE_POOL,
    quote.minimumAmountOut,
    account,
    deadline,
    "0x0000000000000000000000000000000000000000" as Address,
  ] as const;
  const request = {
    account,
    address: TAMM_NATIVE_HELPER,
    abi: ammoraV3NativeRouterAbi,
    functionName: "swapPoolExactInNative",
    args,
    value: amountIn,
  } as const;
  const [, gas] = await Promise.all([
    client.simulateContract(request),
    client.estimateContractGas(request),
  ]);
  return { to: TAMM_NATIVE_HELPER, value: amountIn, args, deadline, gas };
}

export async function prepareTammDirectSwap(
  client: PublicClient,
  account: Address,
  amountIn: bigint,
  quote: NativeTammQuote,
  reviewedMinimum: bigint,
): Promise<{ to: Address; args: readonly [Address, bigint, bigint, Address, bigint, Address]; deadline: bigint }> {
  if (quote.amountIn !== amountIn || quote.amountOut < reviewedMinimum || reviewedMinimum <= 0n) {
    throw new Error("The current quote cannot meet the reviewed terms.");
  }
  if (Date.now() >= quote.expiresAtMs) {
    throw new Error("The quote expired. Obtain a fresh quote.");
  }
  const block = await client.getBlock({ blockNumber: quote.blockNumber });
  if (block.number !== quote.blockNumber) throw new Error("The reviewed pool block is unavailable.");
  const deadline = block.timestamp + 900n;
  const args = [
    quote.direction === "buy" ? WETH_ADDRESS : TAMM_ADDRESS,
    amountIn,
    reviewedMinimum,
    account,
    deadline,
    "0x0000000000000000000000000000000000000000" as Address,
  ] as const;
  await client.simulateContract({
    account,
    address: TAMM_NATIVE_POOL,
    abi: tammPoolAbi,
    functionName: "swapExactIn",
    args,
    blockNumber: quote.blockNumber,
  });
  return { to: TAMM_NATIVE_POOL, args, deadline };
}

const allowanceAbi = parseAbi(["function allowance(address owner, address spender) view returns (uint256)"]);

export async function readTammSwapAllowance(
  client: Pick<PublicClient, "getBlockNumber" | "readContract">,
  owner: Address,
  token: Address,
  amount: bigint,
  approvalBlock?: bigint,
  checkIntent?: () => Promise<void>,
  retryDelays = [250, 500, 1_000, 2_000, 3_000],
) {
  for (let attempt = 0; ; attempt++) {
    await checkIntent?.();
    try {
      const blockNumber = await client.getBlockNumber({ cacheTime: 0 });
      if (approvalBlock === undefined || blockNumber >= approvalBlock) {
        const allowance = await client.readContract({
          address: token, abi: allowanceAbi, functionName: "allowance", args: [owner, TAMM_NATIVE_POOL], blockNumber,
        });
        if (approvalBlock === undefined || allowance >= amount) return { blockNumber, allowance };
      }
    } catch {
      if (approvalBlock === undefined) throw new Error("Allowance unavailable.");
    }
    if (attempt >= retryDelays.length) throw new Error("Approval is confirmed but allowance is not ready.");
    await new Promise(resolve => setTimeout(resolve, retryDelays[attempt]));
  }
}

export type TrackedSwapHash = {
  hash: Hash;
  replacement?: "cancelled" | "replaced" | "repriced";
};

export function waitForSwapReceipt(
  client: Pick<PublicClient, "waitForTransactionReceipt">,
  pending: TrackedSwapHash,
  onReplacement: () => void,
) {
  return client.waitForTransactionReceipt({
    hash: pending.hash,
    timeout: 120_000,
    onReplaced: replacement => {
      pending.hash = replacement.transaction.hash;
      pending.replacement = replacement.reason;
      onReplacement();
    },
  });
}
