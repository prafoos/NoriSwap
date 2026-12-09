"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useAccount } from "wagmi";
import type { AmmoraAmmPoolMetrics } from "@ammora-protocol/sdk";
import { AlertCircle, ArrowLeftRight, Check, ChevronRight, Droplets, Layers3, Sparkles, Wallet, X } from "lucide-react";
import { FaucetCard } from "@/components/FaucetCard";
import { StakeCard } from "@/components/StakeCard";
import { Navbar } from "@/components/Navbar";
import { SwapCard } from "@/components/SwapCard";
import { ConnectWalletModal } from "@/components/ConnectWalletModal";
import {
  discoverGiwaOnchainPoolsDetailed,
  fetchAmmoraData,
  attestGiwaDeployment,
  invalidateGiwaAttestation,
  type AmmoraAttestationResult,
  type AmmoraPoolOption,
} from "@/lib/ammora";

type Module = "swap" | "stake" | "faucet";
type Toast = {
  id: number;
  message: string;
  kind: "success" | "error";
  link?: { href: string; label: string };
};

export default function Home() {
  const [module, setModule] = useState<Module>("swap");
  const { address: account, chainId } = useAccount();
  const [pools, setPools] = useState<AmmoraAmmPoolMetrics[]>([]);
  const [rpcPools, setRpcPools] = useState<AmmoraPoolOption[]>([]);
  const swapPools = useMemo(() => [...pools, ...rpcPools], [pools, rpcPools]);
  const [selectedPoolAddress, setSelectedPoolAddress] = useState<string>();
  const [, setPoolLoading] = useState(true);
  const [, setPoolError] = useState("");
  const [discoveryAttempt] = useState(0);
  const [indexerLoaded, setIndexerLoaded] = useState(false);
  const [indexerAttempt] = useState(0);
  const [walletModalOpen, setWalletModalOpen] = useState(false);
  const [toast, setToast] = useState<Toast>();
  const [, setAttestation] = useState<AmmoraAttestationResult>({
    status: "pending",
    retrievedAt: 0,
    chainId: 91342,
    reason: null,
  });

  const notify = useCallback((
    message: string,
    kind: "success" | "error" = "success",
    link?: { href: string; label: string },
  ) => {
    setToast(current => current?.message === message && current.link?.href === link?.href
      ? current
      : { id: Date.now(), message, kind, link });
  }, []);
  const openWallet = useCallback(() => {
    setWalletModalOpen(true);
  }, []);

  useEffect(() => {
    const timer = toast?.kind === "success" ? window.setTimeout(() => setToast(undefined), 3_000) : undefined;
    return () => {
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [toast]);

  useEffect(() => {
    if (chainId !== undefined && chainId !== 91342) {
      invalidateGiwaAttestation("NoriSwap requires GIWA Sepolia.");
      setAttestation({
        status: "failed",
        retrievedAt: Date.now(),
        chainId,
        reason: "NoriSwap requires GIWA Sepolia.",
      });
      return;
    }
    let active = true;
    void attestGiwaDeployment().then((result) => {
      if (active) setAttestation(result);
    });
    return () => {
      active = false;
    };
  }, [chainId]);

  useEffect(() => {
    if (module !== "swap") return;
    const controller = new AbortController();
    setPoolLoading(true);
    setPoolError("");
    void discoverGiwaOnchainPoolsDetailed().then((result) => {
      if (controller.signal.aborted) return;
      setRpcPools(result.pools);
      setPoolLoading(false);
      if (result.status === "unavailable") {
        setPoolError(result.reason ?? "On-chain pool discovery is unavailable.");
      } else if (result.status === "partial") {
        setPoolError("Pool discovery incomplete.");
      } else if (result.coverage === "recent-only") {
        setPoolError("");
      }
    }).catch((error: unknown) => {
      if (controller.signal.aborted) return;
      setPoolLoading(false);
      setPoolError(error instanceof Error ? error.message : "On-chain pool discovery is unavailable.");
    });
    return () => {
      controller.abort();
    };
  }, [discoveryAttempt, module]);

  useEffect(() => {
    if (module !== "swap" || indexerLoaded) return;
    const controller = new AbortController();
    void fetchAmmoraData({ signal: controller.signal }).then((result) => {
      if (controller.signal.aborted) return;
      setPools(result.pools);
      setIndexerLoaded(true);
      setPoolError(result.error ?? "");
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) {
        setPoolError(error instanceof Error ? error.message : "Pool data is unavailable.");
      }
    });
    return () => controller.abort();
  }, [indexerAttempt, indexerLoaded, module]);

  const tabs: { id: Module; label: string }[] = [
    { id: "swap", label: "Swap" },
    { id: "stake", label: "Stake" },
    { id: "faucet", label: "Faucet" },
  ];

  return (
    <main className="app-page">
      <Navbar address={account} chainId={chainId} onConnect={openWallet} navigation={
        <nav className="module-nav" role="tablist" aria-label="NoriSwap modules">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              role="tab"
              aria-selected={module === tab.id}
              onClick={() => setModule(tab.id)}
              className={module === tab.id ? "active" : ""}
            >
              {tab.id === "swap" ? <ArrowLeftRight size={15} /> : tab.id === "stake" ? <Layers3 size={15} /> : <Droplets size={15} />}{tab.label}
            </button>
          ))}
        </nav>
      } />
      <div className="app-stage">

        <section className="shared-frame" data-module={module}>
          {module === "swap" && (
            <div className="swap-composition">
              <aside className="swap-intro">
                <div className="intro-eyebrow"><span /> AMMORA POOLS</div>
                <h1>Swap, Stake<br />and <em>Earn.</em></h1>
                <p>Explore on-chain swaps and staking on GIWA Sepolia, powered by Ammora.</p>
                <div className="intro-features">
                  <div><span><ArrowLeftRight size={18} /></span><p><strong>On-chain swaps</strong><small>Trade directly on GIWA Sepolia</small></p></div>
                  <div><span><Sparkles size={18} /></span><p><strong>Staking rewards</strong><small>Explore your tAMM position</small></p></div>
                  <div><span><Wallet size={18} /></span><p><strong>Ammora integration</strong><small>One place to access DeFi</small></p></div>
                </div>
              </aside>
              <SwapCard
                pools={swapPools}
                selectedPoolAddress={selectedPoolAddress}
                onPoolSelect={setSelectedPoolAddress}
                onConnect={openWallet}
                onToast={notify}
              />
              <StakeCard overviewOnly onConnect={openWallet} onToast={notify} />
            </div>
          )}
          {module === "stake" && <StakeCard onConnect={openWallet} onToast={notify} />}
          {module === "faucet" && <FaucetCard onConnect={openWallet} />}
        </section>

        <footer className="app-footer">
          <span>NoriSwap · Powered by Ammora</span>
          <a href="https://ammora.org" target="_blank" rel="noopener noreferrer">
            Ammora Protocol <ChevronRight size={11} />
          </a>
        </footer>
      </div>

      <ConnectWalletModal
        isOpen={walletModalOpen}
        onClose={() => setWalletModalOpen(false)}
      />

      {toast && (
        <div
          role={toast.kind === "error" ? "alert" : "status"}
          className={`fixed right-5 top-5 z-50 flex max-w-[min(400px,calc(100vw-40px))] items-center gap-2 rounded-xl border px-3.5 py-3 text-xs shadow-xl backdrop-blur-xl ${toast.kind === "success" ? "border-cyan-300/25 bg-[#101c2c]/95 text-cyan-100" : "border-rose-400/20 bg-[#1d1215]/95 text-rose-100"}`}
        >
          {toast.kind === "success" ? <Check size={14} /> : <AlertCircle size={14} />}
          <span className="flex-1">{toast.message}</span>
          {toast.link && (
            <a
              href={toast.link.href}
              target="_blank"
              rel="noopener noreferrer"
              className="shrink-0 underline underline-offset-2"
            >
              {toast.link.label}
            </a>
          )}
          <button onClick={() => setToast(undefined)} aria-label="Dismiss notification" className="text-current/60 hover:text-current"><X size={13} /></button>
        </div>
      )}
    </main>
  );
}
