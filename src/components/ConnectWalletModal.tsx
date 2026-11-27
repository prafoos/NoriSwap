"use client";

import { useState } from "react";
import Image from "next/image";
import { Check, Copy, ExternalLink, LoaderCircle, LogOut, Wallet, X } from "lucide-react";
import { useAccount, useConnect, useConnectors, useDisconnect, useSwitchChain } from "wagmi";
import { GIWA_CHAIN_ID, GIWA_EXPLORER_URL } from "@/lib/chain";
import { getRabbyProvider } from "@/lib/web3";

type Props = {
  isOpen: boolean;
  onClose: () => void;
};

function isRabby(connector: { id: string; name: string }) {
  return /rabby/i.test(`${connector.id} ${connector.name}`);
}

function walletRows(connectors: ReturnType<typeof useConnectors>) {
  const rabbyProvider = getRabbyProvider();
  const installed = connectors.filter((connector) => connector.id !== "rabby");
  const foundRabby = installed.some(isRabby);
  if (rabbyProvider && !foundRabby) {
    const fallback = connectors.find((connector) => connector.id === "rabby");
    if (fallback) installed.push(fallback);
  }

  const seenRabby = new Set<string>();
  return installed.filter((connector) => {
    if (!isRabby(connector)) return true;
    if (seenRabby.size) return false;
    seenRabby.add(connector.id);
    return true;
  });
}

export function ConnectWalletModal({ isOpen, onClose }: Props) {
  const { address, chainId, isConnected } = useAccount();
  const connectors = useConnectors();
  const { connectAsync, isPending } = useConnect();
  const { disconnectAsync, isPending: disconnecting } = useDisconnect();
  const { switchChainAsync, isPending: switching } = useSwitchChain();
  const [connectingId, setConnectingId] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  if (!isOpen) return null;

  const availableWallets = walletRows(connectors);

  async function connectWallet(connector: (typeof availableWallets)[number]) {
    setError("");
    setMessage("");
    setConnectingId(connector.uid);
    try {
      await connectAsync({ connector, chainId: GIWA_CHAIN_ID });
      onClose();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : `Could not connect ${connector.name}.`);
    } finally {
      setConnectingId("");
    }
  }

  async function copyAddress() {
    if (!address) return;
    setError("");
    try {
      await navigator.clipboard.writeText(address);
      setMessage("Wallet address copied.");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not copy the wallet address.");
    }
  }

  async function switchToGiwa() {
    setError("");
    setMessage("");
    try {
      await switchChainAsync({ chainId: GIWA_CHAIN_ID });
      setMessage("Switched to GIWA Sepolia.");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not switch to GIWA Sepolia.");
    }
  }

  async function disconnectWallet() {
    setError("");
    setMessage("");
    try {
      await disconnectAsync();
      setMessage("Wallet disconnected.");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not disconnect the wallet.");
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
                {connector.icon ? (
                  <Image
                    src={connector.icon}
                    alt=""
                    width={32}
                    height={32}
                    unoptimized
                    className="h-8 w-8 rounded-md"
                  />
                ) : (
                  <span className="flex h-8 w-8 items-center justify-center rounded-md bg-white/[0.06] text-cyan-200">
                    <Wallet size={16} />
                  </span>
                )}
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
