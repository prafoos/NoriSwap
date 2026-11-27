"use client";

import { QueryClient } from "@tanstack/react-query";
import { createConfig } from "wagmi";
import { injected } from "wagmi/connectors/injected";
import {
  createPublicClient,
  type EIP1193Provider,
  http,
} from "viem";
import { GIWA_CHAIN_ID, GIWA_RPC_URL, giwaSepolia } from "./chain";

type RabbyProvider = EIP1193Provider & {
  isRabby?: true;
  providers?: RabbyProvider[];
};

function findRabbyProvider(provider?: RabbyProvider): RabbyProvider | undefined {
  const providers = provider?.providers ?? [];
  return providers.find((candidate) => candidate.isRabby) ??
    (provider?.isRabby ? provider : undefined);
}

const rabbyConnector = injected({
  target: {
    id: "rabby",
    name: "Rabby Wallet",
    provider: (targetWindow) => findRabbyProvider(targetWindow?.ethereum),
  },
});

export const wagmiConfig = createConfig({
  chains: [giwaSepolia],
  connectors: [rabbyConnector],
  transports: {
    [GIWA_CHAIN_ID]: http(GIWA_RPC_URL),
  },
  multiInjectedProviderDiscovery: true,
  ssr: true,
});

export function getRabbyProvider(): RabbyProvider | undefined {
  if (typeof window === "undefined") return undefined;
  const ethereum = (window as Window & { ethereum?: RabbyProvider }).ethereum;
  return findRabbyProvider(ethereum);
}

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      refetchOnWindowFocus: false,
      retry: 1,
    },
  },
});

export const publicClient = createPublicClient({
  chain: giwaSepolia,
  transport: http(GIWA_RPC_URL, { timeout: 12_000 }),
});
