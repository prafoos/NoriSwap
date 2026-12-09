"use client";

import { useState, type ReactNode } from "react";
import Image from "next/image";
import Link from "next/link";
import { ArrowUpRight, CircleCheck, LogOut, Wallet } from "lucide-react";
import { useDisconnect } from "wagmi";
import { GIWA_CHAIN_ID } from "@/lib/chain";
import { walletErrorMessage } from "@/lib/wallet";

type Props = {
  address?: string;
  chainId?: number;
  onConnect: () => void;
  navigation: ReactNode;
};

function compactAddress(address: string) {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

export function Navbar({ address, chainId, onConnect, navigation }: Props) {
  const { disconnectAsync, isPending } = useDisconnect();
  const [disconnectError, setDisconnectError] = useState("");
  const isCorrectNetwork = chainId === GIWA_CHAIN_ID;

  async function disconnectWallet() {
    setDisconnectError("");
    try {
      await disconnectAsync();
    } catch (error) {
      setDisconnectError(walletErrorMessage(error));
    }
  }

  return (
    <header className="app-navbar flex min-h-[72px] flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-white/[0.07] px-0 py-3 sm:flex-nowrap sm:py-0">
      <Link href="/" className="flex min-w-0 items-center gap-2.5" aria-label="NoriSwap home">
        <Image src="/noriswap-logo.svg" alt="" width={38} height={38} priority />
        <span className="brand-copy"><span>NoriSwap</span><small>Powered by Ammora</small></span>
      </Link>
      {navigation}
      <div className="wallet-controls ml-auto flex items-center gap-2">
        <div className="inline-flex items-center gap-2 rounded-md border border-white/[0.08] bg-white/[0.025] px-2.5 py-2 text-[10px] text-slate-400 sm:px-3 sm:text-[11px]">
          <span className={`h-1.5 w-1.5 rounded-full ${isCorrectNetwork ? "bg-emerald-400" : "bg-amber-400"}`} />
          <span className="sm:hidden">GIWA</span>
          <span className="hidden sm:inline">GIWA Sepolia</span>
          <span className="mono hidden text-slate-600 sm:inline">91342</span>
        </div>
        <button
          onClick={onConnect}
          className="inline-flex min-h-[44px] items-center gap-2 rounded-md border border-cyan-300/25 bg-cyan-300/[0.08] px-3 text-xs font-medium text-cyan-100 transition hover:bg-cyan-300/[0.14] sm:min-h-9"
        >
          {address && isCorrectNetwork ? (
            <CircleCheck size={14} className="text-emerald-400" />
          ) : address ? (
            <ArrowUpRight size={14} />
          ) : (
            <Wallet size={14} />
          )}
          <span className="wallet-connect-label">
            {address && isCorrectNetwork ? compactAddress(address) : address ? "Switch network" : "Connect wallet"}
          </span>
        </button>
        {address && (
          <button
            onClick={() => void disconnectWallet()}
            disabled={isPending}
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md border border-white/[0.08] px-2.5 text-xs text-slate-400 transition hover:border-rose-300/20 hover:text-rose-200 disabled:opacity-50 sm:min-h-9"
          >
            <LogOut size={13} />
            <span className="hidden sm:inline">{isPending ? "Disconnecting…" : "Disconnect"}</span>
            <span className="sm:hidden sr-only">Disconnect</span>
          </button>
        )}
      </div>
      {disconnectError && (
        <p role="alert" className="w-full text-right text-[10px] text-rose-300">
          {disconnectError}
        </p>
      )}
    </header>
  );
}
