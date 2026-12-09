"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowDownUp,
  ArrowLeftRight,
  LoaderCircle,
  Settings2,
  X,
} from "lucide-react";
import {
  erc20Abi as standardTokenAbi,
  parseEventLogs,
  formatUnits,
  isAddress,
  numberToHex,
  parseUnits,
  encodeFunctionData,
  BaseError,
  UserRejectedRequestError,
  type Address,
  type TransactionReceipt,
  type PublicClient,
} from "viem";
import { useAccount, usePublicClient, useWalletClient } from "wagmi";
import { ammoraV3NativeRouterAbi } from "@ammora-protocol/sdk";
import {
  type AmmoraPoolOption,
  poolModel,
  shortAddress,
  tokenLabel,
  NATIVE_TOKEN_KEY,
  WRAPPED_NATIVE_ADDRESS,
} from "@/lib/ammora";
import {
  GIWA_CHAIN_ID,
  GIWA_EXPLORER_URL,
} from "@/lib/chain";
import { publicClient as fallbackPublicClient } from "@/lib/web3";
import { buildWethConversion, simulateWethConversion, verifyGiwaWeth } from "@/lib/giwaWeth";
import { assertConfirmedTransaction, ConfirmedTransactionMismatch, type ReviewedTransaction } from "@/lib/transactionIntegrity";
import { getSwapBalance, getSwapReceiptBlock, swapBalanceOptions, swapReceiptBlockOptions, synchronizeSwapBalances } from "@/lib/swapBalances";
import {
  erc20Abi,
  TAMM_ADDRESS,
  TOKEN_CONFIGS,
} from "@/lib/tokens";
import { hasPositiveSwapAmount, shortcutAmount, swapQuoteAction, validDecimalInput } from "./swapQuoteState";
import {
  swapDirection,
  verifyTammDirectMarket,
  verifyTammNativeMarket,
  prepareNativeBuy,
  prepareTammDirectSwap,
  readTammSwapAllowance,
  waitForSwapReceipt,
  type TrackedSwapHash,
  type TammExecutionPlan,
  quoteNativeTamm,
  TAMM_NATIVE_POOL,
  TAMM_NATIVE_HELPER,
  tammExecutionPlan,
  tammPoolAbi,
  type NativeTammQuote,
} from "@/lib/ammoraNativeSwap";

const WRAPPED_NATIVE = WRAPPED_NATIVE_ADDRESS;
const RESERVE_LIFETIME = 30_000;
const GAS_BUFFER = 2n;
const QUOTE_CACHE = { staleTime: 12_000, gcTime: 30_000, retry: false } as const;
const WRAPPED_NATIVE_ABI = [
  {
    type: "function",
    name: "withdraw",
    stateMutability: "nonpayable",
    inputs: [{ name: "amount", type: "uint256" }],
    outputs: [],
  },
] as const;
const ERC20_APPROVAL_ABI = [
  {
    type: "function",
    name: "approve",
    stateMutability: "nonpayable",
    inputs: [
      { name: "spender", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [{ name: "success", type: "bool" }],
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

async function nativeFeePrice(client: PublicClient) {
  const fees = await client.estimateFeesPerGas().catch(() => null);
  const price = fees?.maxFeePerGas ?? fees?.gasPrice ?? await client.getGasPrice();
  if (price <= 0n) throw new Error("Network fees unavailable.");
  return price;
}

type NativeValidation = {
  gas: bigint;
  buy?: Awaited<ReturnType<typeof prepareNativeBuy>>;
};

type SwapReview = Readonly<{
  generation: number;
  account: Address;
  client: PublicClient;
  plan: TammExecutionPlan;
  amount: bigint;
  pay: string;
  receive: string;
  quote: NativeTammQuote | null;
  slippage: string;
  bps: number | null;
  validation: NativeValidation | null;
  reserveExpiresAt: number;
  afterPool?: boolean;
}>;

type SwapPhase = "Approving..." | "Waiting for approval..." | "Preparing swap..." |
  "Confirm swap in wallet" | "Swapping..." | "Confirming swap...";
type PendingSwapWrite = TrackedSwapHash & { kind: "approval" | "swap"; transaction: ReviewedTransaction };
type SwapWorkflow = {
  review: SwapReview;
  pending?: PendingSwapWrite;
  approvalBlock?: bigint;
  requesting?: boolean;
  uncertain?: boolean;
  poolSettledWithoutOutput?: boolean;
};

class SwapReviewChanged extends Error {}
class SwapTransactionCancelled extends Error {}
class WethConversionFundsError extends Error {}

function isWethGasError(error: unknown) {
  if (!(error instanceof BaseError)) return false;
  const cause = error.walk(candidate => candidate instanceof Error && /^InsufficientFunds/.test(candidate.name));
  return /^InsufficientFunds/.test(cause?.name ?? "");
}

function swapWalletRequestRejected(error: unknown) {
  return error instanceof BaseError
    ? error.walk(cause => cause instanceof UserRejectedRequestError) instanceof UserRejectedRequestError
    : (error as { code?: number } | null)?.code === 4001;
}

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
  shortcuts,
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
  shortcuts?: React.ReactNode;
}) {
  return (
    <div className="token-field rounded-lg border border-white/[0.07] bg-[#0c1016] px-4 py-3.5 transition focus-within:border-white/[0.15]">
      <div className="mb-2 flex items-center justify-between text-[11px] text-slate-500">
        <span>{label}</span>
        <span className="mono flex items-center gap-2">{value}{shortcuts}</span>
      </div>
      <div className="token-field-row flex items-center justify-between gap-3">
        {onAmount ? (
          <input
            aria-label={`${label} amount`}
            type="text"
            value={amount}
            onChange={(event) => onAmount(event.target.value)}
            placeholder="0.0"
            inputMode="decimal"
            autoComplete="off"
            disabled={disabled}
            className="module-amount min-w-0 flex-1 bg-transparent outline-none placeholder:text-slate-700 disabled:opacity-60"
          />
        ) : (
          <span className="module-amount min-w-0 flex-1 truncate">
            {amount || "—"}
          </span>
        )}
        <div className="inline-flex shrink-0 items-center gap-2 rounded-md border border-white/[0.08] bg-white/[0.035] px-2.5 py-2">
          <span aria-hidden="true" className="token-medallion">{isNative || tokenValue.toLowerCase() === WRAPPED_NATIVE.toLowerCase() ? "♦" : "T"}</span>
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
  const [nativeTammQuote, setNativeTammQuote] = useState<NativeTammQuote | null>(null);
  const [wrapQuote, setWrapQuote] = useState("");
  const [quoteFailed, setQuoteFailed] = useState(false);
  const [quoteAttempt, setQuoteAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [quoting, setQuoting] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const reviewDialogRef = useRef<HTMLDialogElement>(null);
  const submissionInProgress = useRef(false);
  const workflow = useRef<SwapWorkflow | null>(null);
  const [review, setReview] = useState<SwapReview | null>(null);
  const [needsReview, setNeedsReview] = useState(false);
  const intentGeneration = useRef(0);
  const [shortcut, setShortcut] = useState<{ context: string; half: boolean; amount: string; corrections: number } | null>(null);
  const precision = TOKEN_CONFIGS.find(token => sameToken(token.address, inputToken))?.decimals ?? 18;
  useEffect(() => {
    setAmount(previous => validDecimalInput(previous, precision) ? previous : "");
  }, [precision]);
  const [phase, setPhase] = useState<SwapPhase>("Preparing swap...");
  const [gasError, setGasError] = useState(false);

  useEffect(() => {
    const dialog = reviewDialogRef.current;
    if (!dialog) return;
    if (reviewOpen && !dialog.open) dialog.showModal();
    else if (!reviewOpen && dialog.open) dialog.close();
  }, [reviewOpen]);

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
  const direction = swapDirection(inputToken, outputToken);
  const executionPlan = tammExecutionPlan(inputToken, outputToken);
  const wrapping = direction === "ETH/WETH";
  const unwrapping = direction === "WETH/ETH";
  const nativePair = direction === "ETH/tAMM" || direction === "tAMM/ETH";
  const wethPair = direction === "WETH/tAMM" || direction === "tAMM/WETH";
  const wrapPair = wrapping || unwrapping;
  const reviewedSlippage = wrapPair ? null : slippage;
  useLayoutEffect(() => { intentGeneration.current++; }, [account, chainId, inputToken, outputToken, amount, reviewedSlippage, publicClient]);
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

  const queryClient = useQueryClient();
  const { data: receiptBlock = 0n } = useQuery(swapReceiptBlockOptions(account, chainId));
  const eth = useQuery(swapBalanceOptions(queryClient, publicClient, account, chainId, NATIVE_TOKEN_KEY));
  const weth = useQuery(swapBalanceOptions(queryClient, publicClient, account, chainId, WRAPPED_NATIVE));
  const tamm = useQuery(swapBalanceOptions(queryClient, publicClient, account, chainId, TAMM_ADDRESS));
  const inputFunds = inputIsNative ? eth : sameToken(inputToken, WRAPPED_NATIVE) ? weth : tamm;
  const outputFunds = outputIsNative ? eth : sameToken(outputToken, WRAPPED_NATIVE) ? weth : tamm;
  const inputBalance = inputFunds.data?.amount ?? null;
  const outputBalance = outputFunds.data?.amount ?? null;
  const ethBalance = eth.data?.amount;
  const inputFresh = (inputFunds.data?.blockNumber ?? 0n) >= receiptBlock;
  const gasBalanceFresh = (eth.data?.blockNumber ?? 0n) >= receiptBlock;
  const inputDecimals = precision;
  const outputDecimals = TOKEN_CONFIGS.find(token => sameToken(token.address, outputToken))?.decimals ?? 18;
  const bps = reviewedSlippage === null ? null : parseSlippage(reviewedSlippage);
  const shortcutContext = [publicClient.uid, account, chainId, direction, bps].join(":");
  const reserveQuery = useQuery({
    queryKey: ["swap-reserve", shortcutContext, inputBalance?.toString()],
    enabled: Boolean(account && chainId === GIWA_CHAIN_ID && inputIsNative && inputFresh && (wrapping || (nativePair && bps !== null)) && inputBalance !== null && inputBalance >= 2n),
    staleTime: RESERVE_LIFETIME,
    gcTime: RESERVE_LIFETIME,
    refetchOnWindowFocus: query => !query.state.data || Date.now() >= query.state.data.expiresAt ? "always" : false,
    queryFn: async () => {
      const sample = inputBalance! / 2n;
      const [fees, gas] = await Promise.all([
        nativeFeePrice(publicClient).then(price => ({ price, expiresAt: Date.now() + RESERVE_LIFETIME })),
        wrapping
          ? simulateWethConversion(publicClient, account!, buildWethConversion("wrap", sample))
          : quoteNativeTamm(publicClient, "buy", sample, bps!).then(async sampleQuote =>
              (await prepareNativeBuy(publicClient, account!, sample, sampleQuote)).gas),
      ]);
      if (gas <= 0n || Date.now() >= fees.expiresAt) throw new Error("Network fees unavailable.");
      return { ...fees, gas };
    },
  });
  const { dataUpdatedAt: reserveUpdatedAt, isFetching: preparingReserve, refetch: refreshReserve } = reserveQuery;
  const reserveExpiresAt = reserveQuery.data?.expiresAt ?? 0;
  useEffect(() => {
    if (!inputIsNative || !inputFresh || !reserveExpiresAt) return;
    const timer = window.setTimeout(() => {
      if (!document.hidden) void refreshReserve({ cancelRefetch: false });
    }, Math.max(0, reserveExpiresAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [inputIsNative, inputFresh, refreshReserve, reserveExpiresAt]);

  const [observedGas, setObservedGas] = useState<{ context: string; gas: bigint; expiresAt: number } | null>(null);
  const reserve = Date.now() < reserveExpiresAt
    ? reserveQuery.data
    : null;
  const reservePrice = reserve?.price;
  const reserveGas = reserve && observedGas?.context === shortcutContext &&
    Date.now() < observedGas.expiresAt && observedGas.gas > reserve.gas
    ? observedGas.gas
    : reserve?.gas;
  const spendable = inputFresh && inputBalance !== null && (!inputIsNative || (reserve && reserveGas !== undefined))
    ? shortcutAmount(inputBalance, reserve && reserveGas !== undefined ? reserveGas * reserve.price * GAS_BUFFER : 0n, false)
    : 0n;

  const matchingPools = !wrapPair && inputAddress && outputAddress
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
  const rawInputAmount = validDecimalInput(amount, precision) && hasPositiveSwapAmount(amount)
    ? parseUnits(amount, inputDecimals)
    : null;
  const insufficientBalance = inputFresh && rawInputAmount !== null && inputBalance !== null && rawInputAmount > inputBalance;
  const quoteContext = [shortcutContext, inputToken, outputToken, amount,
    inputBalance, ethBalance, receiptBlock, inputFresh, gasBalanceFresh, quoteAttempt, inputIsNative ? reserveUpdatedAt : ""].join(":");
  const [publishedContext, setPublishedContext] = useState("");
  const [validatedNative, setValidatedNative] = useState<NativeValidation | null>(null);
  const currentQuote = publishedContext === quoteContext;
  const expectedReceived = !currentQuote ? "" : nativeTammQuote
    ? formatUnits(nativeTammQuote.amountOut, outputDecimals)
    : wrapQuote;

  useEffect(() => {
    if (!inputIsNative || !nativeTammQuote || !validatedNative) return;
    const timer = window.setTimeout(() => {
      setValidatedNative(null);
      setQuoteFailed(true);
    }, Math.max(0, nativeTammQuote.expiresAtMs - Date.now()));
    return () => window.clearTimeout(timer);
  }, [inputIsNative, nativeTammQuote, validatedNative]);

  useEffect(() => {
    if (reviewOpen) return;
    const controller = new AbortController();
    setPublishedContext(quoteContext);
    setNativeTammQuote(null);
    setWrapQuote("");
    setValidatedNative(null);
    setQuoteFailed(false);
    setGasError(false);
    if (!inputAddress || !outputAddress || (!wrapPair && sameToken(inputAddress, outputAddress)) ||
        !direction || !account || chainId !== GIWA_CHAIN_ID || insufficientBalance || rawInputAmount === null ||
        !inputFresh || !gasBalanceFresh || inputBalance === null || ethBalance === undefined) {
      setQuoting(false);
      return;
    }
    const amountIn = rawInputAmount;
    const balance = inputBalance;
    const nativeBalance = ethBalance;
    const payer = account;
    const key = ["swap-quote", shortcutContext, quoteAttempt, amountIn.toString()];
    setQuoting(true);

    const selection = shortcut?.context === shortcutContext && shortcut.amount === amount ? shortcut : null;
    function correctShortcut(required: bigint) {
      const corrected = shortcutAmount(balance, required, selection?.half ?? false);
      if (!selection || selection.corrections >= 2 || corrected <= 0n || corrected >= amountIn) {
        setGasError(true);
        return;
      }
      const nextAmount = formatUnits(corrected, inputDecimals);
      setShortcut({ ...selection, amount: nextAmount, corrections: selection.corrections + 1 });
      setAmount(previous => previous === amount ? nextAmount : previous);
    }

    async function requestQuote() {
      try {
        if (nativeBalance === 0n || (inputIsNative && amountIn >= balance)) {
          setGasError(true);
          return;
        }
        if (wrapPair || nativePair || wethPair) {
          if (!wrapPair && bps === null) throw new Error("Invalid slippage.");
          if (wrapPair) {
            await queryClient.fetchQuery({ ...QUOTE_CACHE, queryKey: ["giwa-weth", publicClient.uid, quoteAttempt],
              queryFn: () => verifyGiwaWeth(publicClient) });
            if (controller.signal.aborted) return;
          }
          if (unwrapping) {
            const fee = await queryClient.fetchQuery({ ...QUOTE_CACHE, queryKey: ["unwrap-fee", ...key],
              queryFn: async () => {
                const [gas, price] = await Promise.all([
                  simulateWethConversion(publicClient, payer, buildWethConversion("unwrap", amountIn)),
                  publicClient.getGasPrice(),
                ]);
                return gas * price;
              },
            });
            if (controller.signal.aborted) return;
            if (nativeBalance < fee) setGasError(true);
            else setWrapQuote(formatUnits(amountIn, 18));
            return;
          }
          const nextQuote = wrapPair ? null : await queryClient.fetchQuery({
            ...QUOTE_CACHE,
            queryKey: key,
            queryFn: () => quoteNativeTamm(publicClient, inputAddress!.toLowerCase() === WRAPPED_NATIVE.toLowerCase() ? "buy" : "sell", amountIn, bps!),
          });
          if (controller.signal.aborted) return;

          if (inputIsNative) {
            if (reservePrice === undefined || reserveGas === undefined) {
              setQuoteFailed(reserveQuery.isError);
              return;
            }
            const preparedCost = reserveGas * reservePrice * GAS_BUFFER;
            if ((wrapping || selection) && amountIn + preparedCost > balance) {
              correctShortcut(preparedCost);
              return;
            }
            const validation = await queryClient.fetchQuery<NativeValidation>({
              ...QUOTE_CACHE,
              queryKey: ["swap-native-validation", ...key, nextQuote?.expiresAtMs, reserveUpdatedAt],
              queryFn: async () => {
                if (!nextQuote) return { gas: await simulateWethConversion(publicClient, payer, buildWethConversion("wrap", amountIn)) };
                const buy = await prepareNativeBuy(publicClient, payer, amountIn, nextQuote);
                return { gas: buy.gas, buy };
              },
            });
            if (controller.signal.aborted) return;
            if (Date.now() >= reserveExpiresAt) return;
            if (validation.gas <= 0n || (nextQuote && Date.now() >= nextQuote.expiresAtMs)) {
              throw new Error("Validation expired.");
            }
            const required = validation.gas * reservePrice * GAS_BUFFER;
            if (amountIn + required > balance) {
              setObservedGas({ context: shortcutContext, gas: validation.gas, expiresAt: Date.now() + RESERVE_LIFETIME });
              correctShortcut(required);
              return;
            }
            setValidatedNative(validation);
          }
          if (nextQuote) setNativeTammQuote(nextQuote);
          else setWrapQuote(formatUnits(amountIn, 18));
          return;
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          if (wrapPair && isWethGasError(error)) setGasError(true);
          else setQuoteFailed(true);
        }
      } finally {
        if (!controller.signal.aborted) setQuoting(false);
      }
    }

    void requestQuote();
    return () => controller.abort();
  }, [account, amount, bps, chainId, ethBalance, gasBalanceFresh, inputAddress, inputBalance, inputDecimals, inputFresh, inputIsNative, insufficientBalance,
    direction, nativePair, outputAddress, publicClient, queryClient, quoteAttempt, quoteContext, rawInputAmount, reviewOpen,
    reserveExpiresAt, reserveGas, reservePrice, reserveQuery.isError, reserveUpdatedAt, shortcut, shortcutContext, unwrapping, wethPair, wrapping, wrapPair]);

  useEffect(() => {
    if (selectedPool && selectedPoolAddress !== selectedPool.poolAddress) {
      onPoolSelect(selectedPool.poolAddress);
    }
  }, [onPoolSelect, selectedPool, selectedPoolAddress]);

  function openReview() {
    if (workflow.current) {
      setReviewOpen(true);
      return;
    }
    if (!canSwap || !account || !executionPlan || rawInputAmount === null) return;

    const snapshot: SwapReview = {
      generation: intentGeneration.current,
      account, client: publicClient, plan: executionPlan, amount: rawInputAmount,
      pay: amount, receive: expectedReceived, quote: nativeTammQuote,
      slippage, bps, validation: validatedNative, reserveExpiresAt,
    };
    workflow.current = { review: snapshot };
    setReview(snapshot);
    setNeedsReview(false);
    setReviewOpen(true);
  }

  function dismissReview() {
    const flow = workflow.current;
    if (flow?.pending || flow?.requesting) return;
    if (flow?.review.afterPool) {
      // The settled pool swap is a checkpoint. Keep its unwrap available.
      workflow.current = { review: flow.review };
      setReviewOpen(false);
      return;
    }
    if (flow?.poolSettledWithoutOutput && account?.toLowerCase() === flow.review.account.toLowerCase()) {
      setInputToken(WRAPPED_NATIVE);
      setOutputToken(NATIVE_TOKEN_KEY);
      setAmount("");
      setShortcut(null);
    }
    workflow.current = null;
    setReview(null);
    setNeedsReview(false);
    setReviewOpen(false);
  }

  function reviewedFunds(reviewed: SwapReview) {
    const minimum = getSwapReceiptBlock(queryClient, reviewed.account, GIWA_CHAIN_ID);
    const input = reviewed.plan.direction.startsWith("ETH/") ? NATIVE_TOKEN_KEY
      : reviewed.plan.direction.startsWith("WETH/") ? WRAPPED_NATIVE : TAMM_ADDRESS;
    const source = getSwapBalance(queryClient, reviewed.account, GIWA_CHAIN_ID, input);
    const native = getSwapBalance(queryClient, reviewed.account, GIWA_CHAIN_ID, NATIVE_TOKEN_KEY);
    return {
      fresh: (source?.blockNumber ?? 0n) >= minimum && (native?.blockNumber ?? 0n) >= minimum,
      insufficient: minimum > 0n && source !== undefined && source.amount < reviewed.amount,
    };
  }

  async function executeSwap() {
    const active = workflow.current;
    if (!active || active.uncertain || submissionInProgress.current) return;
    const flow: SwapWorkflow = active;
    if (needsReview) {
      dismissReview();
      setQuoteAttempt(attempt => attempt + 1);
      return;
    }
    if (!flow.pending && !reviewedFunds(flow.review).fresh) return;
    submissionInProgress.current = true;
    setBusy(true);
    const reviewed = flow.review;
    const { client, account: owner, plan, quote: reviewedQuote, amount: amountIn } = reviewed;
    const directWeth = plan.kind === "wrap" || (plan.kind === "unwrap" && !reviewed.afterPool);
    const startGeneration = intentGeneration.current;

    async function checkIntent() {
      if (!walletClient) throw new SwapReviewChanged();
      const [addresses, network] = await Promise.all([walletClient.getAddresses(), walletClient.getChainId()]);
      const generation = reviewed.afterPool ? startGeneration : reviewed.generation;
      if (workflow.current !== flow || generation !== intentGeneration.current ||
          network !== GIWA_CHAIN_ID || addresses[0]?.toLowerCase() !== owner.toLowerCase() ||
          (walletClient.account && walletClient.account.address.toLowerCase() !== owner.toLowerCase())) {
        throw new SwapReviewChanged();
      }
    }

    async function confirm(pending: PendingSwapWrite, resumed = false) {
      setPhase(pending.kind === "approval" ? "Waiting for approval..." : resumed ? "Confirming swap..." : "Swapping...");
      const receipt = await waitForSwapReceipt(client, pending, () => {
        if (pending.kind === "swap") setPhase("Confirming swap...");
      });
      if (receipt.transactionHash.toLowerCase() !== pending.hash.toLowerCase()) throw new Error("Receipt hash mismatch.");
      if (pending.replacement === "cancelled" || pending.replacement === "replaced") {
        flow.pending = undefined;
        throw new SwapTransactionCancelled();
      }
      if (receipt.status !== "success") {
        flow.pending = undefined;
        throw new Error("Transaction reverted.");
      }
      try {
        await assertConfirmedTransaction(client, receipt, pending.transaction);
      } catch (error) {
        if (error instanceof ConfirmedTransactionMismatch) {
          flow.pending = undefined;
          flow.uncertain = true;
        }
        throw error;
      }
      flow.pending = undefined;
      return receipt;
    }

    async function submit(kind: PendingSwapWrite["kind"], payload: Omit<ReviewedTransaction, "from">, expiresAt = Infinity) {
      await checkIntent();
      if (workflow.current !== flow || Date.now() >= expiresAt) throw new SwapReviewChanged();
      const funds = reviewedFunds(reviewed);
      if (!funds.fresh) throw new Error("Wallet balances are still synchronizing.");
      if (funds.insufficient) throw new SwapReviewChanged();
      flow.requesting = true;
      setPhase(kind === "approval" ? "Approving..." : "Confirm swap in wallet");
      try {
        const transaction = { ...payload, from: owner };
        const hash = await walletClient!.request({ method: "eth_sendTransaction", params: [{
          ...transaction, chainId: numberToHex(GIWA_CHAIN_ID), value: numberToHex(transaction.value),
        }] }, { retryCount: 0 });
        if (!/^0x[a-f0-9]{64}$/i.test(hash)) throw new Error("Wallet returned an invalid transaction hash.");
        flow.pending = { kind, hash, transaction };
      } catch (error) {
        if (!swapWalletRequestRejected(error)) flow.uncertain = true;
        throw error;
      } finally {
        flow.requesting = false;
      }
      return confirm(flow.pending);
    }

    function settleSwap(receipt: TransactionReceipt) {
      void synchronizeSwapBalances(queryClient, client, owner, GIWA_CHAIN_ID, receipt.blockNumber);
      if (plan.kind === "erc20-pool-then-unwrap") {
        const received = parseEventLogs({ abi: standardTokenAbi, eventName: "Transfer", logs: receipt.logs })
          .filter(log => log.address.toLowerCase() === WRAPPED_NATIVE.toLowerCase() &&
            log.args.from.toLowerCase() === TAMM_NATIVE_POOL.toLowerCase() &&
            log.args.to.toLowerCase() === owner.toLowerCase())
          .reduce((total, log) => total + log.args.value, 0n);
        if (received <= 0n || received < (reviewedQuote?.minimumAmountOut ?? 0n)) {
          // A pool receipt has settled. Never repeat it when the output cannot be proved.
          flow.poolSettledWithoutOutput = true;
          setNeedsReview(true);
          onToast("Pool swap confirmed. Check your WETH balance before unwrapping.", "error", {
            href: `${GIWA_EXPLORER_URL}/tx/${receipt.transactionHash}`, label: "View pool swap",
          });
          return;
        }

        const receivedAmount = formatUnits(received, 18);
        const unwrap: SwapReview = {
          ...reviewed, amount: received, pay: receivedAmount, receive: receivedAmount,
          plan: { direction: "WETH/ETH", kind: "unwrap", requiresApproval: false, value: 0n },
          quote: null, validation: null, afterPool: true,
        };
        flow.review = unwrap;
        if (reviewed.generation === intentGeneration.current) {
          setInputToken(WRAPPED_NATIVE);
          setOutputToken(NATIVE_TOKEN_KEY);
          setAmount(receivedAmount);
          setShortcut(null);
        }
        setReview(unwrap);
        return;
      }

      workflow.current = null;
      setReviewOpen(false);
      setReview(null);
      setShortcut(null);
      setAmount("");
      setNativeTammQuote(null);
      setWrapQuote("");
      setPublishedContext("");
      setValidatedNative(null);
      onToast("Swap successful", "success", {
        href: `${GIWA_EXPLORER_URL}/tx/${receipt.transactionHash}`, label: "View transaction",
      });
    }

    async function fundsBlock(blockNumber?: bigint) {
      const minimum = getSwapReceiptBlock(queryClient, owner, GIWA_CHAIN_ID);
      if (minimum === 0n || (blockNumber !== undefined && blockNumber >= minimum)) return blockNumber;
      const head = await client.getBlockNumber({ cacheTime: 0 });
      if (head < minimum) throw new Error("Wallet balances are still synchronizing.");
      return head;
    }

    async function checkFunds(gas: bigint, value = 0n, token?: Address, atBlock?: bigint) {
      const blockNumber = await fundsBlock(atBlock);
      const [balance, price, tokenBalance] = await Promise.all([
        client.getBalance({ address: owner, blockNumber }),
        value > 0n ? nativeFeePrice(client) : client.getGasPrice(),
        token ? client.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf",
          args: [owner], blockNumber }) : Promise.resolve(undefined),
      ]);
      const gasCost = gas * price * (value > 0n ? GAS_BUFFER : 1n);
      if (gas <= 0n || value + gasCost > balance || (tokenBalance !== undefined && tokenBalance < amountIn)) {
        throw new Error("Insufficient balance or network fees.");
      }
    }

    try {
      if (flow.pending) {
        const { kind } = flow.pending;
        const receipt = await confirm(flow.pending, true);
        if (kind === "swap") {
          settleSwap(receipt);
          return;
        }
        flow.approvalBlock = receipt.blockNumber;
      }

      setPhase("Preparing swap...");
      const nativeExpiresAt = Math.min(reviewed.reserveExpiresAt, reviewedQuote?.expiresAtMs ?? Infinity);
      if (plan.kind === "native-input" && Date.now() >= nativeExpiresAt) {
        throw new SwapReviewChanged();
      }
      await checkIntent();
      if (directWeth) {
        const transaction = buildWethConversion(plan.kind, amountIn);
        const blockNumber = await fundsBlock();
        const [ethBalance, wethBalance, price] = await Promise.all([
          client.getBalance({ address: owner, blockNumber }),
          plan.kind === "unwrap" ? client.readContract({ address: WRAPPED_NATIVE, abi: erc20Abi,
            functionName: "balanceOf", args: [owner], blockNumber }) : Promise.resolve(undefined),
          plan.kind === "wrap" ? nativeFeePrice(client) : client.getGasPrice(),
          verifyGiwaWeth(client),
        ]);
        if (transaction.value > ethBalance || (wethBalance !== undefined && amountIn > wethBalance)) {
          throw new WethConversionFundsError("Insufficient balance");
        }
        if (ethBalance <= transaction.value) throw new WethConversionFundsError("Insufficient ETH for gas");
        const gas = await simulateWethConversion(client, owner, transaction);
        if (ethBalance < transaction.value + gas * price * (plan.kind === "wrap" ? GAS_BUFFER : 1n)) {
          throw new WethConversionFundsError("Insufficient ETH for gas");
        }
        settleSwap(await submit("swap", transaction));
        return;
      }

      if (plan.kind === "unwrap") {
        const request = { account: owner, address: WRAPPED_NATIVE, abi: WRAPPED_NATIVE_ABI,
          functionName: "withdraw", args: [amountIn] } as const;
        const [, gas] = await Promise.all([verifyGiwaWeth(client), client.estimateContractGas(request), client.simulateContract(request)]);
        await checkFunds(gas, 0n, WRAPPED_NATIVE);
        settleSwap(await submit("swap", { to: request.address, data: encodeFunctionData(request), value: 0n }));
        return;
      }

      if (!reviewedQuote || reviewed.bps === null || reviewedQuote.minimumAmountOut <= 0n) throw new SwapReviewChanged();
      if (Date.now() >= reviewedQuote.expiresAtMs || reviewedQuote.amountIn !== amountIn) throw new SwapReviewChanged();
      if (reviewedQuote.direction !== (plan.direction.endsWith("/tAMM") ? "buy" : "sell")) throw new SwapReviewChanged();
      const reviewedMinimum = reviewedQuote.minimumAmountOut;
      if (plan.kind === "native-input") {
        const buy = reviewed.validation?.buy;
        if (!buy || Date.now() >= nativeExpiresAt) throw new SwapReviewChanged();
        const { value, gas, to, args } = buy;
        if (to !== TAMM_NATIVE_HELPER || value !== amountIn || args[0] !== TAMM_NATIVE_POOL ||
            args[1] !== reviewedMinimum || args[2] !== owner || args[3] !== buy.deadline || args[4] !== "0x0000000000000000000000000000000000000000") {
          throw new SwapReviewChanged();
        }
        const request = { account: owner, address: to, abi: ammoraV3NativeRouterAbi,
          functionName: "swapPoolExactInNative", args, value } as const;
        await verifyTammNativeMarket(client);
        await client.simulateContract(request);
        await checkFunds(gas, value);
        settleSwap(await submit("swap", { to, data: encodeFunctionData(request), value }, nativeExpiresAt));
        return;
      }

      const token = reviewedQuote.direction === "buy" ? WRAPPED_NATIVE : TAMM_ADDRESS;
      const [allowance] = await Promise.all([
        readTammSwapAllowance(client, owner, token, amountIn, flow.approvalBlock, checkIntent),
        verifyTammDirectMarket(client),
      ]);
      let block = allowance.blockNumber;
      if (allowance.allowance < amountIn) {
        const tokenBalance = await client.readContract({
          address: token, abi: erc20Abi, functionName: "balanceOf", args: [owner], blockNumber: block,
        });
        if (tokenBalance < amountIn) throw new Error("Insufficient token balance.");
        const approval = await client.simulateContract({
          account: owner, address: token, abi: ERC20_APPROVAL_ABI,
          functionName: "approve", args: [TAMM_NATIVE_POOL, amountIn], blockNumber: block,
        });
        if (!approval.result) throw new Error("Approval simulation failed.");
        const receipt = await submit("approval", {
          to: token, data: encodeFunctionData({ abi: ERC20_APPROVAL_ABI, functionName: "approve", args: [TAMM_NATIVE_POOL, amountIn] }), value: 0n,
        }, reviewedQuote.expiresAtMs);
        flow.approvalBlock = receipt.blockNumber;
        setPhase("Preparing swap...");
        const [synced] = await Promise.all([
          readTammSwapAllowance(client, owner, token, amountIn, receipt.blockNumber, checkIntent),
          verifyTammDirectMarket(client),
        ]);
        block = synced.blockNumber;
      }

      const refreshed = await quoteNativeTamm(client, reviewedQuote.direction, amountIn, reviewed.bps, block);
      if (refreshed.amountOut < reviewedMinimum) throw new SwapReviewChanged();
      const direct = await prepareTammDirectSwap(client, owner, amountIn, refreshed, reviewedMinimum);
      const request = { account: owner, address: direct.to, abi: tammPoolAbi,
        functionName: "swapExactIn", args: direct.args } as const;
      const gas = await client.estimateContractGas({ ...request, blockNumber: block });
      await checkFunds(gas, 0n, token, block);
      settleSwap(await submit("swap", { to: direct.to, data: encodeFunctionData(request), value: 0n },
        Math.min(reviewedQuote.expiresAtMs, refreshed.expiresAtMs)));
    } catch (error) {
      if (workflow.current !== flow) return;
      const rejected = swapWalletRequestRejected(error);
      if (flow.pending) {
        onToast("Confirmation interrupted. Resume tracking the submitted transaction.", "error", {
          href: `${GIWA_EXPLORER_URL}/tx/${flow.pending.hash}`, label: "View transaction",
        });
      } else if (flow.uncertain) {
        onToast("Check wallet activity before starting a new review.", "error");
      } else if (error instanceof SwapReviewChanged) {
        if (!reviewed.afterPool) setNeedsReview(true);
        onToast(reviewed.afterPool ? "Reconnect the original wallet to unwrap." : "Swap details changed. Review again.", "error");
      } else if (error instanceof SwapTransactionCancelled) {
        onToast("Transaction cancelled or replaced.", "error");
      } else if (rejected) {
        onToast("Transaction rejected.", "error");
      } else if (directWeth && (error instanceof WethConversionFundsError || isWethGasError(error))) {
        onToast(error instanceof WethConversionFundsError ? error.message : "Insufficient ETH for gas", "error");
      } else {
        onToast("Transaction failed. Retry when ready.", "error");
      }
    } finally {
      submissionInProgress.current = false;
      setBusy(false);
    }
  }

  const quoteMatchesInput = rawInputAmount !== null && (
    wrapPair
      ? (() => {
          try { return parseUnits(wrapQuote, 18) === rawInputAmount; }
          catch { return false; }
        })()
      : nativeTammQuote
        ? nativeTammQuote.amountIn === rawInputAmount
        : false
  );
  const canSwap = Boolean(
    account &&
    chainId === 91_342 &&
    inputAddress &&
    outputAddress &&
    currentQuote &&
    quoteMatchesInput &&
    inputFresh && gasBalanceFresh &&
    (!inputIsNative || (reserve && validatedNative && (!nativeTammQuote || Date.now() < nativeTammQuote.expiresAtMs))) &&
    (wrapPair || nativeTammQuote) &&
    !insufficientBalance &&
    !busy &&
    !quoting,
  );
  const quotePending = quoting || (rawInputAmount !== null &&
    (!currentQuote || !inputFresh || !gasBalanceFresh || (inputIsNative && !reserve && preparingReserve)));
  const quoteAction = swapQuoteAction({ amount, quoting: quotePending, quoteFailed: currentQuote && quoteFailed, quoteReady: canSwap });

  return (
    <section className="surface rounded-xl p-4 sm:p-5" aria-label="Swap">
      <div className="mb-4 flex items-center justify-between">
        <div>
          <h1 className="module-title"><ArrowLeftRight aria-hidden="true" />Swap</h1>
          <p className="module-description mt-1">Trade through verified Ammora pools</p>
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
        shortcuts={["HALF", "MAX"].map(label => <button
          key={label}
          type="button"
          className="text-cyan-200 enabled:hover:text-cyan-100 enabled:active:text-cyan-300 disabled:opacity-40"
          disabled={busy || (label === "HALF" ? spendable < 2n : spendable === 0n)}
          onClick={() => {
            if (inputIsNative && Date.now() >= reserveExpiresAt) return;
            const half = label === "HALF";
            const selected = formatUnits(half ? spendable / 2n : spendable, inputDecimals);
            if (selected === amount) return;
            setShortcut({ context: shortcutContext, half, amount: selected, corrections: 0 });
            setAmount(selected);
          }}
        >{label}</button>)}
        isNative={inputIsNative}
        tokenValue={inputToken}
        tokenChoices={tokenChoices}
        onTokenChange={(value) => {
          setShortcut(null);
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
            ? account ? inputFunds.isError ? "Balance unavailable" : "Balance —" : "Connect wallet"
            : `Bal. ${formatBalance(inputBalance, inputDecimals)}`
        }
        amount={amount}
        onAmount={value => {
          if (validDecimalInput(value, precision) && value !== amount) {
            setShortcut(null);
            setAmount(value);
          }
        }}
        disabled={busy}
      />
      <div className="relative z-10 -my-2 flex justify-center">
        <button
          onClick={() => {
            setShortcut(null);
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
        onTokenChange={(value) => { setShortcut(null); setOutputToken(value); }}
        token={outputAddress ? displayToken(outputAddress) : "tAMM"}
        value={
          outputBalance === null
            ? account ? outputFunds.isError ? "Balance unavailable" : "Balance —" : "Connect wallet"
            : `Bal. ${formatBalance(outputBalance, outputDecimals)}`
        }
        amount={quotePending ? "…" : expectedReceived}
        disabled
        tokenDisabled={busy}
      />

      {!wrapPair && inputAddress && outputAddress && inputAddress.toLowerCase() === outputAddress.toLowerCase() && (
        <p className="mt-3 text-xs text-amber-300">Choose two different tokens.</p>
      )}

      <dialog
        ref={reviewDialogRef}
        aria-labelledby="swap-review-title"
        aria-describedby="swap-review-description"
        onCancel={event => { event.preventDefault(); dismissReview(); }}
        className="transaction-dialog"
      >
        <div className="dialog-heading">
          <h2 id="swap-review-title" className="module-title">Review transaction</h2>
          <button
            type="button"
            className="dialog-close"
            aria-label="Close swap review"
            disabled={Boolean(workflow.current?.pending || workflow.current?.requesting)}
            onClick={dismissReview}
          >
            <X size={17} />
          </button>
        </div>
        <p id="swap-review-description" className="module-description mt-3">
          {review?.afterPool
            ? "Pool swap confirmed. Review the WETH unwrap before continuing to your wallet."
            : "Confirm the quote and approval requirements before continuing to your wallet."}
        </p>
        {review && (
          <dl className="dialog-details">
            <dt>Pay</dt>
            <dd>{review.pay} {review.plan.direction.split("/")[0]}</dd>
            <dt>Receive</dt>
            <dd>{review.receive} {review.plan.direction.split("/")[1]}</dd>
            {review.plan.requiresApproval && (
              <><dt>Approval if required</dt><dd>{review.pay} {review.plan.direction.split("/")[0]} to the swap pool. Confirm approval and swap separately in your wallet.</dd></>
            )}
            {review.quote && (
              <>
                <dt>Minimum received</dt>
                <dd>{formatUnits(review.quote.minimumAmountOut, review.quote.direction === "buy" ? 6 : 18)}</dd>
                <dt>Execution</dt>
                <dd>
                  {review.plan.kind === "native-input" ? "Native ETH helper" : review.plan.kind === "erc20-pool-then-unwrap" ? "First swap to WETH; then separately review and confirm the WETH unwrap to ETH" : "Direct ERC-20 pool swap"}
                </dd>
              </>
            )}
            <dt>Slippage</dt>
            <dd>{review.slippage}%</dd>
          </dl>
        )}
        <div className="dialog-actions">
          <button type="button" className="primary-button"
            disabled={busy || !review || Boolean(workflow.current?.uncertain) || (!workflow.current?.pending && !needsReview && !reviewedFunds(review).fresh)}
            onClick={() => void executeSwap()}>
            {busy ? phase : workflow.current?.pending ? "Resume confirmation" : workflow.current?.poolSettledWithoutOutput
              ? "Choose unwrap amount" : needsReview ? "Review again" : "Confirm & submit"}
          </button>
          <button type="button" className="secondary-button" disabled={Boolean(workflow.current?.pending || workflow.current?.requesting)} onClick={dismissReview}>
            {review?.afterPool ? "Close" : "Cancel"}
          </button>
        </div>
      </dialog>

      <div className="mt-4">
        {!reviewOpen && review?.afterPool ? (
          <button type="button" disabled={busy} onClick={openReview} className="primary-button">Review unwrap</button>
        ) : insufficientBalance && account && chainId === GIWA_CHAIN_ID ? (
          <button disabled className="primary-button">Insufficient balance</button>
        ) : gasError && currentQuote && !quotePending ? (
          <button disabled className="primary-button">Insufficient ETH for gas</button>
        ) : quoteAction === "enter" ? (
          <button disabled className="primary-button">Enter amount</button>
        ) : !account ? (
          <button onClick={onConnect} className="primary-button">Connect wallet to swap</button>
        ) : chainId !== 91_342 ? (
          <button onClick={onConnect} disabled={connectingOrBusy(busy, quoting)} className="primary-button">Switch to GIWA Sepolia</button>
        ) : (
          <button
            onClick={openReview}
            disabled={!canSwap}
            className="primary-button"
          >
            {busy ? <><LoaderCircle size={15} className="animate-spin" /> {phase}</> : quoteAction === "loading" ? "Getting quote…" : quoteAction === "retry" ? "Quote unavailable" : reviewOpen ? "Review open" : wrapping ? "Review wrap" : unwrapping ? "Review unwrap" : "Review swap"}
          </button>
        )}
        {account && chainId === GIWA_CHAIN_ID && currentQuote && quoteFailed && !quotePending && !insufficientBalance && (
          <p role="status" className="mt-2 text-center text-xs text-slate-400">
            Quote unavailable — <button type="button" className="text-cyan-200 underline" onClick={() => {
              if (inputIsNative && !reserve) void refreshReserve({ cancelRefetch: false });
              setQuoteAttempt(attempt => attempt + 1);
            }}>Retry</button>
          </p>
        )}
      </div>
      <p className="mt-3 text-center text-[10px] leading-4 text-slate-600">
        Quotes are verified on-chain. Your wallet confirms each transaction.
      </p>
    </section>
  );
}

function connectingOrBusy(busy: boolean, quoting: boolean) {
  return busy || quoting;
}
