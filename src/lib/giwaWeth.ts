import { encodeFunctionData, keccak256, parseAbi, type Address, type PublicClient } from "viem";
import { GIWA_CHAIN_ID } from "./chain.ts";
import { WETH_TOKEN } from "./tokens.ts";
import runtimePins from "./runtime-pins.giwa.json" with { type: "json" };

const wethAbi = parseAbi([
  "function decimals() view returns (uint8)",
  "function deposit() payable",
  "function withdraw(uint256 amount)",
]);
const wethRuntimeHash = runtimePins.deployments.legacy.runtimeCodeHashes[WETH_TOKEN.address.toLowerCase() as
  keyof typeof runtimePins.deployments.legacy.runtimeCodeHashes];

export function buildWethConversion(kind: "wrap" | "unwrap", amount: bigint) {
  if (amount <= 0n) throw new Error("Enter a positive conversion amount.");
  return {
    to: WETH_TOKEN.address,
    data: kind === "wrap"
      ? encodeFunctionData({ abi: wethAbi, functionName: "deposit" })
      : encodeFunctionData({ abi: wethAbi, functionName: "withdraw", args: [amount] }),
    value: kind === "wrap" ? amount : 0n,
  };
}

export async function verifyGiwaWeth(client: Pick<PublicClient, "getChainId" | "getCode" | "readContract">) {
  const address = WETH_TOKEN.address;
  const [chainId, code, decimals] = await Promise.all([
    client.getChainId(),
    client.getCode({ address }),
    client.readContract({ address, abi: wethAbi, functionName: "decimals" }),
  ]);
  if (chainId !== GIWA_CHAIN_ID || !code || code === "0x" || keccak256(code) !== wethRuntimeHash || decimals !== WETH_TOKEN.decimals) {
    throw new Error("GIWA WETH identity could not be verified.");
  }
  return true;
}

export async function simulateWethConversion(
  client: Pick<PublicClient, "call" | "estimateGas">,
  account: Address,
  transaction: ReturnType<typeof buildWethConversion>,
) {
  const request = { account, ...transaction };
  const [, gas] = await Promise.all([client.call(request), client.estimateGas(request)]);
  if (gas <= 0n) throw new Error("Network fees unavailable.");
  return gas;
}
