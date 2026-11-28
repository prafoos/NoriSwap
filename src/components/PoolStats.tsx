"use client";

import { useEffect, useRef, useState } from "react";
import { Activity, ExternalLink, Layers3, RefreshCw } from "lucide-react";
import {
  type AmmoraAmmPoolMetrics,
  type AmmoraIndexedRecord,
} from "@ammora-protocol/sdk";
import { formatUnits, type Address } from "viem";
import { GIWA_EXPLORER_URL } from "@/lib/chain";
import { fetchAmmoraData, shortAddress, tokenLabel } from "@/lib/ammora";

function transactionHash(record: AmmoraIndexedRecord): string | null {
  for (const key of ["transactionHash", "txHash", "hash"]) {
    const value = record[key];
    if (typeof value === "string" && /^0x[0-9a-fA-F]{64}$/.test(value)) return value;
  }
  return null;
}

function txKind(record: AmmoraIndexedRecord): string {
  const value = record.type ?? record.eventType ?? record.action;
  return typeof value === "string" ? value.replaceAll("_", " ") : "Pool activity";
}

function formatReserve(value: string | null, decimals: number | null): string {
  if (value === null || decimals === null || !/^\d+$/.test(value)) return "Unavailable";
  return formatUnits(BigInt(value), decimals);
}

export function PoolStats({ pool }: { pool?: AmmoraAmmPoolMetrics }) {
  const activityController = useRef<AbortController | null>(null);
  const activityTimeout = useRef<number | undefined>(undefined);
  const [activity, setActivity] = useState<AmmoraIndexedRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [hasRequested, setHasRequested] = useState(false);

  useEffect(() => {
    activityController.current?.abort();
    setActivity([]);
    setError("");
    setHasRequested(false);
    setLoading(false);
    return () => {
      activityController.current?.abort();
      if (activityTimeout.current !== undefined) {
        window.clearTimeout(activityTimeout.current);
        activityTimeout.current = undefined;
      }
    };
  }, [pool?.poolAddress]);

  async function loadActivity() {
    if (!pool) return;
    activityController.current?.abort();
    if (activityTimeout.current !== undefined) {
      window.clearTimeout(activityTimeout.current);
    }
    const controller = new AbortController();
    activityController.current = controller;
    setLoading(true);
    setHasRequested(true);
    setError("");
    activityTimeout.current = window.setTimeout(() => {
      if (!controller.signal.aborted) {
        setError("Pool activity request timed out.");
        setLoading(false);
        controller.abort();
      }
    }, 45_000);
    void fetchAmmoraData({
      pool: pool.poolAddress as Address,
      scope: "activity",
      signal: controller.signal,
    }).then((result) => {
      if (controller.signal.aborted) return;
      setActivity(result.activity.slice(0, 5));
      if (result.availability === "stale") {
        setError("Stale cached activity: the Ammora indexer is temporarily unavailable.");
      } else if (result.availability === "unavailable") {
        setError("Pool activity is temporarily unavailable.");
      } else if (result.availability === "partial") {
        setError("Partial pool activity data is available.");
      } else {
        setError(result.errors.activity ?? "");
      }
    }).catch((caught: unknown) => {
      if (!controller.signal.aborted) {
        setError(caught instanceof Error ? caught.message : "Activity is temporarily unavailable.");
      }
    }).finally(() => {
        if (activityTimeout.current !== undefined) {
          window.clearTimeout(activityTimeout.current);
          activityTimeout.current = undefined;
        }
      if (!controller.signal.aborted) setLoading(false);
    });
  }

  return (
    <section className="surface rounded-xl p-4 sm:p-5">
      <div className="mb-4 flex items-center justify-between">
        <div>
          <h2 className="text-[13px] font-semibold tracking-[-0.02em]">Pool activity</h2>
          <p className="mt-1 text-[10px] text-slate-600">Live indexer data · GIWA Sepolia</p>
        </div>
        {pool ? (
          <button
            type="button"
            onClick={() => void loadActivity()}
            disabled={loading}
            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-md px-2 text-[10px] text-slate-400 hover:bg-white/[0.04] hover:text-slate-200 disabled:opacity-50"
          >
            {loading ? <RefreshCw size={12} className="animate-spin" /> : <Activity size={13} />}
            {loading ? "Loading" : hasRequested ? "Refresh" : "Load activity"}
          </button>
        ) : (
          <Activity size={15} className="text-slate-600" />
        )}
      </div>

      {pool ? (
        <>
          <div className="mb-4 rounded-lg border border-white/[0.06] bg-[#0c1016] p-3">
            <div className="mb-2 flex items-center gap-2 text-[11px] text-slate-400">
              <Layers3 size={13} className="text-cyan-300" />
              <span>Selected pool</span>
            </div>
            <a
              href={`${GIWA_EXPLORER_URL}/address/${pool.poolAddress}`}
              target="_blank"
              rel="noopener noreferrer"
              className="mono text-[11px] text-slate-300 hover:text-cyan-200"
            >
              {shortAddress(pool.poolAddress)} <ExternalLink size={10} className="inline" />
            </a>
            <div className="mt-3 grid grid-cols-2 gap-3 border-t border-white/[0.06] pt-3">
              <div>
                <p className="text-[10px] text-slate-600">Pool status</p>
                <p className="mt-1 text-[11px] text-emerald-300">{pool.poolStatus}</p>
              </div>
              <div>
                <p className="text-[10px] text-slate-600">Indexed TVL</p>
                <p className="mono mt-1 text-[11px] text-slate-300">
                  {pool.tvl.usdValueE8
                    ? `$${formatUnits(BigInt(pool.tvl.usdValueE8), 8)}`
                    : "Unavailable"}
                </p>
              </div>
              <div>
                <p className="text-[10px] text-slate-600">Pool type</p>
                <p className="mt-1 text-[11px] text-slate-300">{pool.poolType}</p>
              </div>
              <div>
                <p className="text-[10px] text-slate-600">Swaps indexed</p>
                <p className="mono mt-1 text-[11px] text-slate-300">{pool.cumulative.swapCount}</p>
              </div>
            </div>
            <div className="mt-3 border-t border-white/[0.06] pt-3">
              <p className="mb-2 text-[10px] text-slate-600">Pool reserves</p>
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-3 text-[10px]">
                  <span className="truncate text-slate-500">{tokenLabel(pool.baseToken)}</span>
                  <span className="mono text-slate-300">
                    {formatReserve(pool.tvl.reserveBase, pool.price.baseTokenUsd.tokenDecimals)}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-3 text-[10px]">
                  <span className="truncate text-slate-500">{tokenLabel(pool.quoteToken)}</span>
                  <span className="mono text-slate-300">
                    {formatReserve(pool.tvl.reserveQuote, pool.price.quoteTokenUsd.tokenDecimals)}
                  </span>
                </div>
              </div>
            </div>
          </div>

          <div className="mb-2 flex items-center justify-between">
            <span className="text-[10px] font-medium uppercase tracking-[0.12em] text-slate-600">Recent transactions</span>
            {loading && <RefreshCw size={12} className="animate-spin text-slate-600" />}
          </div>
          {loading && !activity.length ? (
            <div className="space-y-2" aria-label="Loading pool transactions">
              {[0, 1, 2].map((item) => <div key={item} className="skeleton h-9 rounded-md" />)}
            </div>
          ) : activity.length ? (
            <div className="divide-y divide-white/[0.05]">
              {activity.map((record) => {
                const hash = transactionHash(record);
                return (
                  <div key={record.id} className="flex items-center justify-between gap-2 py-2.5">
                    <span className="truncate text-[10px] capitalize text-slate-400">{txKind(record)}</span>
                    {hash ? (
                      <a href={`${GIWA_EXPLORER_URL}/tx/${hash}`} target="_blank" rel="noopener noreferrer" className="mono inline-flex shrink-0 items-center gap-1 text-[10px] text-slate-500 hover:text-cyan-200">
                        {shortAddress(hash)} <ExternalLink size={10} />
                      </a>
                    ) : <span className="text-[10px] text-slate-700">Hash unavailable</span>}
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="py-2 text-[11px] text-slate-600">
              {error || (hasRequested
                ? "No indexed swaps for this pool yet."
                : "Load recent transactions when you want indexer data.")}
            </p>
          )}
        </>
      ) : (
        <div className="rounded-lg border border-dashed border-white/[0.07] px-4 py-8 text-center text-[11px] text-slate-600">
          Pool statistics appear after pool data is loaded from the Liquidity tab.
        </div>
      )}
    </section>
  );
}
