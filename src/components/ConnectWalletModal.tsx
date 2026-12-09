"use client";

import { useEffect, useRef, useState } from "react";
import { Check, Copy, ExternalLink, LoaderCircle, LogOut, Wallet, X } from "lucide-react";
import { useAccount, useConnect, useConnectors, useDisconnect, useSwitchChain } from "wagmi";
import type { EIP1193Provider } from "viem";
import { GIWA_CHAIN_ID, GIWA_EXPLORER_URL } from "@/lib/chain";
import { announcedWalletConnector, discoverEip6963Providers, getRabbyProvider, type Eip6963ProviderDetail } from "@/lib/web3";
import { validateWalletIcon, walletErrorMessage } from "@/lib/wallet";
import { giwaSepolia } from "@/lib/chain";

type Props = {
  isOpen: boolean;
  onClose: () => void;
};

function walletRows(connectors: ReturnType<typeof useConnectors>, announced: Eip6963ProviderDetail[]) {
  const rabbyProvider = getRabbyProvider();
  const fallback = rabbyProvider && !announced.some(detail => detail.provider === rabbyProvider)
    ? connectors.find(connector => connector.id === "rabby")
    : undefined;
  return [
    ...announced.map(detail => ({ uid: detail.info.uuid, name: detail.info.name, icon: detail.info.icon, target: announcedWalletConnector(detail) })),
    ...(fallback ? [{ uid: fallback.uid, name: fallback.name, icon: fallback.icon, target: fallback }] : []),
  ];
}

function WalletIcon({ icon }: { icon?: string }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [icon]);
  const validated = validateWalletIcon(icon);
  if (!validated || failed) {
    return (
      <span
        aria-hidden="true"
        className="flex h-8 w-8 items-center justify-center rounded-md bg-white/[0.06] text-cyan-200"
      >
        <Wallet size={16} />
      </span>
    );
  }
  return (
    // Native img avoids Next.js runtime image-host validation for provider Data URIs.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={validated.src}
      alt=""
      width={32}
      height={32}
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className="h-8 w-8 rounded-md object-contain"
    />
  );
}

export function ConnectWalletModal({ isOpen, onClose }: Props) {
  const { address, chainId, isConnected, connector: activeConnector } = useAccount();
  const connectors = useConnectors();
  const { connectAsync, isPending } = useConnect();
  const { disconnectAsync, isPending: disconnecting } = useDisconnect();
  const { switchChainAsync, isPending: switching } = useSwitchChain();
  const [connectingId, setConnectingId] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [announced, setAnnounced] = useState<Eip6963ProviderDetail[]>([]);
  const connecting = useRef(false);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeButtonRef.current?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      previousFocusRef.current?.focus();
    };
  }, [isOpen, onClose]);

  useEffect(() => {
    if (!isOpen || typeof window === "undefined") return;
    setAnnounced([]);
    return discoverEip6963Providers(window, setAnnounced);
  }, [isOpen]);

  if (!isOpen) return null;

  const availableWallets = walletRows(connectors, announced);

  async function connectWallet(connector: (typeof availableWallets)[number]) {
    if (isPending || connecting.current) return;
    connecting.current = true;
    setError("");
    setMessage("");
    setConnectingId(connector.uid);
    try {
      await connectAsync({ connector: connector.target, chainId: GIWA_CHAIN_ID });
      onClose();
    } catch (caught) {
      setError(walletErrorMessage(caught));
    } finally {
      connecting.current = false;
      setConnectingId("");
    }
  }

  async function copyAddress() {
    if (!address) return;
    setError("");
    try {
      await navigator.clipboard.writeText(address);
      setMessage("Wallet address copied.");
    } catch {
      setError("Could not access the clipboard.");
    }
  }

  async function switchToGiwa() {
    setError("");
    setMessage("");
    try {
      await switchChainAsync({ chainId: GIWA_CHAIN_ID });
      setMessage("Switched to GIWA Sepolia.");
    } catch (caught) {
      const code = (caught as { code?: number } | null)?.code;
      if (code === 4902) {
        try {
          const provider = await activeConnector?.getProvider() as EIP1193Provider | undefined;
          if (!provider) throw new Error("GIWA Sepolia is not registered in this wallet.");
          await provider.request({
            method: "wallet_addEthereumChain",
            params: [{
              chainId: `0x${GIWA_CHAIN_ID.toString(16)}`,
              chainName: giwaSepolia.name,
              nativeCurrency: giwaSepolia.nativeCurrency,
              rpcUrls: giwaSepolia.rpcUrls.default.http,
              blockExplorerUrls: giwaSepolia.blockExplorers
                ? [giwaSepolia.blockExplorers.default.url]
                : [],
            }],
          });
          await switchChainAsync({ chainId: GIWA_CHAIN_ID });
          setMessage("Added and switched to GIWA Sepolia.");
          return;
        } catch (fallbackError) {
          setError(walletErrorMessage(fallbackError));
          return;
        }
      }
      setError(walletErrorMessage(caught));
    }
  }

  async function disconnectWallet() {
    setError("");
    setMessage("");
    try {
      await disconnectAsync();
      setMessage("Wallet disconnected.");
    } catch (caught) {
      setError(walletErrorMessage(caught));
    }
  }

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/70 p-4"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="connect-wallet-title"
        className="w-full max-w-[400px] overflow-hidden rounded-xl border border-white/[0.1] bg-[#11151c]"
      >
        <header className="flex items-center justify-between border-b border-white/[0.07] px-4 py-3.5">
          <div>
            <h2 id="connect-wallet-title" className="text-sm font-semibold text-slate-100">
              {isConnected ? "Wallet" : "Connect a wallet"}
            </h2>
            <p className="mt-1 text-[11px] text-slate-500">
              {isConnected ? "Connected to NoriSwap" : "Choose an installed browser wallet"}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            ref={closeButtonRef}
            aria-label="Close wallet dialog"
            className="inline-flex h-9 w-9 items-center justify-center rounded-md text-slate-500 hover:bg-white/[0.05] hover:text-slate-200"
          >
            <X size={16} />
          </button>
        </header>

        {isConnected && address ? (
          <div className="space-y-2 p-4">
            <div className="rounded-lg border border-white/[0.07] bg-[#0c1016] p-3">
              <p className="text-[10px] uppercase tracking-[0.12em] text-slate-600">Address</p>
              <p className="mono mt-1 break-all text-xs text-slate-200">{address}</p>
              <button
                type="button"
                onClick={() => void copyAddress()}
                className="mt-3 inline-flex min-h-[40px] items-center gap-2 text-xs text-cyan-200 hover:text-cyan-100"
              >
                <Copy size={13} /> Copy address
              </button>
            </div>
            <button
              type="button"
              onClick={() => void switchToGiwa()}
              disabled={switching || chainId === GIWA_CHAIN_ID}
              className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-md border border-cyan-300/20 bg-cyan-300/[0.08] px-3 text-xs font-medium text-cyan-100 hover:bg-cyan-300/[0.13] disabled:opacity-50"
            >
              {switching ? <LoaderCircle size={14} className="animate-spin" /> : <ExternalLink size={14} />}
              {chainId === GIWA_CHAIN_ID ? "On GIWA Sepolia (91342)" : "Switch to GIWA Sepolia (91342)"}
            </button>
            <a
              href={`${GIWA_EXPLORER_URL}/address/${address}`}
              target="_blank"
              rel="noopener noreferrer"
              className="flex min-h-[44px] items-center justify-center gap-2 rounded-md border border-white/[0.07] text-xs text-slate-300 hover:bg-white/[0.04]"
            >
              View on explorer <ExternalLink size={13} />
            </a>
            <button
              type="button"
              onClick={() => void disconnectWallet()}
              disabled={disconnecting}
              className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-md border border-rose-300/15 text-xs text-rose-200 hover:bg-rose-300/[0.06] disabled:opacity-50"
            >
              {disconnecting ? <LoaderCircle size={14} className="animate-spin" /> : <LogOut size={14} />}
              Disconnect wallet
            </button>
          </div>
        ) : (
          <div className="max-h-[min(60vh,480px)] space-y-1 overflow-y-auto p-2">
            {availableWallets.map((connector) => (
              <button
                type="button"
                key={connector.uid}
                onClick={() => void connectWallet(connector)}
                disabled={isPending}
                className="flex min-h-[56px] w-full items-center gap-3 rounded-lg px-3 text-left hover:bg-white/[0.05] disabled:opacity-50"
              >
                <WalletIcon icon={connector.icon} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-xs font-medium text-slate-200">{connector.name}</span>
                  <span className="mt-1 block text-[10px] text-emerald-300">Installed</span>
                </span>
                {connectingId === connector.uid ? (
                  <LoaderCircle size={15} className="animate-spin text-cyan-200" />
                ) : (
                  <Check size={14} className="text-slate-600" />
                )}
              </button>
            ))}
            {!availableWallets.length && (
              <p className="px-3 py-8 text-center text-xs leading-5 text-slate-500">
                No injected wallets detected. Install or enable a browser wallet, then reload this page.
              </p>
            )}
          </div>
        )}

        {(error || message) && (
          <p
            role={error ? "alert" : "status"}
            className={`border-t border-white/[0.07] px-4 py-3 text-[11px] ${error ? "text-rose-300" : "text-emerald-300"}`}
          >
            {error || message}
          </p>
        )}
      </section>
    </div>
  );
}
