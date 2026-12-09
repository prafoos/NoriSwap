import type { Address } from "viem";

export const NATIVE_TOKEN_KEY = "native";

export const GIWA_ETH_TOKEN = {
  address: NATIVE_TOKEN_KEY,
  name: "GIWA Ether",
  symbol: "ETH",
  decimals: 18,
  isNative: true,
} as const;

export const WETH_TOKEN = {
  address: "0x4200000000000000000000000000000000000006" as Address,
  name: "Wrapped Ether",
  symbol: "WETH",
  decimals: 18,
  isNative: false,
} as const;

export const TAMM_TOKEN = {
  address: "0x10B3Cc2fc981277Ada576891CF649D0ABA768B06" as Address,
  name: "tAmm Coin",
  symbol: "tAMM",
  decimals: 6,
  isNative: false,
} as const;

export const WRAPPED_NATIVE_ADDRESS = WETH_TOKEN.address;
export const TAMM_ADDRESS = TAMM_TOKEN.address;
export const TOKEN_CONFIGS = [GIWA_ETH_TOKEN, WETH_TOKEN, TAMM_TOKEN] as const;

export const erc20Abi = [
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "owner", type: "address" }],
    outputs: [{ type: "uint256" }],
  },
  {
    type: "function",
    name: "allowance",
    stateMutability: "view",
    inputs: [
      { name: "owner", type: "address" },
      { name: "spender", type: "address" },
    ],
    outputs: [{ type: "uint256" }],
  },
  {
    type: "function",
    name: "approve",
    stateMutability: "nonpayable",
    inputs: [
      { name: "spender", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [{ type: "bool" }],
  },
] as const;
