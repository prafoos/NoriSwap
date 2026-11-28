"use client";

import { useCallback, useEffect, useState } from "react";
import { useAccount } from "wagmi";
import type {
  AmmoraAmmPoolMetrics,
  AmmoraPoolMetrics,
} from "@ammora-protocol/sdk";
import { AlertCircle, Check, ChevronRight, RefreshCw, X } from "lucide-react";
import { FaucetCard } from "@/components/FaucetCard";
import { LiquidityCard } from "@/components/LiquidityCard";
import { Navbar } from "@/components/Navbar";
import { PoolStats } from "@/components/PoolStats";
import { SwapCard } from "@/components/SwapCard";
import { ConnectWalletModal } from "@/components/ConnectWalletModal";
import {
  discoverGiwaOnchainPoolsDetailed,
  fetchAmmoraData,
  attestGiwaDeployment,
  invalidateGiwaAttestation,
  type AmmoraAttestationResult,
  type AmmoraPoolOption,
  type AmmoraPoolDiscoveryResult,
} from "@/lib/ammora";

type Module = "swap" | "liquidity" | "faucet";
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
  const [almmPools, setAlmmPools] = useState<AmmoraPoolMetrics[]>([]);
  const [rpcPools, setRpcPools] = useState<AmmoraPoolOption[]>([]);
  const [selectedPoolAddress, setSelectedPoolAddress] = useState<string>();
  const [poolLoading, setPoolLoading] = useState(true);
  const [poolError, setPoolError] = useState("");
  const [discoveryAttempt, setDiscoveryAttempt] = useState(0);
  const [indexerLoaded, setIndexerLoaded] = useState(false);
  const [indexerAttempt, setIndexerAttempt] = useState(0);
  const [walletModalOpen, setWalletModalOpen] = useState(false);
  const [toast, setToast] = useState<Toast>();
  const [attestation, setAttestation] = useState<AmmoraAttestationResult>({
    status: "pending",
    retrievedAt: 0,
    chainId: 91342,
    reason: null,
  });
  const [rpcDiscovery, setRpcDiscovery] = useState<AmmoraPoolDiscoveryResult | null>(null);

  const notify = useCallback((
    message: string,
    kind: "success" | "error" = "success",
    link?: { href: string; label: string },
  ) => {
    setToast({ id: Date.now(), message, kind, link });
  }, []);
  const openWallet = useCallback(() => {
    setWalletModalOpen(true);
  }, []);

  useEffect(() => {
    const timer = toast ? window.setTimeout(() => setToast(undefined), 4_500) : undefined;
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
    const controller = new AbortController();
    setPoolLoading(true);
    setPoolError("");
    void discoverGiwaOnchainPoolsDetailed().then((result) => {
      if (controller.signal.aborted) return;
      setRpcDiscovery(result);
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
  }, [discoveryAttempt]);

  useEffect(() => {
    if (module !== "liquidity" || indexerLoaded) return;
    const controller = new AbortController();
    void fetchAmmoraData({ signal: controller.signal }).then((result) => {
      if (controller.signal.aborted) return;
      setPools(result.pools);
      setAlmmPools(result.almmPools);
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
    { id: "liquidity", label: "Liquidity" },
    { id: "faucet", label: "Faucet" },
  ];
  const selectedPool =
    pools.find((pool) => pool.poolAddress === selectedPoolAddress) ?? pools[0];
  const activePoolCount = new Set(
    [...pools, ...rpcPools].map((pool) => pool.poolAddress.toLowerCase()),
  ).size;

  return (
    <main className="min-h-screen">
      <Navbar address={account} chainId={chainId} onConnect={openWallet} />
      <div className="mx-auto max-w-[1160px] px-3 pb-14 pt-7 sm:px-6 sm:pt-10 lg:px-8">
        <div className="mb-7 flex flex-wrap items-end justify-between gap-4">
          <div>
            <div className="mb-2 flex items-center gap-2 text-[10px] font-medium uppercase tracking-[0.15em] text-slate-600">
              <span className="h-px w-5 bg-cyan-300/70" />
              Ammora Protocol
            </div>
            <h1 className="text-[22px] font-semibold tracking-[-0.05em] text-slate-100 sm:text-[26px]">A quieter way to trade.</h1>
            <p className="mt-1.5 text-xs text-slate-500">Swap and provide liquidity on GIWA Sepolia.</p>
          </div>
          <div className="flex items-center gap-2 text-[10px] text-slate-600">
            <span className={`h-1.5 w-1.5 rounded-full ${["failed", "expired", "unavailable"].includes(attestation.status) ? "bg-red-400" : poolError ? "bg-amber-400" : poolLoading ? "animate-pulse bg-slate-500" : "bg-emerald-400"}`} />
            {attestation.status === "pending"
              ? "Verifying Ammora deployment"
              : ["failed", "expired", "unavailable"].includes(attestation.status)
                ? "Ammora writes disabled"
                : poolLoading
                  ? "Discovering pools"
                  : rpcDiscovery?.status === "unavailable"
                    ? "RPC discovery unavailable"
                    : rpcDiscovery?.status === "partial"
                      ? "RPC discovery partial"
                      : rpcDiscovery?.status === "available"
                        ? `${rpcDiscovery.verifiedCount} verified recent pools`
                        : `${activePoolCount} active pools`}
            {poolError && (
              <button
                onClick={() => setDiscoveryAttempt((attempt) => attempt + 1)}
                aria-label="Retry pool discovery"
                className="ml-1 rounded p-1 hover:bg-white/[0.06] hover:text-slate-300"
              >
                <RefreshCw size={12} />
              </button>
            )}
          </div>
        </div>

        <div className="grid items-start gap-4 min-[1025px]:grid-cols-[minmax(0,460px)_minmax(300px,460px)] min-[1025px]:justify-center min-[1025px]:gap-6">
          <div className="mx-auto w-full max-w-[460px]">
            <div className="mb-3 grid grid-cols-3 rounded-lg border border-white/[0.07] bg-[#0d1117] p-1" role="tablist" aria-label="NoriSwap modules">
              {tabs.map((tab) => (
                <button
                  key={tab.id}
                  role="tab"
                  aria-selected={module === tab.id}
                  onClick={() => setModule(tab.id)}
                  className={`min-h-[44px] rounded-md text-xs font-medium transition ${module === tab.id ? "bg-[#1a2029] text-slate-100" : "text-slate-500 hover:text-slate-300"}`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
            {module === "swap" ? (
              <SwapCard
                pools={[...pools, ...rpcPools]}
                selectedPoolAddress={selectedPoolAddress}
                onPoolSelect={setSelectedPoolAddress}
                onConnect={openWallet}
                onToast={notify}
              />
            ) : module === "liquidity" ? (
              <LiquidityCard pools={pools} almmPools={almmPools} rpcPools={rpcPools} onConnect={openWallet} onToast={notify} />
            ) : (
              <FaucetCard onConnect={openWallet} />
            )}
            {poolError && (
              <div role="status" className="mt-3 flex gap-2 rounded-lg border border-amber-400/10 bg-amber-300/[0.04] px-3 py-2.5 text-[11px] leading-5 text-amber-200/80">
                <AlertCircle size={14} className="mt-0.5 shrink-0" />
                <span className="flex-1">Pool discovery failed: {poolError}</span>
                <button
                  onClick={() => {
                    setDiscoveryAttempt((attempt) => attempt + 1);
                    setIndexerLoaded(false);
                    setIndexerAttempt((attempt) => attempt + 1);
                  }}
                  disabled={poolLoading}
                  className="shrink-0 rounded px-2 py-1 font-medium text-amber-100 hover:bg-amber-200/[0.08] disabled:opacity-40"
                >
                  Retry
                </button>
              </div>
            )}
          </div>

          <div className="mx-auto w-full max-w-[460px] space-y-4 min-[1025px]:mx-0">
            <PoolStats pool={selectedPool} />
            <div className="flex items-center justify-between px-1 text-[10px] text-slate-600">
              <span>NoriSwap · Powered by Ammora</span>
              <a href="https://ammora.org" target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 hover:text-slate-300">
                Ammora Protocol <ChevronRight size={11} />
              </a>
            </div>
          </div>
        </div>
      </div>

      <ConnectWalletModal
        isOpen={walletModalOpen}
        onClose={() => setWalletModalOpen(false)}
      />

      {toast && (
        <div
          role={toast.kind === "error" ? "alert" : "status"}
          className={`fixed bottom-5 right-5 z-50 flex max-w-[min(400px,calc(100vw-40px))] items-center gap-2 rounded-lg border px-3.5 py-3 text-xs ${toast.kind === "success" ? "border-emerald-400/20 bg-[#101a18]/95 text-emerald-100" : "border-rose-400/20 bg-[#1d1215]/95 text-rose-100"}`}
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
