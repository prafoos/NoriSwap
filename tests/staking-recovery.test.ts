import test from "node:test";
import assert from "node:assert/strict";
import {
  encodeAbiParameters,
  encodeEventTopics,
  decodeFunctionData,
  parseAbi,
} from "viem";
import type { PublicClient } from "viem";
import {
  assertConfirmedStakingApproval,
  assertTestnetStakingRuntime,
  exactStakingApprovalAmount,
  isWalletRequestRejected,
  isWithdrawalReady,
  prepareTammApproval,
  prepareTammDeposit,
  prepareTammWithdraw,
  prepareTammWithdrawalRequest,
  readStakingPosition,
  readFreshStakingSnapshot,
  simulateStakingCall,
  recoverNewWithdrawalRequestId,
  remainingWithdrawalCooldown,
  STAKING_EIP1967_SLOTS,
  STAKING_RUNTIME_BYTE_LENGTH,
  STAKING_RUNTIME_HASH,
  STAKING_RUNTIME_TRUST_LEVEL,
  STAKING_SOURCE_VERIFIED,
  TAMM_STAKING_CONTRACT,
  TAMM_STAKING_TOKEN,
  sumConfirmedTammTransfers,
  shouldAcceptStakingSnapshot,
  verifyStakingRuntime,
  waitForStakingReceipt,
  waitForStakingAllowance,
} from "../src/lib/ammoraStaking.ts";

const account = "0x0000000000000000000000000000000000000001";
const active = 102830000n;
const preview = {
  active, periodEnd: 200n, effectiveAprBpsX18: 516512690848974033893n,
  dailyRewardX18: 14551506849315068467200n,
};
const zeroSlot = `0x${"0".repeat(64)}` as `0x${string}`;
const pinnedRuntime = {
  chainId: 91342,
  stakingAddress: TAMM_STAKING_CONTRACT,
  tokenAddress: TAMM_STAKING_TOKEN,
  runtimeHash: STAKING_RUNTIME_HASH,
  runtimeBytes: STAKING_RUNTIME_BYTE_LENGTH,
  implementationSlot: zeroSlot,
  beaconSlot: zeroSlot,
  adminSlot: zeroSlot,
};
const authorization = {
  runtime: {
    ...pinnedRuntime,
    trustLevel: STAKING_RUNTIME_TRUST_LEVEL,
    blockNumber: 42n,
  },
  sourceUnverifiedAcknowledged: true,
};

function client(overrides: Record<string, unknown> = {}) {
  const values: Record<string, unknown> = {
    token: TAMM_STAKING_TOKEN, decimals: 6, accounts: [active, 0n, 0n, 0n, 0n, 0n],
    preview, claimable: 0n, depositsPaused: true, pendingWithdrawalIds: [0n],
    withdrawals: [1000000n, 100n], ...overrides,
  };
  return {
    getChainId: async () => 91342,
    getBlock: async () => ({ number: 42n, timestamp: 100n }),
    getBytecode: async () => "0x01",
    readContract: async (call: { address: string; blockNumber: bigint; functionName: string; args?: unknown[] }) => {
      assert.equal(call.blockNumber, 42n);
      assert.equal(call.address, call.functionName === "decimals" ? TAMM_STAKING_TOKEN : TAMM_STAKING_CONTRACT);
      if (call.functionName === "preview") assert.deepEqual(call.args, [account, active]);
      if (call.functionName === "withdrawals") assert.deepEqual(call.args, [account, 0n]);
      const value = values[call.functionName];
      if (value instanceof Error) throw value;
      return value;
    },
  } as unknown as PublicClient;
}

test("snapshot previews current active stake and converts the published fixed-point units", async () => {
  const position = await readStakingPosition(client(), account);
  assert.deepEqual(position.preview, { aprPercent: "5.1651", dailyTamm: "0.014551" });
  assert.equal(position.pendingRewards, 0n);
  assert.equal(position.depositsPaused, true);
  assert.deepEqual(position.requests, [{
    id: 0n, amount: 1000000n, unlockAt: position.timestamp, requestedAt: null,
  }]);
  assert.equal(STAKING_SOURCE_VERIFIED, false);
});

test("unavailable request detail differs from a confirmed empty list", async () => {
  const failed = await readStakingPosition(client({ withdrawals: Error("RPC unavailable") }), account);
  assert.equal(failed.requests, null);
  assert.deepEqual((await readStakingPosition(client({ pendingWithdrawalIds: [] }), account)).requests, []);
  assert.equal(failed.activeStake, active);
});

test("preview mismatch or expired period suppresses estimates independently of confirmed rewards", async () => {
  for (const invalid of [{ ...preview, active: 1n }, { ...preview, periodEnd: 100n }, Error("revert")]) {
    const position = await readStakingPosition(client({ preview: invalid, claimable: 7n }), account);
    assert.equal(position.preview, null);
    assert.equal(position.pendingRewards, 7n);
  }
});

test("unavailable stake or pause state leaves confirmed claims and requests readable", async () => {
  const position = await readStakingPosition(client({ accounts: Error("timeout"), depositsPaused: Error("timeout") }), account);
  assert.equal(position.activeStake, null);
  assert.equal(position.depositsPaused, null);
  assert.equal(position.preview, null);
  assert.equal(position.pendingRewards, 0n);
  assert.equal(position.requests?.length, 1);
});

test("a different token or precision rejects the legacy snapshot", async () => {
  await assert.rejects(readStakingPosition(client({ decimals: 18 }), account), /precision/);
  await assert.rejects(readStakingPosition(client({ token: account }), account), /Unexpected staking token/);
});

test("runtime fingerprint evidence authorizes only the pinned GIWA deployment", () => {
  assert.doesNotThrow(() => assertTestnetStakingRuntime(pinnedRuntime));
  assert.throws(
    () => assertTestnetStakingRuntime({ ...pinnedRuntime, chainId: 1 }),
    /only on GIWA Sepolia/,
  );
  assert.throws(
    () => assertTestnetStakingRuntime({ ...pinnedRuntime, stakingAddress: account }),
    /Unexpected staking target/,
  );
  assert.throws(
    () => assertTestnetStakingRuntime({ ...pinnedRuntime, tokenAddress: account }),
    /Unexpected staking token/,
  );
  assert.throws(
    () => assertTestnetStakingRuntime({ ...pinnedRuntime, runtimeBytes: 1 }),
    /byte length/,
  );
  assert.throws(
    () => assertTestnetStakingRuntime({ ...pinnedRuntime, runtimeHash: "0x1234" }),
    /runtime hash/,
  );
  assert.throws(
    () => assertTestnetStakingRuntime({
      ...pinnedRuntime,
      implementationSlot: `0x${"0".repeat(63)}1`,
    }),
    /Unexpected EIP-1967/,
  );
  assert.equal(STAKING_EIP1967_SLOTS.implementation.length, 66);
});

test("runtime verifier rejects code drift and validates the expected token at a pinned block", async () => {
  const fake = {
    getChainId: async () => 91342,
    getBlockNumber: async () => 42n,
    readContract: async (call: { address: string; functionName: string }) =>
      call.functionName === "token" ? TAMM_STAKING_TOKEN : 6,
    getBytecode: async () => "0x01",
    getStorageAt: async () => zeroSlot,
  } as unknown as PublicClient;
  await assert.rejects(verifyStakingRuntime(fake), /byte length/);
});

test("exact approval and supported staking calls target only the pinned token and contract", () => {
  const approval = prepareTammApproval(1_000n, authorization);
  const deposit = prepareTammDeposit(1_000n, authorization);
  const withdrawalRequest = prepareTammWithdrawalRequest(2_000n, authorization);
  const withdrawal = prepareTammWithdraw(7n, authorization);
  assert.equal(approval.to, TAMM_STAKING_TOKEN);
  assert.equal(deposit.to, TAMM_STAKING_CONTRACT);
  assert.equal(withdrawalRequest.to, TAMM_STAKING_CONTRACT);
  assert.equal(withdrawal.to, TAMM_STAKING_CONTRACT);
  const approvalEventAbi = parseAbi([
    "function approve(address spender,uint256 amount) returns (bool)",
  ]);
  const stakingTestAbi = parseAbi([
    "function requestWithdrawal(uint256 amount) returns (uint256)",
  ]);
  const approvalCall = decodeFunctionData({ abi: approvalEventAbi, data: approval.data });
  assert.deepEqual(
    approvalCall.args,
    [TAMM_STAKING_CONTRACT, 1_000n],
  );
  assert.deepEqual(
    decodeFunctionData({ abi: stakingTestAbi, data: withdrawalRequest.data }),
    { functionName: "requestWithdrawal", args: [2_000n] },
  );
  assert.throws(
    () => prepareTammApproval(1n, { ...authorization, sourceUnverifiedAcknowledged: false }),
    /Acknowledge/,
  );
});

test("receipt reconciliation counts only matching tAMM transfer logs", () => {
  const transferAbi = parseAbi([
    "event Transfer(address indexed from,address indexed to,uint256 value)",
  ]);
  const topics = encodeEventTopics({
    abi: transferAbi,
    eventName: "Transfer",
    args: { from: account, to: TAMM_STAKING_CONTRACT },
  }).filter((topic): topic is `0x${string}` => typeof topic === "string");
  const data = encodeAbiParameters([{ type: "uint256" }], [1_000n]);
  const logs = [{
    address: TAMM_STAKING_TOKEN,
    topics,
    data,
  }];
  assert.equal(sumConfirmedTammTransfers(logs, account, TAMM_STAKING_CONTRACT), 1_000n);
  assert.equal(sumConfirmedTammTransfers(logs, null, account), 0n);
  const rewardTopics = encodeEventTopics({
    abi: transferAbi,
    eventName: "Transfer",
    args: { from: TAMM_STAKING_CONTRACT, to: account },
  }).filter((topic): topic is `0x${string}` => typeof topic === "string");
  assert.equal(
    sumConfirmedTammTransfers([{
      address: TAMM_STAKING_TOKEN,
      topics: rewardTopics,
      data,
    }], TAMM_STAKING_CONTRACT, account),
    1_000n,
  );
  assert.equal(
    sumConfirmedTammTransfers([{
      address: TAMM_STAKING_TOKEN,
      topics: rewardTopics.map((topic, index) => index === 1
        ? `0x${"0".repeat(24)}${account.slice(2)}` as `0x${string}`
        : topic),
      data,
    }], TAMM_STAKING_CONTRACT, account),
    0n,
  );
  assert.equal(
    sumConfirmedTammTransfers([{ ...logs[0], address: account }], account, TAMM_STAKING_CONTRACT),
    0n,
  );
});

test("withdrawal readiness follows the getter unlock timestamp, not a local cooldown", () => {
  const unlockAt = 1_000n;
  assert.equal(isWithdrawalReady(unlockAt, 999n), false);
  assert.equal(remainingWithdrawalCooldown(unlockAt, 999n), 1n);
  assert.equal(isWithdrawalReady(unlockAt, 1_000n), true);
  assert.equal(remainingWithdrawalCooldown(unlockAt, 1_001n), 0n);
  assert.throws(() => isWithdrawalReady(-1n, 1n), /Invalid withdrawal timestamp/);
});

test("new withdrawal request IDs come only from a unique post-transaction state difference", () => {
  assert.equal(recoverNewWithdrawalRequestId([1n, 2n], [1n, 2n, 7n]), 7n);
  assert.throws(
    () => recoverNewWithdrawalRequestId([1n], [1n]),
    /Could not uniquely reconcile/,
  );
  assert.throws(
    () => recoverNewWithdrawalRequestId([], [1n, 2n]),
    /Could not uniquely reconcile/,
  );
});

function snapshotClient({
  heads,
  allowance = 0n,
  onRead,
}: {
  heads: bigint[];
  allowance?: bigint;
  onRead?: (call: { address: string; functionName: string; blockNumber?: bigint }) => void;
}) {
  const stakingAbiResult = {
    active,
    periodEnd: 200n,
    effectiveAprBpsX18: preview.effectiveAprBpsX18,
    dailyRewardX18: preview.dailyRewardX18,
  };
  return {
    getChainId: async () => 91342,
    getBlockNumber: async () => heads.shift() ?? 10n,
    getBlock: async ({ blockNumber }: { blockNumber: bigint }) => ({
      number: blockNumber,
      timestamp: 100n,
    }),
    getBalance: async ({ blockNumber }: { blockNumber: bigint }) => {
      assert.ok(blockNumber >= 0n);
      return 2_000_000_000_000_000n;
    },
    getBytecode: async () => "0x01",
    readContract: async (call: {
      address: string;
      functionName: string;
      blockNumber?: bigint;
    }) => {
      onRead?.(call);
      if (call.functionName === "token") return TAMM_STAKING_TOKEN;
      if (call.functionName === "decimals") return 6;
      if (call.functionName === "balanceOf") return 1_749n;
      if (call.functionName === "allowance") return allowance;
      if (call.functionName === "accounts") return [active, 0n, 0n, 0n, 0n, 0n];
      if (call.functionName === "preview") return stakingAbiResult;
      if (call.functionName === "pendingWithdrawalIds") return [];
      if (call.functionName === "claimable") return 2_252n;
      if (call.functionName === "depositsPaused") return false;
      throw new Error(`Unexpected read ${call.functionName}`);
    },
  } as unknown as PublicClient;
}

test("receipt-aware staking snapshots retry behind-head reads and pin every account read to one block", async () => {
  const readBlocks: bigint[] = [];
  const client = snapshotClient({
    heads: [43194425n, 43194426n, 43194426n],
    allowance: 583n,
    onRead: call => {
      if (call.blockNumber !== undefined) readBlocks.push(call.blockNumber);
    },
  });
  const delays: number[] = [];
  const snapshot = await readFreshStakingSnapshot(client, account, {
    minimumBlock: 43194426n,
    attempts: 3,
    retryDelaysMs: [17, 29],
    sleep: async delay => { delays.push(delay); },
  });
  assert.equal(snapshot.blockNumber, 43194426n);
  assert.equal(snapshot.allowance, 583n);
  assert.equal(snapshot.walletBalance, 1_749n);
  assert.equal(snapshot.position.activeStake, active);
  assert.equal(snapshot.position.pendingRewards, 2_252n);
  assert.ok(readBlocks.length > 0);
  assert.ok(readBlocks.every(block => block === snapshot.blockNumber));
  assert.deepEqual(delays, [17]);
});

test("receipt-bound head reads bypass the client cache", async () => {
  const client = snapshotClient({ heads: [43289538n, 43289539n, 43289539n], allowance: 583n });
  const original = client.getBlockNumber;
  const options: unknown[] = [];
  client.getBlockNumber = (async (args: unknown) => {
    options.push(args);
    return original();
  }) as typeof client.getBlockNumber;
  const snapshot = await readFreshStakingSnapshot(client, account, {
    minimumBlock: 43289539n, attempts: 3, retryDelaysMs: [1], sleep: async () => {},
  });
  assert.equal(snapshot.blockNumber, 43289539n);
  assert.ok(options.every(option => (option as { cacheTime?: number }).cacheTime === 0));
});

test("receipt-bound refresh preserves balances and rewards when withdrawals are unavailable", async () => {
  const client = snapshotClient({ heads: [9n, 10n, 10n], onRead: ({ functionName }) => {
    if (functionName === "pendingWithdrawalIds") throw new Error("Unavailable withdrawal getter");
  } });
  const snapshot = await readFreshStakingSnapshot(client, account, {
    minimumBlock: 10n, allowPartial: true, retryDelaysMs: [0],
  });
  assert.equal(snapshot.position.requests, null);
  assert.equal(snapshot.position.pendingRewards, 2_252n);
  assert.equal(snapshot.position.activeStake, active);
  assert.equal(snapshot.walletBalance, 1_749n);
});

test("receipt-bound staking position publishes while wallet balance is still pending", async () => {
  const client = snapshotClient({ heads: [9n, 10n, 10n] });
  const wallet = Promise.withResolvers<bigint>();
  const rewards = Promise.withResolvers<bigint | null>();
  client.getBalance = () => wallet.promise;
  const blocks: bigint[] = [];
  const snapshot = readFreshStakingSnapshot(client, account, {
    minimumBlock: 10n, allowPartial: true, retryDelaysMs: [0],
    onPosition(position) {
      blocks.push(position.blockNumber);
      rewards.resolve(position.pendingRewards);
    },
  });
  assert.equal(await rewards.promise, 2_252n);
  assert.deepEqual(blocks, [10n]);
  wallet.resolve(300n);
  assert.equal((await snapshot).nativeBalance, 300n);
});

test("claim preflight estimates and simulates the same encoded request returned for the wallet", async () => {
  const requests: unknown[] = [];
  const client = {
    call: async (request: unknown) => { requests.push(request); return {}; },
    estimateGas: async (request: unknown) => { requests.push(request); return 128_752n; },
  } as Pick<PublicClient, "call" | "estimateGas">;
  const result = await simulateStakingCall(client, account, { kind: "claim" }, 10n);
  assert.deepEqual(result, { transaction: { to: TAMM_STAKING_CONTRACT, data: "0x4e71d92d" }, gas: 128_752n });
  assert.deepEqual(requests, Array(2).fill({ ...result.transaction, account, blockNumber: 10n }));
});

test("approval continuation waits for the receipt block and full allowance", async () => {
  const heads = [9n, 10n, 11n];
  const readBlocks: bigint[] = [];
  const client = {
    getBlockNumber: async ({ cacheTime }: { cacheTime: number }) => {
      assert.equal(cacheTime, 0);
      return heads.shift()!;
    },
    readContract: async ({ blockNumber }: { blockNumber: bigint }) => {
      readBlocks.push(blockNumber);
      return blockNumber === 10n ? 4n : 5n;
    },
  } as unknown as Pick<PublicClient, "getBlockNumber" | "readContract">;
  assert.equal(await waitForStakingAllowance(client, account, 5n, 10n, () => true, [0, 0]), 11n);
  assert.deepEqual(readBlocks, [10n, 11n]);
});

test("a successful approval receipt with an RPC-stale allowance is surfaced as a real discrepancy", async () => {
  const transferAbi = parseAbi([
    "event Approval(address indexed owner,address indexed spender,uint256 value)",
  ]);
  const hash = `0x${"a".repeat(64)}` as `0x${string}`;
  const topics = encodeEventTopics({
    abi: transferAbi,
    eventName: "Approval",
    args: { owner: account, spender: TAMM_STAKING_CONTRACT },
  }).filter((topic): topic is `0x${string}` => typeof topic === "string");
  const receipt = {
    transactionHash: hash,
    blockNumber: 43194426n,
    status: "success" as const,
    logs: [{
      address: TAMM_STAKING_TOKEN,
      topics,
      data: encodeAbiParameters([{ type: "uint256" }], [583n]),
    }],
  };
  assert.equal(
    assertConfirmedStakingApproval(hash, receipt, account, TAMM_STAKING_CONTRACT, 583n),
    43194426n,
  );
  const staleSnapshot = await readFreshStakingSnapshot(
    snapshotClient({ heads: [43194426n, 43194426n], allowance: 0n }),
    account,
    { minimumBlock: receipt.blockNumber, attempts: 1 },
  );
  assert.equal(staleSnapshot.blockNumber, receipt.blockNumber);
  assert.equal(exactStakingApprovalAmount(staleSnapshot.allowance, 583n), 583n);
  assert.equal(exactStakingApprovalAmount(583n, 583n), null);
});

test("receipt-aware snapshot retry count is bounded and retains the receipt height requirement", async () => {
  let headCalls = 0;
  const staleClient = snapshotClient({
    heads: [8n, 8n],
    onRead: () => { throw new Error("Should not read state below receipt height"); },
  });
  const countedClient = {
    ...staleClient,
    getBlockNumber: async () => {
      headCalls += 1;
      return 8n;
    },
  } as PublicClient;
  await assert.rejects(
    readFreshStakingSnapshot(countedClient, account, {
      minimumBlock: 9n,
      attempts: 2,
      retryDelaysMs: [0],
    }),
    /not synchronized through block 9.*behind required receipt block 9/,
  );
  assert.equal(headCalls, 2);
});

test("stale asynchronous snapshots cannot replace newer blocks, generations, accounts or chains", () => {
  assert.equal(shouldAcceptStakingSnapshot(20n, 19n, 18n, 2, 2, true), true);
  assert.equal(shouldAcceptStakingSnapshot(19n, 20n, 18n, 1, 2, true), false);
  assert.equal(shouldAcceptStakingSnapshot(17n, 16n, 18n, 2, 2, true), false);
  assert.equal(shouldAcceptStakingSnapshot(20n, 19n, 18n, 2, 2, false), false);
});

test("receipt waiter tracks repriced hashes and wallet cancellation is distinguished", async () => {
  const originalHash = `0x${"a".repeat(64)}` as `0x${string}`;
  const replacementHash = `0x${"b".repeat(64)}` as `0x${string}`;
  const replacementReceipt = {
    transactionHash: replacementHash,
    blockNumber: 12n,
    status: "success" as const,
    logs: [],
  };
  const client = {
    waitForTransactionReceipt: async ({ onReplaced }: {
      onReplaced: (replacement: {
        reason: "repriced";
        transaction: { hash: `0x${string}` };
      }) => void;
    }) => {
      onReplaced({ reason: "repriced", transaction: { hash: replacementHash } });
      return replacementReceipt;
    },
  } as unknown as Pick<PublicClient, "waitForTransactionReceipt">;
  const result = await waitForStakingReceipt(client, originalHash, 1_000);
  assert.equal(result.transactionHash, replacementHash);
  assert.equal(result.replacementReason, "repriced");
  assert.equal(result.receipt.transactionHash, replacementHash);
  assert.equal(isWalletRequestRejected({ code: 4001 }), true);
  assert.equal(isWalletRequestRejected({
    name: "ConnectorError",
    cause: { name: "UserRejectedRequestError" },
  }), true);
  assert.equal(isWalletRequestRejected(new Error("network unavailable")), false);
});
