import {
  decodeEventLog,
  decodeFunctionResult,
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  keccak256,
  parseAbi,
  toBytes,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";

export const GIWA_STAKING_CHAIN_ID = 91_342;
export const TAMM_STAKING_TOKEN =
  "0x10B3Cc2fc981277Ada576891CF649D0ABA768B06" as Address;
export const TAMM_STAKING_CONTRACT =
  "0x091d0B15121DD466e67DBE080E62C30D05b93C27" as Address;
export const STAKING_SOURCE_VERIFIED = false;
export const STAKING_RUNTIME_TRUST_LEVEL = "TESTNET_RUNTIME_PINNED" as const;
export type StakingTrustLevel = "SOURCE_VERIFIED" | typeof STAKING_RUNTIME_TRUST_LEVEL;
export const STAKING_RUNTIME_HASH =
  "0x1341f1be9e1f632beac5d5081e910d071e2dd677e015fe2914744ed4ff6daff4" as Hex;
export const STAKING_RUNTIME_BYTE_LENGTH = 9_271;
export const STAKING_EIP1967_SLOTS = {
  implementation: "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc",
  beacon: "0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50",
  admin: "0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103",
} as const satisfies Record<string, Hex>;

export const tammStakingAbi = parseAbi([
  "function token() view returns (address)",
  "function depositsPaused() view returns (bool)",
  "function claimable(address account) view returns (uint256)",
  "function accounts(address account) view returns (uint256 active,uint256 weight,uint256 paid,uint256 earned,uint256 remainder,uint256 claimed)",
  "function rewardRate() view returns (uint256)",
  "function periodEnd() view returns (uint64)",
  "function totalPrincipal() view returns (uint256)",
  "function pendingWithdrawalIds(address account) view returns (uint256[])",
  "function withdrawals(address account,uint256 id) view returns (uint256 amount,uint64 unlockAt)",
  "function preview(address account,uint256 active) view returns ((uint256 active,uint256 eligibleAmount,uint256 excludedAmount,uint256 annualWeight,uint256 effectiveAprBpsX18,uint256 dailyRewardX18,uint256 scaleBpsX18,uint256 rateX18,uint256 totalWeightAfter,uint256 freeReserveAfter,uint64 periodEnd))",
  "function deposit(uint256 amount)",
  "function requestWithdrawal(uint256 amount) returns (uint256)",
  "function withdraw(uint256 withdrawalId)",
  "function claim()",
]);

const allowanceAbi = parseAbi([
  "function allowance(address owner,address spender) view returns (uint256)",
  "function approve(address spender,uint256 amount) returns (bool)",
]);
const transferEventAbi = parseAbi([
  "event Transfer(address indexed from,address indexed to,uint256 value)",
]);
const approvalEventAbi = parseAbi([
  "event Approval(address indexed owner,address indexed spender,uint256 value)",
]);
const tokenDecimalsAbi = parseAbi(["function decimals() view returns (uint8)"]);
const transferTopic = keccak256(toBytes("Transfer(address,address,uint256)"));

export const STAKING_AUTHENTICATION_REASON =
  "Source is unverified. Testnet writes are allowed only after the runtime pin and your acknowledgment.";

export type StakingRuntimeEvidence = {
  chainId: number;
  stakingAddress: string;
  tokenAddress: string;
  runtimeHash: Hex;
  runtimeBytes: number;
  implementationSlot: Hex;
  beaconSlot: Hex;
  adminSlot: Hex;
};

export type StakingAccountSnapshot = {
  blockNumber: bigint;
  timestamp: bigint;
  nativeBalance: bigint;
  walletBalance: bigint;
  allowance: bigint;
  position: StakingPosition;
};

export type StakingDisplaySnapshot = Omit<StakingAccountSnapshot, "nativeBalance" | "walletBalance" | "allowance"> & {
  nativeBalance: bigint | null;
  walletBalance: bigint | null;
  allowance: bigint | null;
};

export type StakingRuntimeAttestation = StakingRuntimeEvidence & {
  trustLevel: typeof STAKING_RUNTIME_TRUST_LEVEL;
  blockNumber: bigint;
};

export type StakingWriteAuthorization = {
  runtime: StakingRuntimeAttestation;
  sourceUnverifiedAcknowledged: boolean;
};

export function assertTestnetStakingRuntime(evidence: StakingRuntimeEvidence): void {
  if (evidence.chainId !== GIWA_STAKING_CHAIN_ID) {
    throw new Error("Runtime-pinned staking is available only on GIWA Sepolia.");
  }
  if (evidence.stakingAddress.toLowerCase() !== TAMM_STAKING_CONTRACT.toLowerCase()) {
    throw new Error("Unexpected staking target.");
  }
  if (evidence.tokenAddress.toLowerCase() !== TAMM_STAKING_TOKEN.toLowerCase()) {
    throw new Error("Unexpected staking token.");
  }
  if (evidence.runtimeBytes !== STAKING_RUNTIME_BYTE_LENGTH) {
    throw new Error("Staking runtime byte length does not match the testnet pin.");
  }
  if (evidence.runtimeHash.toLowerCase() !== STAKING_RUNTIME_HASH.toLowerCase()) {
    throw new Error("Staking runtime hash does not match the testnet pin.");
  }
  const zeroSlot = `0x${"0".repeat(64)}`;
  if (
    evidence.implementationSlot !== zeroSlot ||
    evidence.beaconSlot !== zeroSlot ||
    evidence.adminSlot !== zeroSlot
  ) {
    throw new Error("Unexpected EIP-1967 proxy state; staking writes are blocked.");
  }
}

export type StakingApprovalReceipt = {
  transactionHash: string;
  status: "success" | "reverted";
  blockNumber: bigint;
  logs: readonly { address: string; data: Hex; topics: readonly Hex[] }[];
};

export function assertConfirmedStakingApproval(
  expectedHash: string,
  receipt: StakingApprovalReceipt,
  owner: string,
  spender: string,
  amount: bigint,
): bigint {
  assertSuccessfulStakingReceipt(expectedHash, receipt);
  if (amount <= 0n) throw new Error("Invalid confirmed approval amount.");
  const matchingApprovals = receipt.logs.flatMap(log => {
    if (
      log.address.toLowerCase() !== TAMM_STAKING_TOKEN.toLowerCase() ||
      log.topics[0]?.toLowerCase() !==
        keccak256(toBytes("Approval(address,address,uint256)")).toLowerCase()
    ) {
      return [];
    }
    const topics: [Hex, ...Hex[]] = [log.topics[0], ...log.topics.slice(1)];
    const event = decodeEventLog({
      abi: approvalEventAbi,
      data: log.data,
      topics,
    });
    if (
      event.args.owner.toLowerCase() === owner.toLowerCase() &&
      event.args.spender.toLowerCase() === spender.toLowerCase()
    ) {
      return [event.args.value];
    }
    return [];
  });
  if (!matchingApprovals.includes(amount)) {
    throw new Error("Confirmed approval receipt does not contain the exact expected token, owner, spender and amount.");
  }
  return receipt.blockNumber;
}

export type StakingReceiptWaitResult = {
  receipt: Awaited<ReturnType<PublicClient["waitForTransactionReceipt"]>>;
  transactionHash: Hex;
  replacementReason?: "cancelled" | "replaced" | "repriced";
};

export async function waitForStakingReceipt(
  client: Pick<PublicClient, "waitForTransactionReceipt">,
  hash: Hex,
  timeout = 120_000,
  onReplacement?: (
    replacement: {
      reason: "cancelled" | "replaced" | "repriced";
      transaction: { hash: Hex };
    },
  ) => void,
): Promise<StakingReceiptWaitResult> {
  let transactionHash = hash;
  let replacementReason: StakingReceiptWaitResult["replacementReason"];
  const receipt = await client.waitForTransactionReceipt({
    hash,
    timeout,
    onReplaced: replacement => {
      replacementReason = replacement.reason;
      transactionHash = replacement.transaction.hash;
      onReplacement?.({
        reason: replacement.reason,
        transaction: { hash: replacement.transaction.hash },
      });
    },
  });
  return {
    receipt,
    transactionHash,
    ...(replacementReason ? { replacementReason } : {}),
  };
}

export function isWalletRequestRejected(error: unknown): boolean {
  let current = error;
  for (let depth = 0; depth < 8 && current && typeof current === "object"; depth += 1) {
    const candidate = current as { name?: unknown; code?: unknown; cause?: unknown };
    if (
      candidate.name === "UserRejectedRequestError" ||
      candidate.code === 4001 ||
      candidate.code === "4001"
    ) {
      return true;
    }
    current = candidate.cause;
  }
  return false;
}

export function assertStakingWriteAuthorization(
  runtime: StakingRuntimeAttestation,
  sourceUnverifiedAcknowledged: boolean,
): void {
  if (!sourceUnverifiedAcknowledged) {
    throw new Error("Acknowledge the unverified staking source before continuing.");
  }
  if (runtime.trustLevel !== STAKING_RUNTIME_TRUST_LEVEL) {
    throw new Error("Staking source verification status does not authorize this testnet action.");
  }
  assertTestnetStakingRuntime(runtime);
}

export type StakingPosition = {
  blockNumber: bigint;
  timestamp: bigint;
  activeStake: bigint | null;
  pendingRewards: bigint | null;
  depositsPaused: boolean | null;
  requests: { id: bigint; amount: bigint; unlockAt: bigint; requestedAt: null }[] | null;
  preview: { aprPercent: string; dailyTamm: string } | null;
};

export async function verifyStakingRuntime(
  client: PublicClient,
  atBlock?: bigint,
): Promise<StakingRuntimeAttestation> {
  const [chainId, blockNumber] = await Promise.all([
    client.getChainId(),
    atBlock === undefined ? client.getBlockNumber() : Promise.resolve(atBlock),
  ]);
  const [token, decimals, code, implementationSlot, beaconSlot, adminSlot] = await Promise.all([
    client.readContract({
      address: TAMM_STAKING_CONTRACT,
      abi: tammStakingAbi,
      functionName: "token",
      blockNumber,
    }),
    client.readContract({
      address: TAMM_STAKING_TOKEN,
      abi: tokenDecimalsAbi,
      functionName: "decimals",
      blockNumber,
    }),
    client.getBytecode({ address: TAMM_STAKING_CONTRACT, blockNumber }),
    client.getStorageAt({
      address: TAMM_STAKING_CONTRACT,
      slot: STAKING_EIP1967_SLOTS.implementation,
      blockNumber,
    }),
    client.getStorageAt({
      address: TAMM_STAKING_CONTRACT,
      slot: STAKING_EIP1967_SLOTS.beacon,
      blockNumber,
    }),
    client.getStorageAt({
      address: TAMM_STAKING_CONTRACT,
      slot: STAKING_EIP1967_SLOTS.admin,
      blockNumber,
    }),
  ]);
  if (token.toLowerCase() !== TAMM_STAKING_TOKEN.toLowerCase() || decimals !== 6) {
    throw new Error("Unexpected tAMM staking token identity or precision.");
  }
  if (!code || code === "0x" || code.length % 2 !== 0) {
    throw new Error("Staking runtime bytecode is unavailable or malformed.");
  }
  if (!implementationSlot || !beaconSlot || !adminSlot) {
    throw new Error("Unable to inspect EIP-1967 proxy state.");
  }
  const evidence: StakingRuntimeEvidence = {
    chainId,
    stakingAddress: TAMM_STAKING_CONTRACT,
    tokenAddress: token,
    runtimeHash: keccak256(code),
    runtimeBytes: (code.length - 2) / 2,
    implementationSlot,
    beaconSlot,
    adminSlot,
  };
  assertTestnetStakingRuntime(evidence);
  return { ...evidence, trustLevel: STAKING_RUNTIME_TRUST_LEVEL, blockNumber };
}

export function buildPercentageAmount(balance: bigint, percent: number): bigint {
  if (balance < 0n) throw new Error("Invalid staking balance.");
  if (![25, 50, 75, 100].includes(percent)) throw new Error("Invalid staking percentage.");
  return balance * BigInt(percent) / 100n;
}

export function validateSixDecimalAmount(amount: bigint): void {
  if (amount <= 0n) throw new Error("Enter a positive tAMM amount.");
  if (amount > 1_000_000_000_000_000n) throw new Error("Staking amount exceeds the supported range.");
}

export function validateStakingDeposit(
  amount: bigint,
  walletBalance: bigint,
  nativeBalance: bigint,
  depositsPaused = false,
): void {
  validateSixDecimalAmount(amount);
  if (depositsPaused) throw new Error("Staking deposits are temporarily paused.");
  if (walletBalance < amount) throw new Error("Insufficient tAMM balance.");
  if (nativeBalance <= 0n) throw new Error("Insufficient ETH for staking gas.");
}

export function validateStakingWithdrawal(amount: bigint, activeStake: bigint): void {
  validateSixDecimalAmount(amount);
  if (activeStake <= 0n) throw new Error("No active stake is available for withdrawal.");
  if (amount > activeStake) throw new Error("Withdrawal amount exceeds active stake.");
}

export function validateClaimableReward(claimable: bigint): void {
  if (claimable <= 0n) throw new Error("No staking rewards are currently claimable.");
}

export function isWithdrawalReady(unlockAt: bigint, timestamp: bigint): boolean {
  if (unlockAt < 0n || timestamp < 0n) throw new Error("Invalid withdrawal timestamp.");
  return timestamp >= unlockAt;
}

export function remainingWithdrawalCooldown(unlockAt: bigint, timestamp: bigint): bigint {
  if (unlockAt < 0n || timestamp < 0n) throw new Error("Invalid withdrawal timestamp.");
  return unlockAt > timestamp ? unlockAt - timestamp : 0n;
}

export function recoverNewWithdrawalRequestId(
  beforeIds: readonly bigint[],
  afterIds: readonly bigint[],
): bigint {
  const previous = new Set(beforeIds.map(String));
  const added = afterIds.filter(id => !previous.has(String(id)));
  if (added.length !== 1) {
    throw new Error("Could not uniquely reconcile the new withdrawal request ID from confirmed chain state.");
  }
  return added[0];
}

export function sumConfirmedTammTransfers(
  logs: readonly { address: string; data: Hex; topics: readonly Hex[] }[],
  from: string | null,
  to: string,
): bigint {
  let total = 0n;
  for (const log of logs) {
    const signature = log.topics[0];
    if (
      log.address.toLowerCase() !== TAMM_STAKING_TOKEN.toLowerCase() ||
      signature?.toLowerCase() !== transferTopic.toLowerCase()
    ) {
      continue;
    }
    const topics: [Hex, ...Hex[]] = [signature, ...log.topics.slice(1)];
    const event = decodeEventLog({
      abi: transferEventAbi,
      data: log.data,
      topics,
    });
    if (
      (from === null || event.args.from.toLowerCase() === from.toLowerCase()) &&
      event.args.to.toLowerCase() === to.toLowerCase()
    ) {
      total += event.args.value;
    }
  }
  return total;
}

export function assertStakingExecutionContext(
  expectedAccount: string,
  expectedChainId: number,
  currentAccount: string | undefined,
  currentChainId: number | undefined,
): void {
  if (!currentAccount || expectedAccount.toLowerCase() !== currentAccount.toLowerCase()) {
    throw new Error("Wallet account changed during the staking request.");
  }
  if (expectedChainId !== GIWA_STAKING_CHAIN_ID || currentChainId !== expectedChainId) {
    throw new Error("Wallet network changed during the staking request.");
  }
}

export async function runWithStakingSubmissionLock<T>(
  lock: { current: boolean },
  operation: () => Promise<T>,
): Promise<T | undefined> {
  if (lock.current) return undefined;
  lock.current = true;
  try {
    return await operation();
  } finally {
    lock.current = false;
  }
}

export async function submitAfterStakingSimulation<TSimulation, TSubmission>(
  simulate: () => Promise<TSimulation>,
  submit: (simulation: TSimulation) => Promise<TSubmission>,
): Promise<TSubmission> {
  const simulation = await simulate();
  return submit(simulation);
}

export function isExactApprovalRequired(currentAllowance: bigint, requiredAmount: bigint): boolean {
  if (requiredAmount <= 0n) throw new Error("Invalid staking approval amount.");
  if (currentAllowance < 0n) throw new Error("Invalid tAMM allowance.");
  return currentAllowance < requiredAmount;
}

export function exactStakingApprovalAmount(
  currentAllowance: bigint,
  requiredAmount: bigint,
): bigint | null {
  return isExactApprovalRequired(currentAllowance, requiredAmount) ? requiredAmount : null;
}

export function assertStakingTransactionHash(hash: string): asserts hash is `0x${string}` {
  if (!/^0x[0-9a-fA-F]{64}$/.test(hash)) {
    throw new Error("Wallet returned an invalid staking transaction hash.");
  }
}

export function assertSuccessfulStakingReceipt(
  expectedHash: string,
  receipt: { transactionHash: string; status: "success" | "reverted" },
): void {
  assertStakingTransactionHash(expectedHash);
  assertStakingTransactionHash(receipt.transactionHash);
  if (receipt.transactionHash.toLowerCase() !== expectedHash.toLowerCase()) {
    throw new Error("Staking receipt hash does not match the submitted transaction.");
  }
  if (receipt.status !== "success") {
    throw new Error(`Staking transaction ${expectedHash} reverted.`);
  }
}

export async function verifyStakingContract(client: PublicClient, blockNumber?: bigint): Promise<void> {
  const chainId = await client.getChainId();
  if (chainId !== GIWA_STAKING_CHAIN_ID) {
    throw new Error("Staking requires GIWA Sepolia.");
  }
  const [token, code, decimals] = await Promise.all([
    client.readContract({
      address: TAMM_STAKING_CONTRACT,
      abi: tammStakingAbi,
      functionName: "token",
      blockNumber,
    }),
    client.getBytecode({ address: TAMM_STAKING_CONTRACT, blockNumber }),
    client.readContract({ address: TAMM_STAKING_TOKEN, abi: tokenDecimalsAbi, functionName: "decimals", blockNumber }),
  ]);
  if (token.toLowerCase() !== TAMM_STAKING_TOKEN.toLowerCase()) {
    throw new Error("Unexpected staking token.");
  }
  if (!code || code === "0x") throw new Error("Staking contract bytecode unavailable.");
  if (decimals !== 6) throw new Error("Unexpected staking token precision.");
}

export async function readPendingStakingWithdrawals(
  client: PublicClient,
  account: Address,
  blockNumber: bigint,
): Promise<NonNullable<StakingPosition["requests"]>> {
  const at = { address: TAMM_STAKING_CONTRACT, abi: tammStakingAbi, blockNumber };
  const ids = await client.readContract({ ...at, functionName: "pendingWithdrawalIds", args: [account] });
  const requests: NonNullable<StakingPosition["requests"]> = [];
  for (let i = 0; i < ids.length; i += 8) {
    const batch = await Promise.all(ids.slice(i, i + 8).map(async id => {
      const [amount, unlockAt] = await client.readContract({ ...at, functionName: "withdrawals", args: [account, id] });
      return { id, amount, unlockAt, requestedAt: null };
    }));
    requests.push(...batch);
  }
  return requests;
}

export async function readStakingPosition(
  client: PublicClient,
  account: Address,
  atBlock?: bigint,
  includeRewards = true,
): Promise<StakingPosition> {
  const block = atBlock === undefined
    ? await client.getBlock()
    : await client.getBlock({ blockNumber: atBlock });
  const { number: blockNumber, timestamp } = block;
  await verifyStakingContract(client, blockNumber);
  const at = { address: TAMM_STAKING_CONTRACT, abi: tammStakingAbi, blockNumber };
  const active = client.readContract({ ...at, functionName: "accounts", args: [account] })
    .then(state => state[0]).catch(() => null);
  const previewRead = active.then(async stake => {
    if (stake === null) return null;
    const result = await client.readContract({ ...at, functionName: "preview", args: [account, stake] });
    if (result.active !== stake || result.periodEnd <= timestamp) return null;
    // The public app expresses APR as bps × 1e18 and daily rewards as raw tAMM × 1e18.
    return {
      aprPercent: formatUnits(result.effectiveAprBpsX18 / (10n ** 16n), 4),
      dailyTamm: formatUnits(result.dailyRewardX18 / (10n ** 18n), 6),
    };
  }).catch(() => null);
  const requestRead = readPendingStakingWithdrawals(client, account, blockNumber).catch(() => null);
  const [activeStake, preview, requests, pendingRewards, depositsPaused] = await Promise.all([
    active, previewRead, requestRead,
    includeRewards ? client.readContract({ ...at, functionName: "claimable", args: [account] }).catch(() => null) : null,
    client.readContract({ ...at, functionName: "depositsPaused" }).catch(() => null),
  ]);
  return {
    blockNumber, timestamp, activeStake, preview, requests,
    pendingRewards,
    depositsPaused,
  };
}

export type StakingSnapshotReadOptions = {
  minimumBlock?: bigint;
  attempts?: number;
  retryDelaysMs?: readonly number[];
  sleep?: (milliseconds: number) => Promise<void>;
};

type PartialStakingSnapshotOptions = StakingSnapshotReadOptions & {
  allowPartial: true;
  onPosition?: (position: StakingPosition) => void;
  includeRewards?: boolean;
};

export function readFreshStakingSnapshot(client: PublicClient, account: Address,
  options: PartialStakingSnapshotOptions): Promise<StakingDisplaySnapshot>;
export function readFreshStakingSnapshot(client: PublicClient, account: Address,
  options?: StakingSnapshotReadOptions & { allowPartial?: false }): Promise<StakingAccountSnapshot>;
export async function readFreshStakingSnapshot(
  client: PublicClient,
  account: Address,
  {
    minimumBlock = 0n,
    attempts = 6,
    retryDelaysMs = [250, 500, 1_000, 2_000, 3_000],
    sleep = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds)),
    allowPartial = false,
    onPosition,
    includeRewards = true,
  }: Omit<PartialStakingSnapshotOptions, "allowPartial"> & { allowPartial?: boolean } = {},
): Promise<StakingDisplaySnapshot> {
  if (minimumBlock < 0n) throw new Error("Invalid minimum staking snapshot block.");
  if (!Number.isInteger(attempts) || attempts < 1 || attempts > 10) {
    throw new Error("Invalid staking snapshot retry count.");
  }
  let lastError: unknown = new Error("No staking snapshot attempt was made.");
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const head = await client.getBlockNumber({ cacheTime: 0 });
      if (head < minimumBlock) {
        throw new Error(`RPC head ${head} is behind required receipt block ${minimumBlock}.`);
      }
      const block = await client.getBlock({ blockNumber: head });
      if (block.number < minimumBlock) {
        throw new Error(`Snapshot block ${block.number} is behind required receipt block ${minimumBlock}.`);
      }
      const optional = <T>(read: Promise<T>) => allowPartial ? read.catch(() => null) : read;
      const [nativeBalance, walletBalance, allowance, position] = await Promise.all([
        optional(client.getBalance({ address: account, blockNumber: block.number })),
        optional(client.readContract({
          address: TAMM_STAKING_TOKEN,
          abi: erc20Abi,
          functionName: "balanceOf",
          args: [account],
          blockNumber: block.number,
        })),
        optional(readStakingAllowance(client, account, block.number)),
        readStakingPosition(client, account, block.number, includeRewards).then(position => {
          if (position.blockNumber === block.number) onPosition?.(position);
          return position;
        }),
      ]);
      if (
        position.blockNumber !== block.number ||
        (!allowPartial && (position.activeStake === null ||
        position.pendingRewards === null ||
        position.depositsPaused === null ||
        position.requests === null))
      ) {
        throw new Error(`Staking data is incomplete at block ${block.number}.`);
      }
      const confirmedHead = await client.getBlockNumber({ cacheTime: 0 });
      if (confirmedHead < minimumBlock) {
        throw new Error(`RPC head ${confirmedHead} is behind required receipt block ${minimumBlock}.`);
      }
      return {
        blockNumber: block.number,
        timestamp: block.timestamp,
        nativeBalance,
        walletBalance,
        allowance,
        position,
      };
    } catch (error) {
      lastError = error;
      if (attempt + 1 < attempts) {
        const delay = retryDelaysMs[Math.min(attempt, retryDelaysMs.length - 1)] ?? 0;
        if (delay > 0) await sleep(delay);
      }
    }
  }
  const details = lastError instanceof Error ? lastError.message : "RPC read failed.";
  throw new Error(`Staking data has not synchronized through block ${minimumBlock}: ${details}`);
}

export function shouldAcceptStakingSnapshot(
  candidateBlock: bigint,
  acceptedBlock: bigint | null,
  minimumBlock: bigint,
  requestGeneration: number,
  currentGeneration: number,
  identityIsCurrent: boolean,
): boolean {
  return identityIsCurrent &&
    requestGeneration === currentGeneration &&
    candidateBlock >= minimumBlock &&
    (acceptedBlock === null || candidateBlock >= acceptedBlock);
}

export type StakingTransaction = {
  to: Address;
  data: `0x${string}`;
};

export type StakingOperation =
  | { kind: "deposit"; amount: bigint }
  | { kind: "requestWithdrawal"; amount: bigint }
  | { kind: "claim" }
  | { kind: "withdraw"; requestId: bigint };

type StakingCall = StakingOperation | { kind: "approval"; amount: bigint };

export function readStakingAllowance(client: Pick<PublicClient, "readContract">, account: Address, blockNumber: bigint) {
  return client.readContract({ address: TAMM_STAKING_TOKEN, abi: allowanceAbi,
    functionName: "allowance", args: [account, TAMM_STAKING_CONTRACT], blockNumber });
}

export async function waitForStakingAllowance(
  client: Pick<PublicClient, "getBlockNumber" | "readContract">,
  account: Address,
  amount: bigint,
  receiptBlock: bigint,
  isCurrent: () => boolean,
  retryDelays = [250, 500, 1_000, 2_000, 3_000],
) {
  for (let attempt = 0; isCurrent(); attempt++) {
    try {
      const head = await client.getBlockNumber({ cacheTime: 0 });
      if (head >= receiptBlock && await readStakingAllowance(client, account, head) >= amount) return head;
    } catch { /* A different RPC backend can temporarily lag the receipt. */ }
    if (attempt >= retryDelays.length) break;
    await new Promise(resolve => setTimeout(resolve, retryDelays[attempt]));
  }
  throw new Error("The confirmed allowance is not ready.");
}

function encodeStakingCall(call: StakingCall): StakingTransaction {
  if (call.kind === "approval") {
    return { to: TAMM_STAKING_TOKEN, data: encodeFunctionData({ abi: allowanceAbi,
      functionName: "approve", args: [TAMM_STAKING_CONTRACT, call.amount] }) };
  }
  const data = call.kind === "claim" ? encodeFunctionData({ abi: tammStakingAbi, functionName: "claim" })
    : call.kind === "withdraw" ? encodeFunctionData({ abi: tammStakingAbi, functionName: "withdraw", args: [call.requestId] })
    : encodeFunctionData({ abi: tammStakingAbi, functionName: call.kind, args: [call.amount] });
  return { to: TAMM_STAKING_CONTRACT, data };
}

export async function simulateStakingCall(
  client: Pick<PublicClient, "call" | "estimateGas">,
  account: Address,
  call: StakingCall,
  blockNumber: bigint,
) {
  const transaction = encodeStakingCall(call);
  const request = { ...transaction, account, blockNumber };
  const [result, gas] = await Promise.all([client.call(request), client.estimateGas(request)]);
  if (call.kind === "approval" && (!result.data || !decodeFunctionResult({ abi: allowanceAbi,
    functionName: "approve", data: result.data }))) {
    throw new Error("tAMM approval simulation returned false.");
  }
  return { transaction, gas };
}

export function prepareTammApproval(
  amount: bigint,
  authorization: StakingWriteAuthorization,
): StakingTransaction {
  if (amount <= 0n) throw new Error("Invalid tAMM approval amount.");
  assertStakingWriteAuthorization(
    authorization.runtime,
    authorization.sourceUnverifiedAcknowledged,
  );
  return encodeStakingCall({ kind: "approval", amount });
}

export function prepareTammDeposit(
  amount: bigint,
  authorization: StakingWriteAuthorization,
): StakingTransaction {
  if (amount <= 0n) throw new Error("Enter a positive tAMM amount.");
  assertStakingWriteAuthorization(
    authorization.runtime,
    authorization.sourceUnverifiedAcknowledged,
  );
  return encodeStakingCall({ kind: "deposit", amount });
}

export function prepareTammWithdrawalRequest(
  amount: bigint,
  authorization: StakingWriteAuthorization,
): StakingTransaction {
  if (amount <= 0n) throw new Error("Enter a positive tAMM amount.");
  assertStakingWriteAuthorization(
    authorization.runtime,
    authorization.sourceUnverifiedAcknowledged,
  );
  return encodeStakingCall({ kind: "requestWithdrawal", amount });
}

export function prepareTammWithdraw(
  withdrawalId: bigint,
  authorization: StakingWriteAuthorization,
): StakingTransaction {
  if (withdrawalId < 0n) throw new Error("Invalid withdrawal request.");
  assertStakingWriteAuthorization(
    authorization.runtime,
    authorization.sourceUnverifiedAcknowledged,
  );
  return encodeStakingCall({ kind: "withdraw", requestId: withdrawalId });
}

export function prepareTammClaim(authorization: StakingWriteAuthorization): StakingTransaction {
  assertStakingWriteAuthorization(
    authorization.runtime,
    authorization.sourceUnverifiedAcknowledged,
  );
  return encodeStakingCall({ kind: "claim" });
}
