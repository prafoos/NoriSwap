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
import { isInjectedProvider, validateWalletAnnouncement } from "./wallet";

type RabbyProvider = EIP1193Provider & {
  isRabby?: true;
  providers?: RabbyProvider[];
};

function findRabbyProvider(provider?: RabbyProvider): RabbyProvider | undefined {
  try {
    const providers = Array.isArray(provider?.providers) ? provider.providers.slice(0, 16) : [];
    return [...providers, provider].find((candidate): candidate is RabbyProvider =>
      isInjectedProvider(candidate) && candidate?.isRabby === true);
  } catch {
    return undefined;
  }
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
  multiInjectedProviderDiscovery: false,
  ssr: true,
});

export function getRabbyProvider(): RabbyProvider | undefined {
  if (typeof window === "undefined") return undefined;
  try {
    return findRabbyProvider((window as Window & { ethereum?: RabbyProvider }).ethereum);
  } catch {
    return undefined;
  }
}

export type Eip6963ProviderDetail = NonNullable<ReturnType<typeof validateWalletAnnouncement>>;

export function announcedWalletConnector(detail: Eip6963ProviderDetail) {
  return injected({ target: {
    id: `eip6963-${detail.info.uuid}`,
    name: detail.info.name,
    provider: () => detail.provider,
  } });
}

export function discoverEip6963Providers(
  windowObject: Window,
  onProviders: (providers: Eip6963ProviderDetail[]) => void,
): () => void {
  const providers = new Map<string, Eip6963ProviderDetail>();
  const seen = new WeakSet<EIP1193Provider>();

  const announce = (event: Event) => {
    if (providers.size >= 16) return;
    const detail = validateWalletAnnouncement((event as CustomEvent<unknown>).detail);
    if (!detail || providers.has(detail.info.uuid) || seen.has(detail.provider)) return;
    seen.add(detail.provider);
    providers.set(detail.info.uuid, detail);
    onProviders(Array.from(providers.values()));
  };

  windowObject.addEventListener("eip6963:announceProvider", announce);
  windowObject.dispatchEvent(new Event("eip6963:requestProvider"));
  return () => {
    windowObject.removeEventListener("eip6963:announceProvider", announce);
  };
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
