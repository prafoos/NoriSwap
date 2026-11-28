"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDownUp,
  LoaderCircle,
  Settings2,
} from "lucide-react";
import {
  formatUnits,
  isAddress,
  parseUnits,
  type Address,
  type PublicClient,
} from "viem";
import { useAccount, usePublicClient, useWalletClient } from "wagmi";
import type {
  PreparedExactInputSwap,
} from "@ammora-protocol/sdk";
import {
  type AmmoraPoolOption,
  createGiwaSwapClient,
  poolModel,
  readTokenDecimals,
  shortAddress,
  tokenLabel,
  NATIVE_TOKEN_KEY,
  WRAPPED_NATIVE_ADDRESS,
  assertAmmoraWriteAllowed,
  assertAmmoraStaticTarget,
} from "@/lib/ammora";
import {
  GIWA_CHAIN_ID,
  GIWA_EXPLORER_URL,
  giwaSepolia,
} from "@/lib/chain";
import { publicClient as fallbackPublicClient } from "@/lib/web3";
import {
  erc20Abi,
  TAMM_ADDRESS,
  TOKEN_CONFIGS,
} from "@/lib/tokens";

const WRAPPED_NATIVE = WRAPPED_NATIVE_ADDRESS;
const WRAPPED_NATIVE_ABI = [
  {
    type: "function",
    name: "deposit",
    stateMutability: "payable",
    inputs: [],
    outputs: [],
  },
  {
    type: "function",
    name: "withdraw",
    stateMutability: "nonpayable",
    inputs: [{ name: "amount", type: "uint256" }],
    outputs: [],
  },
] as const;

type Props = {
  pools: AmmoraPoolOption[];
  selectedPoolAddress?: string;
  onPoolSelect: (poolAddress: string) => void;
  onConnect: () => void;
  onToast: (
    message: string,
    kind?: "success" | "error",
    link?: { href: string; label: string },
  ) => void;
};
type TokenChoice = { address: string; label: string };

function sameToken(first: string, second: string): boolean {
  return first === NATIVE_TOKEN_KEY || second === NATIVE_TOKEN_KEY
    ? first === second
    : first.toLowerCase() === second.toLowerCase();
}

function formatBalance(balance: bigint, decimals: number): string {
  const [whole, fraction = ""] = formatUnits(balance, decimals).split(".");
  const trimmedFraction = fraction.slice(0, 6).replace(/0+$/, "");
  return trimmedFraction ? `${whole}.${trimmedFraction}` : whole;
}

function parseSlippage(value: string): number | null {
  if (!/^\d{1,2}(?:\.\d{1,2})?$/.test(value)) return null;
  const [whole, fraction = ""] = value.split(".");
  const bps = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  return bps > 0 && bps <= 5_000 ? bps : null;
}

function TokenField({
  label,
  value,
  amount,
  onAmount,
  tokenValue,
  tokenChoices,
  onTokenChange,
  token,
  disabled,
  tokenDisabled,
  isNative,
}: {
  label: string;
  value: string;
  amount?: string;
  onAmount?: (value: string) => void;
  tokenValue: string;
  tokenChoices: TokenChoice[];
  onTokenChange?: (value: string) => void;
  token: string;
  disabled?: boolean;
  tokenDisabled?: boolean;
  isNative?: boolean;
}) {
  return (
    <div className="rounded-lg border border-white/[0.07] bg-[#0c1016] px-4 py-3.5 transition focus-within:border-white/[0.15]">
      <div className="mb-2 flex items-center justify-between text-[11px] text-slate-500">
        <span>{label}</span>
        <span className="mono">{value}</span>
      </div>
      <div className="flex items-center justify-between gap-3">
        {onAmount ? (
          <input
            aria-label={`${label} amount`}
            value={amount}
            onChange={(event) => onAmount(event.target.value)}
            placeholder="0.0"
            inputMode="decimal"
            autoComplete="off"
            disabled={disabled}
            className="mono min-w-0 flex-1 bg-transparent text-[26px] tracking-[-0.04em] text-slate-100 outline-none placeholder:text-slate-700 disabled:opacity-60"
          />
        ) : (
          <span className="mono min-w-0 flex-1 truncate text-[26px] tracking-[-0.04em] text-slate-100">
            {amount || "—"}
          </span>
        )}
        <div className="inline-flex shrink-0 items-center gap-2 rounded-md border border-white/[0.08] bg-white/[0.035] px-2.5 py-2">
          <span className={`h-2 w-2 rounded-full ${isNative ? "bg-cyan-300" : "bg-emerald-400"}`} />
          {onTokenChange ? (
            <select
              aria-label={`${label} token`}
              value={tokenValue}
              onChange={(event) => onTokenChange(event.target.value)}
              disabled={tokenDisabled ?? disabled}
              className="max-w-[150px] bg-transparent text-xs font-medium text-slate-200 outline-none"
            >
              {tokenChoices.map((choice) => (
                <option key={`${label}:${choice.address}`} value={choice.address} className="bg-[#11151c]">
                  {choice.label}
                </option>
              ))}
            </select>
          ) : (
            <span className="text-xs font-medium text-slate-200">{token}</span>
          )}
        </div>
      </div>
    </div>
  );
}

export function SwapCard({
  pools,
  selectedPoolAddress,
  onPoolSelect,
  onConnect,
  onToast,
}: Props) {
  const { address: account, chainId } = useAccount();
  const { data: walletClient } = useWalletClient({ chainId: GIWA_CHAIN_ID });
  const publicClient: PublicClient =
    usePublicClient({ chainId: GIWA_CHAIN_ID }) ?? fallbackPublicClient;
  const [inputToken, setInputToken] = useState<string>(NATIVE_TOKEN_KEY);
  const [outputToken, setOutputToken] = useState<string>(TAMM_ADDRESS);
  const [amount, setAmount] = useState("");
  const [slippage, setSlippage] = useState("0.5");
  const [customSlippage, setCustomSlippage] = useState(false);
  const [quote, setQuote] = useState<PreparedExactInputSwap["quote"] | null>(null);
  const [prepared, setPrepared] = useState<PreparedExactInputSwap | null>(null);
  const [wrapQuote, setWrapQuote] = useState("");
  const [inputDecimals, setInputDecimals] = useState(18);
  const [outputDecimals, setOutputDecimals] = useState(18);
  const [inputBalance, setInputBalance] = useState<bigint | null>(null);
  const [outputBalance, setOutputBalance] = useState<bigint | null>(null);
  const [balanceError, setBalanceError] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [quoting, setQuoting] = useState(false);
  const balanceGeneration = useRef(0);

  const usablePools = useMemo(
    () => Array.from(
      new Map(
        pools
          .filter((pool) => poolModel(pool) !== null)
          .map((pool) => [pool.poolAddress.toLowerCase(), pool]),
      ).values(),
    ),
    [pools],
  );

  const inputIsNative = inputToken === NATIVE_TOKEN_KEY;
  const outputIsNative = outputToken === NATIVE_TOKEN_KEY;
  const wrapping = inputIsNative && outputToken.toLowerCase() === WRAPPED_NATIVE.toLowerCase();
  const unwrapping = inputToken.toLowerCase() === WRAPPED_NATIVE.toLowerCase() && outputIsNative;
  const wrapPair = wrapping || unwrapping;
  const inputAddress = inputIsNative
    ? WRAPPED_NATIVE
    : isAddress(inputToken)
      ? inputToken
      : undefined;
  const outputAddress = outputIsNative
    ? WRAPPED_NATIVE
    : isAddress(outputToken)
      ? outputToken
      : undefined;
  const displayToken = useCallback((address: Address) => tokenLabel(address), []);
  const tokenChoices = useMemo(
    () => TOKEN_CONFIGS.map((token) => ({
      address: token.address,
      label: token.isNative ? "GIWA ETH · native" : token.symbol,
    })),
    [],
  );

  useEffect(() => {
    setOutputToken((current) => {
      if (
        current && !sameToken(current, inputToken) &&
        tokenChoices.some((choice) => choice.address.toLowerCase() === current.toLowerCase())
      ) {
        return current;
      }
      const preferred = [TAMM_ADDRESS, NATIVE_TOKEN_KEY];
      return preferred.find((address) =>
        !sameToken(address, inputToken) &&
        tokenChoices.some((choice) => choice.address.toLowerCase() === address.toLowerCase()),
      ) ?? tokenChoices.find((choice) => !sameToken(choice.address, inputToken))?.address ?? "";
    });
  }, [inputToken, tokenChoices]);

  const refreshBalances = useCallback(async () => {
    const requestId = ++balanceGeneration.current;
    if (!account || !inputAddress || !outputAddress) {
      setInputBalance(null);
      setOutputBalance(null);
      setBalanceError("");
      return;
    }
    setBalanceError("");
    try {
      const [nextInputBalance, nextOutputBalance, nextInputDecimals, nextOutputDecimals] =
        await Promise.all([
          inputIsNative
            ? publicClient.getBalance({ address: account })
            : publicClient.readContract({
                address: inputAddress,
                abi: erc20Abi,
                functionName: "balanceOf",
                args: [account],
              }),
          outputIsNative
            ? publicClient.getBalance({ address: account })
            : publicClient.readContract({
                address: outputAddress,
                abi: erc20Abi,
                functionName: "balanceOf",
                args: [account],
              }),
          inputIsNative ? Promise.resolve(18) : readTokenDecimals(inputAddress, publicClient),
          outputIsNative ? Promise.resolve(18) : readTokenDecimals(outputAddress, publicClient),
        ]);
      if (requestId !== balanceGeneration.current) return;
      setInputBalance(nextInputBalance);
      setOutputBalance(nextOutputBalance);
      setInputDecimals(nextInputDecimals);
      setOutputDecimals(nextOutputDecimals);
    } catch (caught) {
      if (requestId !== balanceGeneration.current) return;
      setInputBalance(null);
      setOutputBalance(null);
      setBalanceError(caught instanceof Error ? caught.message : "Balance reads failed.");
    }
  }, [account, inputAddress, inputIsNative, outputAddress, outputIsNative, publicClient]);

  useEffect(() => {
    void refreshBalances();
  }, [refreshBalances]);

  const matchingPools = inputAddress && outputAddress
    ? usablePools.filter((pool) => (
        (pool.baseToken.toLowerCase() === inputAddress.toLowerCase() &&
          pool.quoteToken.toLowerCase() === outputAddress.toLowerCase()) ||
        (pool.baseToken.toLowerCase() === outputAddress.toLowerCase() &&
          pool.quoteToken.toLowerCase() === inputAddress.toLowerCase())
      ))
    : [];
  const selectedPool =
    matchingPools.find((pool) => pool.poolAddress === selectedPoolAddress) ??
    matchingPools[0];
  const model = selectedPool ? poolModel(selectedPool) : null;
  const expectedReceived = quote
    ? formatUnits(quote.expectedAmountOut, outputDecimals)
    : wrapQuote;

  useEffect(() => {
    const controller = new AbortController();
    setQuote(null);
    setPrepared(null);
    setWrapQuote("");
    setError("");
    if (
      !inputAddress ||
      !outputAddress ||
      (!wrapPair && (
        inputAddress.toLowerCase() === outputAddress.toLowerCase() ||
        !selectedPool ||
        !model
      )) ||
      !account ||
      !amount.trim()
    ) {
      setQuoting(false);
      return;
    }
    const timer = window.setTimeout(async () => {
      setQuoting(true);
      try {
        if (wrapPair) {
          const amountIn = parseUnits(amount, 18);
          if (amountIn <= 0n) throw new Error("Enter an amount greater than zero.");
          const balance = inputIsNative
            ? await publicClient.getBalance({ address: account })
            : await publicClient.readContract({
                address: WRAPPED_NATIVE,
                abi: erc20Abi,
                functionName: "balanceOf",
                args: [account],
              });
          if (controller.signal.aborted) return;
          setInputDecimals(18);
          setOutputDecimals(18);
          setInputBalance(balance);
          if (amountIn > balance) throw new Error("Insufficient token balance for this amount.");
          if (inputIsNative && amountIn >= balance) {
            throw new Error("Leave ETH in your wallet to pay GIWA Sepolia network fees.");
          }
          if (!inputIsNative && (await publicClient.getBalance({ address: account })) === 0n) {
            throw new Error("Your wallet needs GIWA ETH to pay network fees.");
          }
          if (controller.signal.aborted) return;
          setWrapQuote(formatUnits(amountIn, 18));
          return;
        }
        const [inDecimals, outDecimals] = await Promise.all([
          inputIsNative ? Promise.resolve(18) : readTokenDecimals(inputAddress, publicClient),
          outputIsNative ? Promise.resolve(18) : readTokenDecimals(outputAddress, publicClient),
        ]);
        if (controller.signal.aborted) return;
        const amountIn = parseUnits(amount, inDecimals);
        if (amountIn <= 0n) throw new Error("Enter an amount greater than zero.");
        const balance = inputIsNative
          ? await publicClient.getBalance({ address: account })
          : await publicClient.readContract({
              address: inputAddress,
              abi: erc20Abi,
              functionName: "balanceOf",
              args: [account],
            });
        if (controller.signal.aborted) return;
        setInputDecimals(inDecimals);
        setOutputDecimals(outDecimals);
        setInputBalance(balance);
        if (amountIn > balance) throw new Error("Insufficient token balance for this amount.");
        if (inputIsNative && amountIn >= balance) {
          throw new Error("Leave ETH in your wallet to pay GIWA Sepolia network fees.");
        }
        if (!inputIsNative && (await publicClient.getBalance({ address: account })) === 0n) {
          throw new Error("Your wallet needs GIWA ETH to pay network fees.");
        }
        if (controller.signal.aborted) return;
        const bps = parseSlippage(slippage);
        if (bps === null) throw new Error("Slippage must be between 0.01% and 50%.");
        if (!model) throw new Error("No compatible swap route is available for this pair.");
        const client = await createGiwaSwapClient(publicClient);
        if (controller.signal.aborted) return;
        const nextPrepared = await client.prepareExactIn({
          model,
          pool: selectedPool.poolAddress,
          tokenIn: inputIsNative ? WRAPPED_NATIVE : inputAddress,
          inputAsset: inputIsNative && model !== "almm" ? "native" : "erc20",
          outputAsset: outputIsNative && model !== "almm" ? "native" : "erc20",
          amountIn,
          payer: account,
          recipient: account,
          slippageBps: bps,
        });
        if (controller.signal.aborted) return;
        setPrepared(nextPrepared);
        setQuote(nextPrepared.quote);
      } catch (caught) {
        if (!controller.signal.aborted) {
          setPrepared(null);
          setQuote(null);
          setError(caught instanceof Error ? caught.message : "Unable to get a quote.");
        }
      } finally {
        if (!controller.signal.aborted) setQuoting(false);
      }
    }, 400);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [account, amount, inputAddress, inputIsNative, model, outputAddress, outputIsNative, publicClient, selectedPool, slippage, wrapPair]);

  useEffect(() => {
    if (selectedPool && selectedPoolAddress !== selectedPool.poolAddress) {
      onPoolSelect(selectedPool.poolAddress);
    }
  }, [onPoolSelect, selectedPool, selectedPoolAddress]);

  async function executeSwap() {
    if (chainId !== 91_342) {
      onConnect();
      return;
    }
    if (!account || !walletClient) {
      if (!account) onConnect();
      return;
    }
    setBusy(true);
    setError("");
    try {
      if (wrapPair) {
        const amountIn = parseUnits(amount, 18);
        const hash = wrapping
          ? await walletClient.writeContract({
              account,
              chain: giwaSepolia,
              address: WRAPPED_NATIVE,
              abi: WRAPPED_NATIVE_ABI,
              functionName: "deposit",
              value: amountIn,
            })
          : await walletClient.writeContract({
              account,
              chain: giwaSepolia,
              address: WRAPPED_NATIVE,
              abi: WRAPPED_NATIVE_ABI,
              functionName: "withdraw",
              args: [amountIn],
            });
        const receipt = await publicClient.waitForTransactionReceipt({ hash });
        if (receipt.status !== "success") throw new Error("The wrap transaction did not succeed.");
        setAmount("");
        setWrapQuote("");
        await refreshBalances();
        onToast(wrapping ? "GIWA ETH wrapped as WETH." : "WETH unwrapped as GIWA ETH.", "success", {
          href: `${GIWA_EXPLORER_URL}/tx/${hash}`,
          label: "View transaction",
        });
        return;
      }
      await assertAmmoraWriteAllowed();
      if (!prepared || !quote) return;
      assertAmmoraStaticTarget(
        prepared.transaction.to,
        "transaction target",
        selectedPoolAddress && isAddress(selectedPoolAddress) ? [selectedPoolAddress] : [],
      );
      for (const requirement of prepared.approvalRequirements) {
        assertAmmoraStaticTarget(requirement.spender, "approval spender");
      }
      if (inputIsNative && model === "almm") {
        const wrapHash = await walletClient.writeContract({
          account,
          chain: giwaSepolia,
          address: WRAPPED_NATIVE,
          abi: WRAPPED_NATIVE_ABI,
          functionName: "deposit",
          value: parseUnits(amount, 18),
        });
        const wrapReceipt = await publicClient.waitForTransactionReceipt({ hash: wrapHash });
        if (wrapReceipt.status !== "success") {
          throw new Error("Wrapping GIWA ETH before the ALMM swap failed.");
        }
      }
      const result = await prepared.execute(walletClient, {
        sendApprovals: true,
        exactApproval: true,
        simulate: true,
      });
      if (result.receipt.status !== "success") {
        throw new Error("The swap transaction did not succeed.");
      }
      let successHash = result.hash;
      if (outputIsNative && model === "almm") {
        if (result.amountReceived === null) {
          throw new Error("The swap succeeded, but its WETH output could not be verified for unwrapping.");
        }
        successHash = await walletClient.writeContract({
          account,
          chain: giwaSepolia,
          address: WRAPPED_NATIVE,
          abi: WRAPPED_NATIVE_ABI,
          functionName: "withdraw",
          args: [result.amountReceived],
        });
        const unwrapReceipt = await publicClient.waitForTransactionReceipt({ hash: successHash });
        if (unwrapReceipt.status !== "success") {
          throw new Error("The swap succeeded, but unwrapping WETH to GIWA ETH failed.");
        }
      }
      setAmount("");
      setQuote(null);
      setPrepared(null);
      setWrapQuote("");
      await refreshBalances();
      onToast("Swap confirmed.", "success", {
        href: `${GIWA_EXPLORER_URL}/tx/${successHash}`,
        label: "View transaction",
      });
    } catch (caught) {
      const code = (caught as { code?: number }).code;
      const message =
        code === 4001 || code === 49
          ? "Transaction was rejected in your wallet."
          : caught instanceof Error
            ? caught.message
            : "Swap failed. No transaction was confirmed.";
      setError(message);
      onToast(message, "error");
    } finally {
      setBusy(false);
    }
  }

  const validAmount = (() => {
    if (!amount.trim()) return false;
    try {
      return parseUnits(amount, inputDecimals) > 0n;
    } catch {
      return false;
    }
  })();
  const canSwap = Boolean(
    account &&
    chainId === 91_342 &&
    inputAddress &&
    outputAddress &&
    (wrapPair || (selectedPool && prepared && quote)) &&
    (!wrapPair || wrapQuote) &&
    validAmount &&
    !busy &&
    !quoting,
  );

  return (
    <section className="surface rounded-xl p-4 sm:p-5" aria-label="Swap">
      <div className="mb-4 flex items-center justify-between">
        <div>
          <h1 className="text-[15px] font-semibold tracking-[-0.025em]">Swap</h1>
          <p className="mt-1 text-[11px] text-slate-500">Trade through verified Ammora pools</p>
        </div>
        <button
          onClick={() => setCustomSlippage((current) => !current)}
          className="inline-flex h-8 items-center gap-1.5 rounded-md px-2 text-xs text-slate-400 transition hover:bg-white/[0.05] hover:text-slate-200"
          aria-label="Slippage settings"
        >
          <Settings2 size={14} />
          {slippage}%
        </button>
      </div>

      {matchingPools.length > 1 && (
        <label className="mb-3 block">
          <span className="sr-only">Select pool</span>
          <select
            value={selectedPool?.poolAddress ?? ""}
            onChange={(event) => onPoolSelect(event.target.value)}
            className="h-8 w-full rounded-md border border-white/[0.07] bg-[#0c1016] px-2 text-[11px] text-slate-400 outline-none"
          >
            {matchingPools.map((pool) => (
              <option key={pool.poolAddress} value={pool.poolAddress}>
                {shortAddress(pool.baseToken)} / {shortAddress(pool.quoteToken)} · {pool.poolType}
              </option>
            ))}
          </select>
        </label>
      )}

      {customSlippage && (
        <div className="mb-3 flex items-center gap-2 rounded-md border border-white/[0.07] bg-[#0c1016] p-2.5">
          <span className="text-[11px] text-slate-500">Slippage tolerance</span>
          {["0.1", "0.5", "1.0"].map((item) => (
            <button
              key={item}
              onClick={() => setSlippage(item)}
              className={`rounded px-2 py-1 text-[11px] ${slippage === item ? "bg-cyan-300/10 text-cyan-200" : "text-slate-400 hover:bg-white/5"}`}
            >
              {item}%
            </button>
          ))}
          <input
            aria-label="Custom slippage percentage"
            value={["0.1", "0.5", "1.0"].includes(slippage) ? "" : slippage}
            onChange={(event) => setSlippage(event.target.value)}
            placeholder="Custom"
            inputMode="decimal"
            className="mono w-16 rounded border border-white/[0.08] bg-transparent px-2 py-1 text-[11px] outline-none"
          />
        </div>
      )}

      <TokenField
        label="You pay"
        isNative={inputIsNative}
        tokenValue={inputToken}
        tokenChoices={tokenChoices}
        onTokenChange={(value) => {
          setInputToken(value);
          setOutputToken((current) =>
            sameToken(value, current)
              ? [TAMM_ADDRESS, NATIVE_TOKEN_KEY].find((candidate) =>
                  !sameToken(candidate, value) &&
                  tokenChoices.some((choice) => choice.address.toLowerCase() === candidate.toLowerCase()),
                ) ?? tokenChoices.find((choice) => !sameToken(choice.address, value))?.address ?? ""
              : current,
          );
        }}
        token={inputAddress ? displayToken(inputAddress) : "tAMM"}
        value={
          inputBalance === null
            ? account ? balanceError ? "Balance unavailable" : "Balance —" : "Connect wallet"
            : `Bal. ${formatBalance(inputBalance, inputDecimals)}`
        }
        amount={amount}
        onAmount={setAmount}
        disabled={busy}
      />
      <div className="relative z-10 -my-2 flex justify-center">
        <button
          onClick={() => {
            setInputToken(outputToken);
            setOutputToken(inputToken);
          }}
          disabled={!outputToken || busy}
          aria-label="Reverse token pair"
          className="grid h-8 w-8 place-items-center rounded-lg border border-white/[0.09] bg-[#11151c] text-slate-400 transition hover:border-cyan-300/30 hover:text-cyan-200 disabled:opacity-50"
        >
          <ArrowDownUp size={14} />
        </button>
      </div>
      <TokenField
        label="You receive"
        isNative={outputIsNative}
        tokenValue={outputToken}
        tokenChoices={tokenChoices.filter((choice) => !sameToken(choice.address, inputToken))}
        onTokenChange={setOutputToken}
        token={outputAddress ? displayToken(outputAddress) : "tAMM"}
        value={
          outputBalance === null
            ? account ? balanceError ? "Balance unavailable" : "Balance —" : "Connect wallet"
            : `Bal. ${formatBalance(outputBalance, outputDecimals)}`
        }
        amount={quoting ? "…" : expectedReceived}
        disabled
        tokenDisabled={busy}
      />

      {error && <p role="status" className="mt-3 text-xs leading-5 text-rose-300">{error}</p>}
      {!wrapPair && inputAddress && outputAddress && inputAddress.toLowerCase() === outputAddress.toLowerCase() && (
        <p className="mt-3 text-xs text-amber-300">Choose two different tokens.</p>
      )}
      {!wrapPair && inputAddress && outputAddress && inputAddress.toLowerCase() !== outputAddress.toLowerCase() && !selectedPool && (
        <p className="mt-3 text-xs text-slate-500">
          No verified pool route is available for this pair yet.
        </p>
      )}

      <div className="mt-4">
        {!account ? (
          <button onClick={onConnect} className="primary-button">Connect wallet to swap</button>
        ) : chainId !== 91_342 ? (
          <button onClick={onConnect} disabled={connectingOrBusy(busy, quoting)} className="primary-button">Switch to GIWA Sepolia</button>
        ) : (
          <button onClick={executeSwap} disabled={!canSwap} className="primary-button">
            {busy ? <><LoaderCircle size={15} className="animate-spin" /> Confirm in wallet</> : quoting ? "Getting quote…" : wrapping ? "Wrap ETH" : unwrapping ? "Unwrap WETH" : "Swap"}
          </button>
        )}
      </div>
      <p className="mt-3 text-center text-[10px] leading-4 text-slate-600">
        Quotes are verified on-chain. Approvals and execution are handled by the Ammora SDK.
      </p>
    </section>
  );
}

function connectingOrBusy(busy: boolean, quoting: boolean) {
  return busy || quoting;
}
