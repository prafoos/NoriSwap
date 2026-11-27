"use client";

import { useState } from "react";
import { ArrowDownToLine, ExternalLink, LoaderCircle, Wallet } from "lucide-react";
import { useAccount, useSwitchChain } from "wagmi";
import { GIWA_CHAIN_ID } from "@/lib/chain";

type Props = {
  onConnect: () => void;
};

const faucets = [
  {
    name: "GIWA Sepolia faucet",
    detail: "Official network faucet",
    href: "https://faucet.giwa.io",
  },
  {
    name: "Lambda256 faucet",
    detail: "GIWA Sepolia ETH",
    href: "https://faucet.lambda256.io/giwa-sepolia",
  },
  {
    name: "Ammora Season 2",
    detail: "$tAMM community rewards",
    href: "https://ammora.org/waitlist",
  },
];

export function FaucetCard({ onConnect }: Props) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const { isConnected, chainId } = useAccount();
  const { switchChainAsync, isPending } = useSwitchChain();

  async function addNetwork() {
    if (!isConnected) {
      setMessage("Connect a wallet to switch to GIWA Sepolia.");
      onConnect();
      return;
    }
    setBusy(true);
    setMessage("");
    try {
      if (chainId !== GIWA_CHAIN_ID) {
        await switchChainAsync({ chainId: GIWA_CHAIN_ID });
      }
      setMessage("GIWA Sepolia is ready in your wallet.");
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : "Could not switch to GIWA Sepolia.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="surface rounded-xl p-4 sm:p-5" aria-label="Faucet">
      <div className="mb-5">
        <h1 className="text-[15px] font-semibold tracking-[-0.025em]">Testnet faucet</h1>
        <p className="mt-1 text-[11px] text-slate-500">Get test assets to explore NoriSwap</p>
      </div>
      <div className="rounded-lg border border-white/[0.07] bg-[#0c1016] p-3.5">
        <div className="mb-3 flex items-center gap-2 text-xs font-medium text-slate-200">
          <Wallet size={14} className="text-cyan-300" />
          GIWA Sepolia
        </div>
        <div className="grid grid-cols-2 gap-2 text-[11px]">
          <span className="text-slate-500">Chain ID</span><span className="mono text-right text-slate-300">91342</span>
          <span className="text-slate-500">Native token</span><span className="mono text-right text-slate-300">ETH</span>
          <span className="text-slate-500">RPC</span><span className="mono truncate text-right text-slate-400">sepolia-rpc.giwa.io</span>
        </div>
        <button onClick={addNetwork} disabled={busy || isPending} className="secondary-button mt-4">
          {busy || isPending ? <LoaderCircle size={14} className="animate-spin" /> : <ArrowDownToLine size={14} />}
          Switch to GIWA Sepolia
        </button>
        {message && <p role="status" className="mt-2 text-[11px] leading-4 text-slate-400">{message}</p>}
      </div>

      <div className="mt-5">
        <p className="mb-2.5 text-[10px] font-medium uppercase tracking-[0.12em] text-slate-600">Verified resources</p>
        <div className="divide-y divide-white/[0.06]">
          {faucets.map((faucet) => (
            <a
              key={faucet.href}
              href={faucet.href}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center justify-between py-3 transition hover:text-cyan-200"
            >
              <span>
                <span className="block text-xs text-slate-300">{faucet.name}</span>
                <span className="mt-1 block text-[10px] text-slate-600">{faucet.detail}</span>
              </span>
              <ExternalLink size={14} className="text-slate-600" />
            </a>
          ))}
        </div>
      </div>
      <p className="mt-4 border-t border-white/[0.06] pt-3 text-[10px] leading-4 text-slate-600">
        Test tokens have no monetary value. Faucet availability and eligibility are controlled by each provider.
      </p>
    </section>
  );
}
