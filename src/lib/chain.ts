import {
  defineChain,
  type Address,
} from "viem";

export const GIWA_CHAIN_ID = 91_342;
export const GIWA_RPC_URL = "https://sepolia-rpc.giwa.io";
export const GIWA_EXPLORER_URL = "https://sepolia-explorer.giwa.io";

export const giwaSepolia = defineChain({
  id: GIWA_CHAIN_ID,
  name: "GIWA Sepolia",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [GIWA_RPC_URL] } },
  blockExplorers: { default: { name: "GIWA Explorer", url: GIWA_EXPLORER_URL } },
  testnet: true,
});

export function asAddress(value: string): Address {
  if (!/^0x[0-9a-fA-F]{40}$/.test(value)) {
    throw new Error("Invalid token address");
  }
  return value as Address;
}
