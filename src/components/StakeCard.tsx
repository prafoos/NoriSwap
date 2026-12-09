"use client";
import { validDecimalInput } from "./swapQuoteState";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  Layers3,
  Gift,
  LoaderCircle,
  RefreshCw,
  X,
} from "lucide-react";
import {
  formatUnits,
  parseUnits,
  numberToHex,
  type Address,
  type Hash,
  type PublicClient,
} from "viem";
import { useAccount, usePublicClient, useWalletClient } from "wagmi";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { GIWA_EXPLORER_URL, GIWA_CHAIN_ID } from "@/lib/chain";
import { publicClient as fallbackPublicClient } from "@/lib/web3";
import { getSwapReceiptBlock, swapBalanceOptions, swapReceiptBlockOptions, synchronizeSwapBalances } from "@/lib/swapBalances";
import { refreshStakingRewards, refreshStakingRewardsAfterReceipt, scheduleStakingRewards, STAKING_REWARDS_INTERVAL, stakingRewardsOptions } from "@/lib/stakingRewards";
import { assertConfirmedTransaction, ConfirmedTransactionMismatch, type ReviewedTransaction } from "@/lib/transactionIntegrity";
import { stakingWithdrawalsOptions, withdrawalStatus, WITHDRAWAL_POLL_INTERVAL } from "@/lib/stakingWithdrawals";
import { erc20Abi, NATIVE_TOKEN_KEY, TAMM_ADDRESS } from "@/lib/tokens";
import {
  assertConfirmedStakingApproval,
  assertStakingWriteAuthorization,
  readStakingAllowance,
  simulateStakingCall,
  waitForStakingAllowance,
  type StakingDisplaySnapshot,
  type StakingOperation,
  type StakingTransaction,
  assertStakingTransactionHash,
  assertSuccessfulStakingReceipt,
  buildPercentageAmount,
  exactStakingApprovalAmount,
  isWalletRequestRejected,
  isWithdrawalReady,
  readFreshStakingSnapshot,
  runWithStakingSubmissionLock,
  shouldAcceptStakingSnapshot,
  STAKING_RUNTIME_TRUST_LEVEL,
  TAMM_STAKING_CONTRACT,
  tammStakingAbi,
  validateClaimableReward,
  validateStakingDeposit,
  validateStakingWithdrawal,
  verifyStakingRuntime,
  waitForStakingReceipt,
  type StakingRuntimeAttestation,
  type StakingReceiptWaitResult,
} from "@/lib/ammoraStaking";
import { stakingReviewAcknowledged } from "./stakingReviewFlow";
import {
  advertisedTier,
  calculateIndicativeStakingRewards,
} from "@/lib/stakingTiers";

type Props = {
  onConnect: () => void;
  overviewOnly?: boolean;
  onToast: (
    message: string,
    kind?: "success" | "error",
    link?: { href: string; label: string },
  ) => void;
};

type StakingSimulation = {
  transaction: StakingTransaction;
  runtime: StakingRuntimeAttestation;
  expectedAmount: bigint;
  approvalAmount: bigint | null;
  withdrawal?: { amount: bigint; unlockAt: bigint };
};

type StakingReview = Readonly<{
  operation: StakingOperation;
  simulation: StakingSimulation;
  account: Address;
  generation: number;
}>;

type StakingPhase = "Preparing transaction…" | "Confirm in wallet…" | "Waiting for approval…" |
  "Depositing…" | "Claiming…" | "Requesting withdrawal…" | "Withdrawing…" | "Confirming transaction…";

type PendingStakingWrite = {
  hash: Hash;
  replacementReason?: StakingReceiptWaitResult["replacementReason"];
  approvalAmount: bigint | null;
  transaction: ReviewedTransaction;
};

type StakingFlow = {
  review: StakingReview;
  confirmedReview?: StakingReview;
  pending?: PendingStakingWrite;
  approval?: { hash: Hash; amount: bigint; receipt: StakingReceiptWaitResult["receipt"] };
  requesting?: boolean;
  uncertain?: boolean;
};

class StakingReviewChanged extends Error {}
class StakingReceiptFailed extends Error {}

function identity(account?: Address, chainId?: number) {
  return `${chainId ?? ""}:${account?.toLowerCase() ?? ""}`;
}

function stakingDiagnostic(error: unknown) {
  if (process.env.NODE_ENV === "development") console.debug("Staking operation", error);
}

function formatTamm(value: bigint | null): string {
  if (value === null) return "—";
  return formatUnits(value, 6).replace(/(\.\d*?[1-9])0+$|\.0+$/, "$1");
}

function formatApr(value: bigint): string {
  return formatUnits(value, 4);
}

function formatCooldown(seconds: bigint): string {
  const days = seconds / 86_400n;
  const hours = seconds % 86_400n / 3_600n;
  const minutes = seconds % 3_600n / 60n;
  const remainder = seconds % 60n;
  if (days > 0n) return `${days}d ${hours}h`;
  if (hours > 0n) return `${hours}h ${minutes}m`;
  if (minutes > 0n) return `${minutes}m ${remainder}s`;
  return `${remainder}s`;
}

function formatUnlockTime(timestamp: bigint): string {
  const seconds = Number(timestamp);
  if (!Number.isSafeInteger(seconds)) return `Unix time ${timestamp.toString()}`;
  return new Date(seconds * 1_000).toLocaleString();
}

export function StakeCard({ onConnect, onToast, overviewOnly = false }: Props) {
  const { address: account, chainId, connector } = useAccount();
  const queryClient = useQueryClient();
  const { data: walletClient } = useWalletClient({ chainId: GIWA_CHAIN_ID });
  const publicClient: PublicClient =
    usePublicClient({ chainId: GIWA_CHAIN_ID }) ?? fallbackPublicClient;

  const [mode, setMode] = useState<"deposit" | "withdraw">("deposit");
  const [amount, setAmount] = useState("");
  const context = identity(account, chainId);
  const [walletSnapshot, setWalletSnapshot] = useState<{ context: string; data: StakingDisplaySnapshot } | null>(null);
  const snapshot = walletSnapshot?.context === context ? walletSnapshot.data : null;
  const { data: swapReceiptBlock = 0n } = useQuery(swapReceiptBlockOptions(account, chainId));
  const balanceAccount = !overviewOnly && swapReceiptBlock > 0n ? account : undefined;
  const { data: swapTamm } = useQuery(swapBalanceOptions(queryClient, publicClient, balanceAccount, chainId, TAMM_ADDRESS));
  const { data: swapEth } = useQuery(swapBalanceOptions(queryClient, publicClient, balanceAccount, chainId, NATIVE_TOKEN_KEY));
  const [runtimeAttestation, setRuntimeAttestation] = useState<StakingRuntimeAttestation | null>(null);
  const [runtimeChecking, setRuntimeChecking] = useState(false);
  const [runtimeUnavailable, setRuntimeUnavailable] = useState(false);
  const [review, setReview] = useState<StakingReview | null>(null);
  const [needsReview, setNeedsReview] = useState(false);
  const [walletSlow, setWalletSlow] = useState(false);
  const [phase, setPhase] = useState<StakingPhase>("Preparing transaction…");
  const transactionDialogRef = useRef<HTMLDialogElement>(null);
  const [withdrawalDetailsOpen, setWithdrawalDetailsOpen] = useState(false);
  const [withdrawalClock, setWithdrawalClock] = useState(0);
  const withdrawalsDialogRef = useRef<HTMLDialogElement>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshDelayed, setRefreshDelayed] = useState(false);
  const [busy, setBusy] = useState(false);
  const submissionLock = useRef({ current: false });
  const workflow = useRef<StakingFlow | null>(null);
  const refreshGeneration = useRef(0);
  const requiredBlocks = useRef(new Map<string, bigint>());
  const acceptedSnapshot = useRef<StakingDisplaySnapshot | null>(null);
  const identityRef = useRef(context);
  const revision = useRef(0);

  const stakingMinimumBlock = useCallback((owner?: Address, network?: number) => {
    const stakingBlock = requiredBlocks.current.get(identity(owner, network)) ?? 0n;
    const walletBlock = getSwapReceiptBlock(queryClient, owner, network);
    return stakingBlock > walletBlock ? stakingBlock : walletBlock;
  }, [queryClient]);
  const rewardsOptions = useMemo(() => stakingRewardsOptions(
    queryClient, publicClient, account, chainId, () => stakingMinimumBlock(account, chainId),
  ), [account, chainId, publicClient, queryClient, stakingMinimumBlock]);
  const rewards = useQuery({ ...rewardsOptions, enabled: false });
  const withdrawalOptions = stakingWithdrawalsOptions(
    queryClient, publicClient, account, chainId, () => stakingMinimumBlock(account, chainId),
  );
  const withdrawals = useQuery({
    ...withdrawalOptions,
    enabled: withdrawalOptions.enabled && withdrawalDetailsOpen,
  });
  const refreshRewards = useCallback(() => {
    void refreshStakingRewards(queryClient, rewardsOptions);
  }, [queryClient, rewardsOptions]);

  useEffect(() => {
    if (!rewardsOptions.enabled) return;
    const stop = scheduleStakingRewards(document, refreshRewards);
    return () => {
      stop();
      void queryClient.cancelQueries({ queryKey: rewardsOptions.queryKey, exact: true });
    };
  }, [queryClient, refreshRewards, rewardsOptions]);

  useLayoutEffect(() => {
    identityRef.current = context;
    revision.current++;
    return () => { identityRef.current = ""; };
  }, [connector, context, publicClient]);

  const refreshStakingData = useCallback(async (publishPositionEarly = false) => {
    if (identityRef.current !== context) return;
    const generation = ++refreshGeneration.current;
    const isCurrent = () => generation === refreshGeneration.current && identityRef.current === context;
    setRefreshing(true);
    setRefreshDelayed(false);
    setRuntimeChecking(true);
    try {
      const minimumBlock = () => stakingMinimumBlock(account, chainId);
      const canAccept = (block: bigint) => shouldAcceptStakingSnapshot(
        block, acceptedSnapshot.current?.position.blockNumber ?? null,
        minimumBlock(), generation, refreshGeneration.current, isCurrent(),
      );
      const next = account && chainId === GIWA_CHAIN_ID ? await readFreshStakingSnapshot(publicClient, account, {
        minimumBlock: minimumBlock(), allowPartial: true,
        includeRewards: false,
        onPosition: publishPositionEarly ? position => {
          const previous = acceptedSnapshot.current;
          if (!previous || !canAccept(position.blockNumber)) return;
          const data = { ...previous, position };
          acceptedSnapshot.current = data;
          setWalletSnapshot({ context, data });
        } : undefined,
      }) : null;
      if (next && canAccept(next.blockNumber)) {
        acceptedSnapshot.current = next;
        setWalletSnapshot({ context, data: next });
        setRefreshDelayed(next.walletBalance === null || next.nativeBalance === null || next.allowance === null ||
          next.position.activeStake === null ||
          next.position.requests === null || next.position.depositsPaused === null);
      }
      try {
        const runtime = await verifyStakingRuntime(publicClient, next?.blockNumber);
        if (isCurrent()) {
          setRuntimeAttestation(runtime);
          setRuntimeUnavailable(false);
        }
      } catch (error) {
        stakingDiagnostic(error);
        if (isCurrent()) {
          setRuntimeAttestation(null);
          setRuntimeUnavailable(true);
        }
      }
    } catch (error) {
      stakingDiagnostic(error);
      if (isCurrent()) setRefreshDelayed(true);
    } finally {
      if (isCurrent()) {
        setRefreshing(false);
        setRuntimeChecking(false);
      }
    }
  }, [account, chainId, context, publicClient, stakingMinimumBlock]);

  function manualRefresh() {
    refreshRewards();
    void refreshStakingData();
  }

  useEffect(() => {
    const dialog = transactionDialogRef.current;
    if (!dialog) return;
    if (review && !dialog.open) dialog.showModal();
    else if (!review && dialog.open) dialog.close();
  }, [review]);

  useEffect(() => {
    const dialog = withdrawalsDialogRef.current;
    if (!dialog) return;
    if (withdrawalDetailsOpen && !dialog.open) dialog.showModal();
    else if (!withdrawalDetailsOpen && dialog.open) dialog.close();
  }, [withdrawalDetailsOpen]);

  useEffect(() => {
    if (!withdrawalDetailsOpen) return;
    const updateClock = () => setWithdrawalClock(performance.now());
    updateClock();
    const timer = window.setInterval(updateClock, 1_000);
    return () => window.clearInterval(timer);
  }, [withdrawalDetailsOpen]);

  useEffect(() => {
    acceptedSnapshot.current = null;
    setWalletSnapshot(null);
    setRuntimeAttestation(null);
    setRuntimeUnavailable(false);
    setWithdrawalDetailsOpen(false);
    void refreshStakingData();
  }, [refreshStakingData]);

  const amountRaw = useMemo(() => {
    if (!amount.trim()) return null;
    try {
      return parseUnits(amount, 6);
    } catch {
      return null;
    }
  }, [amount]);

  const snapshotBlock = snapshot?.blockNumber ?? 0n;
  const walletBalance = swapTamm && (swapTamm.blockNumber >= snapshotBlock || snapshot?.walletBalance == null)
    ? swapTamm.amount : snapshot?.walletBalance ?? null;
  const nativeBalance = swapEth && (swapEth.blockNumber >= snapshotBlock || snapshot?.nativeBalance == null)
    ? swapEth.amount : snapshot?.nativeBalance ?? null;
  const depositBalancesFresh =
    ((swapTamm?.blockNumber ?? 0n) >= swapReceiptBlock || (snapshot?.walletBalance != null && snapshotBlock >= swapReceiptBlock)) &&
    ((swapEth?.blockNumber ?? 0n) >= swapReceiptBlock || (snapshot?.nativeBalance != null && snapshotBlock >= swapReceiptBlock));
  const available = mode === "deposit"
    ? walletBalance
    : snapshot?.position.activeStake ?? null;
  const eligibilityError = useMemo(() => {
    if (amountRaw === null) return amount.trim() ? "Enter a valid tAMM amount." : "";
    try {
      if (!snapshot) throw new Error("Staking data is unavailable.");
      if (mode === "deposit") {
        if (!depositBalancesFresh || walletBalance === null || nativeBalance === null) throw new Error("Staking balance is unavailable.");
        validateStakingDeposit(
          amountRaw,
          walletBalance,
          nativeBalance,
          snapshot.position.depositsPaused ?? true,
        );
      } else {
        if (snapshot.position.activeStake === null) throw new Error("Active stake is unavailable.");
        validateStakingWithdrawal(amountRaw, snapshot.position.activeStake);
      }
      return "";
    } catch (error) {
      return error instanceof Error ? error.message : "This amount is not eligible.";
    }
  }, [amount, amountRaw, depositBalancesFresh, mode, nativeBalance, snapshot, walletBalance]);

  const indicativeRewards = snapshot?.position.activeStake != null
    ? calculateIndicativeStakingRewards(snapshot.position.activeStake)
    : null;
  const writesBlocked = busy || Boolean(review);
  const runtimeReady = runtimeAttestation?.trustLevel === STAKING_RUNTIME_TRUST_LEVEL;
  const polledWithdrawals = withdrawals.data;
  const pending = polledWithdrawals && (snapshot?.position.requests == null ||
    polledWithdrawals.blockNumber >= snapshot.position.blockNumber) ? polledWithdrawals : null;
  const pendingRequests = pending?.requests ?? snapshot?.position.requests ?? null;
  const pendingTimestamp = pending?.timestamp ?? snapshot?.position.timestamp;
  const pendingElapsed = pending ? withdrawalClock - pending.observedAt : 0;
  const withdrawalsFresh = Boolean(pending && pending.blockNumber >= stakingMinimumBlock(account, chainId) &&
    withdrawalClock - pending.checkedAt <= WITHDRAWAL_POLL_INTERVAL * 2 && !withdrawals.isError && withdrawals.failureCount === 0);
  const claimable = rewards.data?.amount ?? null;
  const claimableFresh = rewards.data !== undefined && rewards.data.blockNumber >= stakingMinimumBlock(account, chainId) &&
    rewards.failureCount === 0 && !rewards.isError && Date.now() - rewards.dataUpdatedAt <= STAKING_REWARDS_INTERVAL * 2;
  const cannotDismiss = Boolean(workflow.current?.requesting || workflow.current?.pending || workflow.current?.uncertain);

  async function withSubmissionLock(run: () => Promise<void>) {
    await runWithStakingSubmissionLock(submissionLock.current, async () => {
      setBusy(true);
      try { await run(); }
      finally { setBusy(false); }
    });
  }

  async function prepareSimulation(operation: StakingOperation, owner: Address, atBlock?: bigint): Promise<StakingSimulation> {
    const blockNumber = atBlock ?? await publicClient.getBlockNumber({ cacheTime: 0 });
    if (blockNumber < (requiredBlocks.current.get(identity(owner, GIWA_CHAIN_ID)) ?? 0n) ||
        ((operation.kind === "deposit" || operation.kind === "withdraw") &&
          blockNumber < getSwapReceiptBlock(queryClient, owner, GIWA_CHAIN_ID))) {
      throw new Error("Waiting for the latest staking receipt block.");
    }
    const request = { address: TAMM_STAKING_CONTRACT, abi: tammStakingAbi, blockNumber } as const;
    let call: Parameters<typeof simulateStakingCall>[2] = operation;
    let expectedAmount: bigint;
    let approvalAmount: bigint | null = null;
    let withdrawal: StakingSimulation["withdrawal"];
    const nativeBalance = publicClient.getBalance({ address: owner, blockNumber });
    // Keep the early balance request handled if an operation-specific read fails.
    void nativeBalance.catch(() => {});
    if (operation.kind === "deposit") {
      const [balance, allowance, paused, eth] = await Promise.all([
        publicClient.readContract({ address: TAMM_ADDRESS, abi: erc20Abi, functionName: "balanceOf", args: [owner], blockNumber }),
        readStakingAllowance(publicClient, owner, blockNumber),
        publicClient.readContract({ ...request, functionName: "depositsPaused" }),
        nativeBalance,
      ]);
      validateStakingDeposit(operation.amount, balance, eth, paused);
      expectedAmount = operation.amount;
      approvalAmount = exactStakingApprovalAmount(allowance, operation.amount);
      if (approvalAmount !== null) call = { kind: "approval", amount: approvalAmount };
    } else if (operation.kind === "claim") {
      expectedAmount = await publicClient.readContract({ ...request, functionName: "claimable", args: [owner] });
      validateClaimableReward(expectedAmount);
    } else if (operation.kind === "requestWithdrawal") {
      const [active] = await publicClient.readContract({ ...request, functionName: "accounts", args: [owner] });
      validateStakingWithdrawal(operation.amount, active);
      expectedAmount = operation.amount;
    } else {
      const [[amount, unlockAt], block, ids] = await Promise.all([
        publicClient.readContract({ ...request, functionName: "withdrawals", args: [owner, operation.requestId] }),
        publicClient.getBlock({ blockNumber }),
        publicClient.readContract({ ...request, functionName: "pendingWithdrawalIds", args: [owner] }),
      ]);
      if (block.number !== blockNumber || !ids.includes(operation.requestId) || amount <= 0n ||
          unlockAt <= 0n || !isWithdrawalReady(unlockAt, block.timestamp)) {
        throw new Error("Withdrawal is unavailable before its on-chain unlock time.");
      }
      expectedAmount = amount;
      withdrawal = { amount, unlockAt };
    }
    const [runtime, { transaction, gas }, price, balance] = await Promise.all([
      verifyStakingRuntime(publicClient, blockNumber),
      simulateStakingCall(publicClient, owner, call, blockNumber),
      publicClient.getGasPrice(),
      nativeBalance,
    ]);
    if (gas <= 0n || balance < gas * price) throw new Error("Insufficient ETH for staking gas.");
    return { runtime, transaction, expectedAmount, approvalAmount, withdrawal };
  }

  function requestReview(operation: StakingOperation) {
    if (!account || chainId !== GIWA_CHAIN_ID || workflow.current) return;
    const generation = revision.current;
    void withSubmissionLock(async () => {
      setPhase("Preparing transaction…");
      try {
        const simulation = await prepareSimulation(operation, account);
        if (generation !== revision.current) throw new StakingReviewChanged();
        const next = { operation, simulation, account, generation };
        workflow.current = { review: next };
        setNeedsReview(false);
        if (operation.kind === "withdraw") setWithdrawalDetailsOpen(false);
        setReview(next);
      } catch (error) {
        stakingDiagnostic(error);
        onToast("Could not prepare staking transaction. Try again.", "error");
      }
    });
  }

  function dismissReview() {
    const flow = workflow.current;
    if (flow?.requesting || flow?.pending || flow?.uncertain) return;
    workflow.current = null;
    setNeedsReview(false);
    setReview(null);
  }

  async function executeReview() {
    const active = workflow.current;
    if (!active || submissionLock.current.current) return;
    const flow: StakingFlow = active;
    if (flow.uncertain) {
      flow.uncertain = false;
      setWalletSlow(false);
      setPhase("Preparing transaction…");
      return;
    }
    if (needsReview) {
      dismissReview();
      return;
    }
    const reviewed = flow.review;
    const { operation, account: owner } = reviewed;
    const stillCurrent = () => workflow.current === flow && revision.current === reviewed.generation;
    if (!flow.pending) flow.confirmedReview = reviewed;
    const receiptPhase: StakingPhase = operation.kind === "claim" ? "Claiming…"
      : operation.kind === "deposit" ? "Depositing…"
      : operation.kind === "withdraw" ? "Withdrawing…" : "Requesting withdrawal…";

    async function checkWallet() {
      if (!walletClient || !stillCurrent() || walletClient.account?.address.toLowerCase() !== owner.toLowerCase()) {
        throw new StakingReviewChanged();
      }
      const [accounts, network] = await Promise.all([walletClient.getAddresses(), walletClient.getChainId()]);
      if (!stillCurrent() || network !== GIWA_CHAIN_ID || accounts[0]?.toLowerCase() !== owner.toLowerCase()) {
        throw new StakingReviewChanged();
      }
      return walletClient;
    }

    async function submit(simulation: StakingSimulation): Promise<PendingStakingWrite> {
      const wallet = await checkWallet();
      if (!stillCurrent()) throw new StakingReviewChanged();
      assertStakingWriteAuthorization(simulation.runtime, stakingReviewAcknowledged(reviewed, flow.confirmedReview));
      flow.requesting = true;
      let timer: number | undefined;
      try {
        const sent = wallet.request({ method: "eth_sendTransaction", params: [{
          ...simulation.transaction, from: owner, chainId: numberToHex(GIWA_CHAIN_ID),
        }] }, { retryCount: 0 });
        setPhase("Confirm in wallet…");
        timer = window.setTimeout(() => setWalletSlow(true), 12_000);
        const hash = await sent;
        assertStakingTransactionHash(hash);
        const pending = { hash, approvalAmount: simulation.approvalAmount,
          transaction: { ...simulation.transaction, from: owner, value: 0n } };
        flow.pending = pending;
        return pending;
      } catch (error) {
        if (!isWalletRequestRejected(error)) flow.uncertain = true;
        throw error;
      } finally {
        window.clearTimeout(timer);
        flow.requesting = false;
        setWalletSlow(false);
      }
    }

    async function settle(pending: PendingStakingWrite, resuming = false) {
      setPhase(resuming ? "Confirming transaction…" : pending.approvalAmount === null ? receiptPhase : "Waiting for approval…");
      const result = await waitForStakingReceipt(publicClient, pending.hash, 60_000, replacement => {
        pending.hash = replacement.transaction.hash;
        pending.replacementReason = replacement.reason;
        setPhase("Confirming transaction…");
      });
      if (pending.replacementReason && pending.replacementReason !== "repriced") {
        flow.pending = undefined;
        throw new StakingReceiptFailed("Transaction cancelled or replaced.");
      }
      if (result.receipt.status === "reverted" && result.receipt.transactionHash.toLowerCase() === pending.hash.toLowerCase()) {
        flow.pending = undefined;
        throw new StakingReceiptFailed("Transaction failed.");
      }
      assertSuccessfulStakingReceipt(pending.hash, result.receipt);
      try {
        await assertConfirmedTransaction(publicClient, result.receipt, pending.transaction);
      } catch (error) {
        if (error instanceof ConfirmedTransactionMismatch) {
          flow.pending = undefined;
          flow.uncertain = true;
          onToast("The mined transaction differs from the review. Check your wallet activity.", "error");
        }
        throw error;
      }
      flow.pending = undefined;
      return result.receipt;
    }

    function recordReceiptBlock(receipt: StakingReceiptWaitResult["receipt"]) {
      const ownerContext = identity(owner, GIWA_CHAIN_ID);
      const minimum = requiredBlocks.current.get(ownerContext) ?? 0n;
      if (receipt.blockNumber > minimum) requiredBlocks.current.set(ownerContext, receipt.blockNumber);
    }

    function finish(receipt: StakingReceiptWaitResult["receipt"]) {
      recordReceiptBlock(receipt);
      workflow.current = null;
      setReview(null);
      setNeedsReview(false);
      if (operation.kind === "deposit" || operation.kind === "requestWithdrawal") setAmount("");
      const message = operation.kind === "claim" ? "Rewards claimed successfully"
        : operation.kind === "deposit" ? "Deposit successful"
        : operation.kind === "requestWithdrawal" ? "Withdrawal requested" : "Withdrawal claimed successfully";
      onToast(message, "success", { href: `${GIWA_EXPLORER_URL}/tx/${receipt.transactionHash}`, label: "View transaction" });
      const walletBalanceChanged = operation.kind !== "requestWithdrawal";
      if (walletBalanceChanged) {
        void synchronizeSwapBalances(queryClient, publicClient, owner, GIWA_CHAIN_ID, receipt.blockNumber);
      }
      if (operation.kind === "withdraw") {
        const options = stakingWithdrawalsOptions(
          queryClient, publicClient, owner, GIWA_CHAIN_ID,
          () => stakingMinimumBlock(owner, GIWA_CHAIN_ID), receipt.blockNumber,
        );
        void queryClient.cancelQueries({ queryKey: options.queryKey, exact: true })
          .then(() => queryClient.fetchQuery(options)).catch(stakingDiagnostic);
      }
      void refreshStakingRewardsAfterReceipt(queryClient, stakingRewardsOptions(
        queryClient, publicClient, owner, GIWA_CHAIN_ID,
        () => stakingMinimumBlock(owner, GIWA_CHAIN_ID), receipt.blockNumber,
      ));
      void refreshStakingData(walletBalanceChanged);
    }

    await withSubmissionLock(async () => {
      try {
        if (flow.pending) {
          const pending = flow.pending;
          const receipt = await settle(pending, true);
          if (pending.approvalAmount === null) {
            finish(receipt);
            return;
          }
          recordReceiptBlock(receipt);
          flow.approval = { hash: pending.hash, amount: pending.approvalAmount, receipt };
        }
        setPhase("Preparing transaction…");
        if (!stillCurrent()) throw new StakingReviewChanged();

        if (!flow.approval) {
          const latest = await prepareSimulation(operation, owner);
          if (!stillCurrent()) throw new StakingReviewChanged();
          const previous = reviewed.simulation;
          if ((latest.approvalAmount !== null && latest.approvalAmount !== previous.approvalAmount) ||
              (operation.kind === "claim" && latest.expectedAmount < previous.expectedAmount) ||
              (operation.kind === "withdraw" && (latest.expectedAmount !== previous.expectedAmount ||
                latest.withdrawal?.unlockAt !== previous.withdrawal?.unlockAt))) {
            flow.review = { ...reviewed, simulation: latest };
            flow.confirmedReview = undefined;
            setReview(flow.review);
            onToast("Staking details changed. Confirm the updated review.", "error");
            return;
          }
          const pending = await submit(latest);
          const receipt = await settle(pending);
          if (pending.approvalAmount === null) {
            finish(receipt);
            return;
          }
          recordReceiptBlock(receipt);
          flow.approval = { hash: pending.hash, amount: pending.approvalAmount, receipt };
        }

        setPhase("Preparing transaction…");
        if (operation.kind !== "deposit" || !stillCurrent()) throw new StakingReviewChanged();
        const { hash, receipt, amount } = flow.approval;
        const receiptBlock = assertConfirmedStakingApproval(hash, receipt, owner, TAMM_STAKING_CONTRACT, amount);
        const head = await waitForStakingAllowance(publicClient, owner, operation.amount, receiptBlock, stillCurrent);
        if (!stillCurrent()) throw new StakingReviewChanged();
        const deposit = await prepareSimulation(operation, owner, head);
        if (deposit.approvalAmount !== null) throw new Error("Confirmed allowance is unavailable.");
        finish(await settle(await submit(deposit)));
      } catch (error) {
        stakingDiagnostic(error);
        if (workflow.current !== flow) return;
        if (flow.pending) {
          onToast("Confirmation paused. Resume tracking the transaction.", "error", {
            href: `${GIWA_EXPLORER_URL}/tx/${flow.pending.hash}`, label: "View transaction",
          });
        } else if (error instanceof StakingReviewChanged || !stillCurrent()) {
          setNeedsReview(true);
          onToast("Wallet or network changed. Review again.", "error");
        } else if (isWalletRequestRejected(error)) {
          onToast("Wallet request rejected.", "error");
        } else if (error instanceof StakingReceiptFailed) {
          onToast(error.message, "error");
        } else if (!flow.uncertain) {
          onToast(flow.approval ? "Approval confirmed. Retry the deposit when ready." : "Staking transaction could not complete. Try again.", "error");
        }
      }
    });
  }

  const actionDisabled = Boolean(account) && chainId === GIWA_CHAIN_ID
    ? writesBlocked || refreshing || !runtimeReady || runtimeChecking || !amountRaw || Boolean(eligibilityError)
    : false;
  const confirmLabel = review?.operation.kind === "claim" ? "Confirm claim"
    : review?.operation.kind === "withdraw" ? "Confirm withdrawal"
    : review?.operation.kind === "requestWithdrawal" ? "Request withdrawal" : "Confirm deposit";

  return (
    <section className={`staking-layout${overviewOnly ? " staking-overview" : ""}`} aria-label="GIWA staking dashboard">
      <article hidden={overviewOnly} className="stake-entry" aria-labelledby="staking-action-title">
        <h2 id="staking-action-title" className="module-title">Stake tAMM</h2>

        <div className="stake-mode-tabs">
          {(["deposit", "withdraw"] as const).map(tab => (
            <button
              key={tab}
              type="button"
              disabled={writesBlocked}
              aria-pressed={mode === tab}
              onClick={() => {
                setMode(tab);
                setAmount("");
              }}
            >
              {tab === "deposit" ? "Deposit" : "Withdraw"}
            </button>
          ))}
        </div>

        <div className="stake-amount-field">
          <div>
            <span className="module-label">{mode === "deposit" ? "Available balance" : "Active stake available"}</span>
            <span className="numeric module-label min-w-0 text-right font-medium">
              {refreshing && account && available === null && !snapshot
                ? "Loading…"
                : available === null
                  ? "—"
                  : `${formatTamm(available)} tAMM`}
            </span>
          </div>
          <div className="stake-amount-entry">
            <input
              aria-label="tAMM staking amount"
              type="text"
              value={amount}
              disabled={writesBlocked}
              onChange={event => {
                if (!validDecimalInput(event.target.value, 6)) return;
                setAmount(event.target.value);
              }}
              inputMode="decimal"
              placeholder="0.0"
              className="module-amount"
            />
            <span className="shrink-0 text-sm font-medium text-slate-200">tAMM</span>
          </div>
        </div>

        <div className="stake-percentage-controls">
          {[25, 50, 75, 100].map(percent => (
            <button
              key={percent}
              type="button"
              disabled={available === null || available === 0n || refreshing || writesBlocked || (mode === "deposit" && !depositBalancesFresh)}
              onClick={() => {
                if (available === null) return;
                setAmount(formatUnits(buildPercentageAmount(available, percent), 6));
              }}
            >
              {percent === 100 ? "MAX" : `${percent}%`}
            </button>
          ))}
        </div>

        {eligibilityError && (
          <p role="status" className="module-description">{eligibilityError}</p>
        )}

        <button
          type="button"
          disabled={actionDisabled}
          onClick={() => {
            if (!account || chainId !== GIWA_CHAIN_ID) {
              onConnect();
            } else if (amountRaw !== null) {
              requestReview({
                kind: mode === "deposit" ? "deposit" : "requestWithdrawal",
                amount: amountRaw,
              });
            }
          }}
          className="primary-button"
        >
          {busy ? (
            <><LoaderCircle size={15} className="animate-spin" /> Checking transaction</>
          ) : !account ? (
            "Connect Wallet"
          ) : chainId !== GIWA_CHAIN_ID ? (
            "Switch Network"
          ) : amountRaw !== null && available !== null && amountRaw > available ? (
            "Insufficient balance"
          ) : mode === "deposit" ? (
            "Deposit tAMM"
          ) : (
            "Request Withdrawal"
          )}
        </button>
      </article>

      <div className="stake-summary" aria-label="Staking position and rewards">
        <article className="stake-position" aria-labelledby="staking-position-title">
          <div className="stake-position-heading">
            <h2 id="staking-position-title" className="module-title"><Layers3 aria-hidden="true" />Staking Position</h2>
            <button
              type="button"
              aria-label={refreshing ? "Refreshing staking data" : "Refresh staking data"}
              disabled={refreshing}
              onClick={manualRefresh}
              className="dialog-close"
            >
              <RefreshCw size={14} className={refreshing ? "animate-spin" : ""} />
            </button>
          </div>
          <p className="module-label active-stake-label">Active stake</p>
          {!account && <p className="module-description">Connect your wallet to view your staking position.</p>}
          <p className="module-amount">
            {refreshing && account && !snapshot
              ? "Loading…"
              : snapshot
                ? formatTamm(snapshot.position.activeStake)
                : "—"}
            <span> tAMM</span>
          </p>
          <dl>
            <dt>Tier (indicative)</dt>
            <dd>
              {snapshot?.position.activeStake != null
                ? advertisedTier(snapshot.position.activeStake)?.name ?? "Below Bronze"
                : "—"}
            </dd>
            <dt>Est. max APR</dt>
            <dd className="numeric">
              {indicativeRewards ? `${formatApr(indicativeRewards.effectiveAprPercentX4)}%` : "— %"}
            </dd>
            <dt>Est. max daily earnings</dt>
            <dd className="numeric">
              {indicativeRewards ? `${formatTamm(indicativeRewards.dailyTammRaw)} tAMM` : "— tAMM"}
            </dd>
          </dl>
          {(refreshDelayed || runtimeUnavailable) && (
            <p role="status" className="module-description">
              {runtimeUnavailable ? "Staking verification is unavailable." : "Some staking data is still syncing."}
              {" "}<button type="button" className="underline" disabled={refreshing} onClick={manualRefresh}>Retry</button>
            </p>
          )}
        </article>

        <article className="stake-rewards" aria-labelledby="staking-rewards-title">
          <h2 id="staking-rewards-title" className="module-title"><Gift aria-hidden="true" />Staking Rewards</h2>
          <p className="module-label claimable-label">Claimable rewards</p>
          <p className="module-amount">
            {claimable === null ? "—" : formatTamm(claimable)}
            <span> tAMM</span>
          </p>
        <button
          type="button"
          disabled={
            writesBlocked ||
            refreshing ||
            !account ||
            chainId !== GIWA_CHAIN_ID ||
            !runtimeReady ||
            runtimeChecking ||
            !claimableFresh ||
            claimable === null ||
            claimable <= 0n
          }
          onClick={() => requestReview({ kind: "claim" })}
          className="primary-button"
        >
          Claim Rewards
        </button>
        </article>
      </div>

      <section hidden={overviewOnly} className="pending-withdrawals" aria-labelledby="pending-withdrawals-title">
        <h2 id="pending-withdrawals-title" className="module-title">Pending withdrawals</h2>
        <p>
          {pendingRequests?.length
            ? `${pendingRequests.length} pending ${pendingRequests.length === 1 ? "request" : "requests"}`
            : pendingRequests
              ? "No pending withdrawals."
              : !account ? "Connect wallet to view" : "—"}
        </p>
        {Boolean(pendingRequests?.length) && (
          <button
            type="button"
            className="secondary-button pending-detail-button"
            onClick={() => setWithdrawalDetailsOpen(true)}
          >
            View details
          </button>
        )}
      </section>

      <dialog
        ref={transactionDialogRef}
        aria-labelledby="staking-review-title"
        aria-describedby="staking-review-description"
        onCancel={event => { event.preventDefault(); dismissReview(); }}
        className="transaction-dialog"
      >
        {review && (
          <>
            <div className="dialog-heading">
              <h2 id="staking-review-title">
                {review.operation.kind === "claim" ? "Claim Rewards"
                  : review.operation.kind === "deposit" ? "Deposit tAMM"
                  : review.operation.kind === "requestWithdrawal" ? "Request withdrawal"
                  : `Claim withdrawal #${review.operation.requestId}`}
              </h2>
              <button type="button" aria-label="Close transaction review" className="dialog-close"
                disabled={cannotDismiss} onClick={dismissReview}><X size={17} /></button>
            </div>
            <p id="staking-review-description" className="module-description mt-3">
              Testnet contract · Source unverified. Confirming acknowledges this disclosure.
            </p>
            <dl className="dialog-details">
              <dt>{review.operation.kind === "claim" ? "Expected rewards" : "Amount"}</dt>
              <dd className="numeric">{formatTamm(review.simulation.expectedAmount)} tAMM</dd>
              {review.simulation.approvalAmount !== null && (
                <>
                  <dt>Approval</dt>
                  <dd>{formatTamm(review.simulation.approvalAmount)} tAMM to the staking contract. Confirm approval and deposit separately in your wallet.</dd>
                </>
              )}
              {review.simulation.withdrawal && (
                <>
                  <dt>Unlock time</dt>
                  <dd>{formatUnlockTime(review.simulation.withdrawal.unlockAt)}</dd>
                </>
              )}
            </dl>
            {(walletSlow || workflow.current?.uncertain) && (
              <p role="status" className="module-description">
                {walletSlow ? "Check your wallet for the pending confirmation."
                  : "Check wallet activity for a submitted transaction before retrying."}
              </p>
            )}
            <div className="dialog-actions">
              <button type="button" className="primary-button" disabled={busy} onClick={() => void executeReview()}>
                {busy ? (walletSlow ? "Check wallet" : phase) : workflow.current?.pending ? "Resume confirmation"
                  : workflow.current?.uncertain ? "I checked wallet activity" : needsReview ? "Review again" : confirmLabel}
              </button>
              <button type="button" className="secondary-button" disabled={cannotDismiss} onClick={dismissReview}>Cancel review</button>
            </div>
          </>
        )}
      </dialog>

      <dialog
        ref={withdrawalsDialogRef}
        aria-labelledby="withdrawals-dialog-title"
        className="withdrawals-dialog"
        onClose={() => setWithdrawalDetailsOpen(false)}
      >
        <div className="dialog-heading">
          <h2 id="withdrawals-dialog-title">Pending withdrawals</h2>
          <button
            type="button"
            aria-label="Close pending withdrawals"
            className="dialog-close"
            onClick={() => setWithdrawalDetailsOpen(false)}
          >
            <X size={17} />
          </button>
        </div>
        {pendingRequests?.length && pendingTimestamp !== undefined ? (
          pendingRequests.map(request => {
            const operation: StakingOperation = { kind: "withdraw", requestId: request.id };
            const { ready, remaining } = withdrawalStatus(request, pendingTimestamp, pendingElapsed);
            return (
              <div className="withdrawal-request" key={request.id.toString()}>
                <div className="withdrawal-request-header">
                  <div>
                    <p className="module-label">Request #{request.id.toString()}</p>
                    <p className="numeric">{formatTamm(request.amount)} tAMM</p>
                  </div>
                  <div className="request-state">
                    <p className={ready ? "text-emerald-300" : "text-amber-200"}>
                      {ready
                        ? "Ready to claim"
                        : `Unlocks in ${formatCooldown(remaining)}`}
                    </p>
                    <p className="module-label">{formatUnlockTime(request.unlockAt)}</p>
                    {ready && (
                      <button
                        type="button"
                        disabled={!withdrawalsFresh || writesBlocked || !runtimeReady || runtimeChecking || refreshing}
                        onClick={() => requestReview(operation)}
                        className="primary-button"
                      >
                        Claim Withdrawal
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })
        ) : (
          <p className="module-description mt-4">
            {pendingRequests ? "No pending withdrawals." : "Pending withdrawal data is unavailable."}
          </p>
        )}
      </dialog>
    </section>
  );
}
