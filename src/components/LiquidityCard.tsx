"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  LoaderCircle,
  Plus,
  RefreshCw,
} from "lucide-react";
import {
  ALMMClient,
  ALMMFactoryClient,
  ALMMStrategy,
  DammV2Client,
  getALMMStrategyLiquidityWeights,
  giwaSepoliaAutoRouteDeployment,
  giwaSepoliaAutoRoutePoolProfiles,
  type AmmoraAmmPoolMetrics,
  type AmmoraAmmUserPosition,
  type AmmoraPoolMetrics,
  type AmmoraTransaction,
} from "@ammora-protocol/sdk";
import {
  formatUnits,
  getAddress,
  isAddress,
  parseUnits,
  type Address,
  type PublicClient,
} from "viem";
import { useAccount, usePublicClient, useWalletClient } from "wagmi";
import {
  asAddress,
  GIWA_CHAIN_ID,
  GIWA_EXPLORER_URL,
  giwaSepolia,
} from "@/lib/chain";
import { publicClient as fallbackPublicClient } from "@/lib/web3";
import {
  fetchAmmoraData,
  readTokenDecimals,
  shortAddress,
  tokenLabel,
  WRAPPED_NATIVE_ADDRESS,
  assertAmmoraWriteAllowed,
  assertAmmoraStaticTarget,
  type AmmoraPoolOption,
} from "@/lib/ammora";
import { erc20Abi, TAMM_ADDRESS, TOKEN_CONFIGS } from "@/lib/tokens";
const ERC20_ABI = [
  {
    type: "function",
    name: "allowance",
    stateMutability: "view",
    inputs: [
      { name: "owner", type: "address" },
      { name: "spender", type: "address" },
    ],
    outputs: [{ type: "uint256" }],
  },
  {
    type: "function",
    name: "approve",
    stateMutability: "nonpayable",
    inputs: [
      { name: "spender", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [{ type: "bool" }],
  },
] as const;
type Props = {
  pools: AmmoraAmmPoolMetrics[];
  almmPools: AmmoraPoolMetrics[];
  rpcPools: AmmoraPoolOption[];
  onConnect: () => void;
  onToast: (message: string, kind?: "success" | "error") => void;
};
type LocalALMMPosition = {
  tokenId: string;
  poolAddress: Address;
  lowerBinId: number;
  upperBinId: number;
  baseToken: Address;
  quoteToken: Address;
};
type LiquidityPool = Pick<
  AmmoraAmmPoolMetrics,
  "poolAddress" | "baseToken" | "quoteToken" | "poolType"
>;
type ALMMPool = Pick<
  AmmoraPoolMetrics,
  "poolAddress" | "baseToken" | "quoteToken" | "binStepBps" | "activeId"
>;

function poolKind(position: AmmoraAmmUserPosition): "concentrated" | "compounding" | null {
  const type = position.poolType?.toUpperCase() ?? "";
  if (type.includes("COMPOUND")) return "compounding";
  if (type.includes("CONCENTRATED")) return "concentrated";
  return null;
}

function almmClientFor(
  poolAddress: Address,
  client: PublicClient = fallbackPublicClient,
) {
  const contracts = giwaSepoliaAutoRouteDeployment.contracts.liquidityMarketMaker;
  return new ALMMClient(
    client,
    poolAddress,
    contracts.positionManager,
    contracts.binLens,
  );
}

function clientFor(
  position: AmmoraAmmUserPosition,
  client: PublicClient = fallbackPublicClient,
) {
  const kind = poolKind(position);
  if (!kind) throw new Error("This position type is not supported by this liquidity action.");
  const factory =
    kind === "compounding"
      ? giwaSepoliaAutoRouteDeployment.contracts.launch.compoundingFactory
      : giwaSepoliaAutoRouteDeployment.contracts.launch.concentratedFactory;
  return new DammV2Client(
    client,
    position.poolAddress,
    kind,
    factory,
    position.managerAddress,
    { factoryProfiles: giwaSepoliaAutoRoutePoolProfiles },
  );
}

function kindForPool(pool: Pick<AmmoraAmmPoolMetrics, "poolType">): "concentrated" | "compounding" | null {
  if (pool.poolType === "ARLORA_CONCENTRATED_V3") return "concentrated";
  if (pool.poolType === "ARLORA_COMPOUNDING_V3" || pool.poolType === "ARL_COMPOUNDING") {
    return "compounding";
  }
  return null;
}

function clientForPool(
  pool: Pick<AmmoraAmmPoolMetrics, "poolAddress" | "poolType">,
  client: PublicClient = fallbackPublicClient,
) {
  const kind = kindForPool(pool);
  if (!kind) throw new Error("This pool type is not supported for liquidity deposits.");
  const factory =
    kind === "compounding"
      ? giwaSepoliaAutoRouteDeployment.contracts.launch.compoundingFactory
      : giwaSepoliaAutoRouteDeployment.contracts.launch.concentratedFactory;
  return new DammV2Client(
    client,
    pool.poolAddress,
    kind,
    factory,
    giwaSepoliaAutoRouteDeployment.contracts.launch.concentratedPositionManager,
    { factoryProfiles: giwaSepoliaAutoRoutePoolProfiles },
  );
}

function errorText(error: unknown) {
  const code = (error as { code?: number }).code;
  if (code === 4001 || code === 49) return "Request rejected in wallet.";
  return error instanceof Error ? error.message : "The request failed.";
}

function formatBpsPercent(bps: bigint) {
  const whole = bps / 100n;
  const fraction = (bps % 100n).toString().padStart(2, "0");
  return `${whole.toString()}.${fraction}%`;
}

export function LiquidityCard({ pools, almmPools, rpcPools, onConnect, onToast }: Props) {
  const { address: account, chainId } = useAccount();
  const { data: walletClient } = useWalletClient({ chainId: GIWA_CHAIN_ID });
  const publicClient: PublicClient =
    usePublicClient({ chainId: GIWA_CHAIN_ID }) ?? fallbackPublicClient;
  const [positions, setPositions] = useState<AmmoraAmmUserPosition[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [mode, setMode] = useState<"add" | "remove">("add");
  const [addTarget, setAddTarget] = useState<"position" | "pool" | "almm" | "almm-position">("pool");
  const [addPoolAddress, setAddPoolAddress] = useState("");
  const [manualDammPoolAddress, setManualDammPoolAddress] = useState("");
  const [manualDammPoolType, setManualDammPoolType] = useState<"concentrated" | "compounding">("concentrated");
  const [manualDammPool, setManualDammPool] = useState<LiquidityPool>();
  const [manualALMMPoolAddress, setManualALMMPoolAddress] = useState("");
  const [manualALMMPool, setManualALMMPool] = useState<ALMMPool>();
  const [pairBaseToken, setPairBaseToken] = useState<string>(WRAPPED_NATIVE_ADDRESS);
  const [pairQuoteToken, setPairQuoteToken] = useState<string>(TAMM_ADDRESS);
  const [customPairToken, setCustomPairToken] = useState("");
  const [customPairTokens, setCustomPairTokens] = useState<Address[]>([]);
  const [almmPositions, setAlmmPositions] = useState<LocalALMMPosition[]>([]);
  const [selectedALMMId, setSelectedALMMId] = useState("");
  const [almmPoolAddress, setAlmmPoolAddress] = useState("");
  const [binWidth, setBinWidth] = useState(10);
  const [strategy, setStrategy] = useState<ALMMStrategy>(ALMMStrategy.Spot);
  const [baseAmount, setBaseAmount] = useState("");
  const [quoteAmount, setQuoteAmount] = useState("");
  const [baseTokenBalance, setBaseTokenBalance] = useState<bigint | null>(null);
  const [quoteTokenBalance, setQuoteTokenBalance] = useState<bigint | null>(null);
  const [nativeBalance, setNativeBalance] = useState<bigint | null>(null);
  const [baseTokenDecimals, setBaseTokenDecimals] = useState(18);
  const [quoteTokenDecimals, setQuoteTokenDecimals] = useState(18);
  const [balanceError, setBalanceError] = useState("");
  const balanceGeneration = useRef(0);
  const [poolSharePreview, setPoolSharePreview] = useState("");
  const [poolShareLoading, setPoolShareLoading] = useState(false);
  const [poolSharePreviewError, setPoolSharePreviewError] = useState("");
  const [percent, setPercent] = useState(25);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [positionDiscoveryError, setPositionDiscoveryError] = useState("");
  const pairTokenChoices = useMemo(() => Array.from(new Map(
    [
      ...TOKEN_CONFIGS.filter((token) => !token.isNative).map((token) => token.address),
      ...pools.flatMap((pool) => [pool.baseToken, pool.quoteToken]),
      ...almmPools.flatMap((pool) => [pool.baseToken, pool.quoteToken]),
      ...rpcPools.flatMap((pool) => [pool.baseToken, pool.quoteToken]),
      ...customPairTokens,
    ].map((address) => [address.toLowerCase(), getAddress(address)]),
  ).values()), [almmPools, customPairTokens, pools, rpcPools]);
  const selectedPosition = positions.find(
    (position) => `${position.poolAddress}:${position.tokenId}` === selectedId,
  );
  const supportedPools = useMemo(() => {
    const indexed = pools.filter((pool) => kindForPool(pool) !== null);
    return manualDammPool &&
      !indexed.some((pool) => pool.poolAddress.toLowerCase() === manualDammPool.poolAddress.toLowerCase())
      ? [...indexed, manualDammPool]
      : indexed;
  }, [manualDammPool, pools]);
  const selectedAddPool = supportedPools.find((pool) => pool.poolAddress === addPoolAddress);
  const availableALMMPools = useMemo(() => {
    if (
      manualALMMPool &&
      !almmPools.some((pool) => pool.poolAddress.toLowerCase() === manualALMMPool.poolAddress.toLowerCase())
    ) {
      return [...almmPools, manualALMMPool];
    }
    return almmPools;
  }, [almmPools, manualALMMPool]);
  const selectedALMMPool = availableALMMPools.find((pool) => pool.poolAddress === almmPoolAddress);
  const selectedALMMPosition = almmPositions.find(
    (position) => `${position.poolAddress}:${position.tokenId}` === selectedALMMId,
  );
  const depositBaseToken =
    addTarget === "pool" ? selectedAddPool?.baseToken
      : addTarget === "almm" ? selectedALMMPool?.baseToken
        : addTarget === "almm-position" ? selectedALMMPosition?.baseToken
          : selectedPosition?.baseToken;
  const depositQuoteToken =
    addTarget === "pool" ? selectedAddPool?.quoteToken
      : addTarget === "almm" ? selectedALMMPool?.quoteToken
        : addTarget === "almm-position" ? selectedALMMPosition?.quoteToken
          : selectedPosition?.quoteToken;
  const balanceBaseToken = mode === "remove"
    ? selectedPosition?.baseToken
    : depositBaseToken;
  const balanceQuoteToken = mode === "remove"
    ? selectedPosition?.quoteToken
    : depositQuoteToken;

  const refreshTokenBalances = useCallback(async () => {
    const requestId = ++balanceGeneration.current;
    if (!account) {
      setNativeBalance(null);
      setBaseTokenBalance(null);
      setQuoteTokenBalance(null);
      setBalanceError("");
      return;
    }
    setBalanceError("");
    try {
      const [nextNativeBalance, nextBaseBalance, nextQuoteBalance, baseDecimals, quoteDecimals] =
        await Promise.all([
          publicClient.getBalance({ address: account }),
          balanceBaseToken
            ? publicClient.readContract({
                address: balanceBaseToken,
                abi: erc20Abi,
                functionName: "balanceOf",
                args: [account],
              })
            : Promise.resolve(null),
          balanceQuoteToken
            ? publicClient.readContract({
                address: balanceQuoteToken,
                abi: erc20Abi,
                functionName: "balanceOf",
                args: [account],
              })
            : Promise.resolve(null),
          balanceBaseToken ? readTokenDecimals(balanceBaseToken, publicClient) : Promise.resolve(null),
          balanceQuoteToken ? readTokenDecimals(balanceQuoteToken, publicClient) : Promise.resolve(null),
        ]);
      if (requestId !== balanceGeneration.current) return;
      setNativeBalance(nextNativeBalance);
      setBaseTokenBalance(nextBaseBalance);
      setQuoteTokenBalance(nextQuoteBalance);
      if (baseDecimals !== null) setBaseTokenDecimals(baseDecimals);
      if (quoteDecimals !== null) setQuoteTokenDecimals(quoteDecimals);
    } catch (caught) {
      if (requestId !== balanceGeneration.current) return;
      setNativeBalance(null);
      setBaseTokenBalance(null);
      setQuoteTokenBalance(null);
      setBalanceError(caught instanceof Error ? caught.message : "Balance reads failed.");
    }
  }, [account, balanceBaseToken, balanceQuoteToken, publicClient]);

  useEffect(() => {
    void refreshTokenBalances();
  }, [refreshTokenBalances]);
  const activePositions = useMemo(
    () => positions.filter((position) => position.status === "OPEN"),
    [positions],
  );

  useEffect(() => {
    if (
      pairQuoteToken &&
      pairTokenChoices.some((address) => address.toLowerCase() === pairQuoteToken.toLowerCase())
    ) return;
    setPairQuoteToken(
      pairTokenChoices.find(
        (address) => address.toLowerCase() !== WRAPPED_NATIVE_ADDRESS.toLowerCase(),
      ) ?? "",
    );
  }, [pairQuoteToken, pairTokenChoices]);

  useEffect(() => {
    if (!pairTokenChoices.some((address) => address.toLowerCase() === pairBaseToken.toLowerCase())) {
      setPairBaseToken(WRAPPED_NATIVE_ADDRESS);
    }
  }, [pairBaseToken, pairTokenChoices]);

  useEffect(() => {
    if (!supportedPools.length) {
      setAddPoolAddress("");
      return;
    }
    if (!supportedPools.some((pool) => pool.poolAddress === addPoolAddress)) {
      setAddPoolAddress(supportedPools[0].poolAddress);
    }
  }, [supportedPools, addPoolAddress]);

  useEffect(() => {
    if (!availableALMMPools.length) {
      setAlmmPoolAddress("");
      return;
    }
    if (!availableALMMPools.some((pool) => pool.poolAddress === almmPoolAddress)) {
      setAlmmPoolAddress(availableALMMPools[0].poolAddress);
    }
  }, [availableALMMPools, almmPoolAddress]);

  useEffect(() => {
    setPositions([]);
    setSelectedId("");
    setAlmmPositions([]);
    setSelectedALMMId("");
  }, [account]);

  useEffect(() => {
    let cancelled = false;
    setPoolSharePreview("");
    setPoolSharePreviewError("");
    if (
      mode !== "add" ||
      addTarget !== "pool" ||
      !selectedAddPool ||
      !account ||
      chainId !== 91_342 ||
      !baseAmount.trim() ||
      !quoteAmount.trim()
    ) {
      setPoolShareLoading(false);
      return;
    }
    const timer = window.setTimeout(async () => {
      setPoolShareLoading(true);
      try {
        const [baseDecimals, quoteDecimals] = await Promise.all([
          readTokenDecimals(selectedAddPool.baseToken, publicClient),
          readTokenDecimals(selectedAddPool.quoteToken, publicClient),
        ]);
        const maximumBaseAmount = parseUnits(baseAmount, baseDecimals);
        const maximumQuoteAmount = parseUnits(quoteAmount, quoteDecimals);
        if (maximumBaseAmount <= 0n || maximumQuoteAmount <= 0n) return;
        const client = clientForPool(selectedAddPool, publicClient);
        const [plan, poolState] = await Promise.all([
          client.planAddLiquidity({
            maximumBaseAmount,
            maximumQuoteAmount,
            slippageBps: 50,
            recipient: account,
            deadline: BigInt(Math.floor(Date.now() / 1000) + 1_200),
          }),
          client.getPoolState(),
        ]);
        if (cancelled) return;
        const totalLiquidity = poolState.totalLiquidity + plan.quote.liquidity;
        if (totalLiquidity > 0n) {
          setPoolSharePreview(formatBpsPercent((plan.quote.liquidity * 10_000n) / totalLiquidity));
        }
      } catch {
        if (!cancelled) {
          setPoolSharePreview("");
          setPoolSharePreviewError("Preview unavailable; the transaction will be re-quoted before signing.");
        }
      } finally {
        if (!cancelled) setPoolShareLoading(false);
      }
    }, 500);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [account, addTarget, baseAmount, chainId, mode, publicClient, quoteAmount, selectedAddPool]);

  const loadPositions = useCallback(async (signal?: AbortSignal) => {
    if (!account) {
      setPositions([]);
      setSelectedId("");
      setAlmmPositions([]);
      setSelectedALMMId("");
      setLoading(false);
      setPositionDiscoveryError("");
      return;
    }
    const controller = new AbortController();
    const abortFromParent = () => controller.abort();
    signal?.addEventListener("abort", abortFromParent, { once: true });
    const timeout = window.setTimeout(() => {
      if (!controller.signal.aborted) {
        setPositionDiscoveryError("Position discovery timed out. Retry when the indexer is available.");
        setLoading(false);
        controller.abort();
      }
    }, 45_000);
    setLoading(true);
    setError("");
    setPositionDiscoveryError("");
    try {
      const result = await fetchAmmoraData({
        owner: account,
        scope: "positions",
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      let verifiedALMMPositions: LocalALMMPosition[] = [];
      const warnings: string[] = [];
      if (result.errors.positions) warnings.push(`DAMM positions unavailable: ${result.errors.positions}`);
      if (result.errors.almmPositions) warnings.push(`ALMM positions unavailable: ${result.errors.almmPositions}`);
      try {
        const candidates = result.almmPositions.slice(0, 25);
        let unverifiedCount = 0;
        const verified = await Promise.all(candidates.map(async (candidate) => {
          try {
            const client = almmClientFor(candidate.poolAddress, publicClient);
            const [context, state] = await Promise.all([
              client.getPositionContext(BigInt(candidate.tokenId), account),
              client.getPoolState(),
            ]);
            if (
              context.owner.toLowerCase() !== account.toLowerCase() ||
              context.pool.toLowerCase() !== candidate.poolAddress.toLowerCase() ||
              state.baseToken.toLowerCase() !== candidate.baseToken.toLowerCase() ||
              state.quoteToken.toLowerCase() !== candidate.quoteToken.toLowerCase()
            ) {
              unverifiedCount += 1;
              return null;
            }
            return {
              tokenId: candidate.tokenId,
              poolAddress: candidate.poolAddress,
              lowerBinId: context.lowerBinId,
              upperBinId: context.upperBinId,
              baseToken: state.baseToken,
              quoteToken: state.quoteToken,
            } satisfies LocalALMMPosition;
          } catch {
            unverifiedCount += 1;
            return null;
          }
        }));
        verifiedALMMPositions = verified.filter(
          (position): position is LocalALMMPosition => position !== null,
        );
        if (result.almmPositions.length > candidates.length) {
          warnings.push("Showing the first 25 indexed ALMM positions.");
        }
        if (unverifiedCount > 0) {
          warnings.push("Some indexed ALMM positions could not be verified and were omitted.");
        }
      } catch (caught) {
        if (controller.signal.aborted) return;
        warnings.push(
          caught instanceof Error
            ? `Indexed ALMM positions could not be verified: ${caught.message}`
            : "Indexed ALMM positions could not be verified.",
        );
      }
      if (controller.signal.aborted) return;
      setPositions(result.positions);
      setPositionDiscoveryError(warnings.join(" "));
      setAlmmPositions((current) => {
        const verifiedIds = new Set(
          verifiedALMMPositions.map((position) => `${position.poolAddress}:${position.tokenId}`),
        );
        const recent = current.filter(
          (position) => !verifiedIds.has(`${position.poolAddress}:${position.tokenId}`),
        );
        return [...verifiedALMMPositions, ...recent];
      });
      setSelectedALMMId((current) =>
        verifiedALMMPositions.some((position) => `${position.poolAddress}:${position.tokenId}` === current)
          ? current
          : verifiedALMMPositions[0]
            ? `${verifiedALMMPositions[0].poolAddress}:${verifiedALMMPositions[0].tokenId}`
            : current,
      );
      setSelectedId((current) => {
        const firstOpen = result.positions.find((position) => position.status === "OPEN");
        if (result.positions.some((position) => position.status === "OPEN" && `${position.poolAddress}:${position.tokenId}` === current)) {
          return current;
        }
        return firstOpen ? `${firstOpen.poolAddress}:${firstOpen.tokenId}` : "";
      });
    } catch (caught) {
      if (!controller.signal.aborted) {
        setPositionDiscoveryError(errorText(caught));
        onToast("Could not load liquidity positions.", "error");
      }
    } finally {
      window.clearTimeout(timeout);
      signal?.removeEventListener("abort", abortFromParent);
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [account, onToast, publicClient]);

  useEffect(() => {
    const controller = new AbortController();
    void loadPositions(controller.signal);
    return () => controller.abort();
  }, [loadPositions]);

  async function inspectDammPool(
    poolAddressValue = manualDammPoolAddress,
    poolKindValue = manualDammPoolType,
  ) {
    setError("");
    setBusy(true);
    try {
      const address = asAddress(poolAddressValue.trim());
      const poolType =
        poolKindValue === "concentrated"
          ? "ARLORA_CONCENTRATED_V3"
          : "ARLORA_COMPOUNDING_V3";
      const client = clientForPool({ poolAddress: address, poolType }, publicClient);
      const state = await client.getPoolState();
      const pool: LiquidityPool = {
        poolAddress: address,
        baseToken: state.baseToken,
        quoteToken: state.quoteToken,
        poolType,
      };
      setManualDammPool(pool);
      setAddPoolAddress(address);
      onToast("Pool verified against the reviewed Ammora deployment.", "success");
    } catch (caught) {
      setManualDammPool(undefined);
      const message = errorText(caught);
      setError(message);
      onToast(message, "error");
    } finally {
      setBusy(false);
    }
  }

  async function inspectALMMPool(poolAddressValue = manualALMMPoolAddress) {
    setError("");
    setBusy(true);
    try {
      const address = asAddress(poolAddressValue.trim());
      const contracts = giwaSepoliaAutoRouteDeployment.contracts.liquidityMarketMaker;
      const client = almmClientFor(address, publicClient);
      const state = await client.getPoolState();
      const factoryClient = new ALMMFactoryClient(publicClient, contracts.factory);
      const preflight = await factoryClient.getPoolCreationPreflight({
        baseToken: state.baseToken,
        quoteToken: state.quoteToken,
        binStepBps: state.binStepBps,
        activeId: state.activeId,
      });
      if (preflight.existingPool.toLowerCase() !== address.toLowerCase()) {
        throw new Error("This address is not a pool in the reviewed GIWA Sepolia ALMM factory.");
      }
      const pool: ALMMPool = {
        poolAddress: address,
        baseToken: state.baseToken,
        quoteToken: state.quoteToken,
        binStepBps: state.binStepBps,
        activeId: state.activeId,
      };
      setManualALMMPool(pool);
      setAlmmPoolAddress(address);
      onToast("ALMM pool verified against the reviewed factory.", "success");
    } catch (caught) {
      setManualALMMPool(undefined);
      const message = errorText(caught);
      setError(message);
      onToast(message, "error");
    } finally {
      setBusy(false);
    }
  }

  async function addCustomPairToken() {
    const value = customPairToken.trim();
    if (!isAddress(value)) {
      setError("Enter a valid ERC-20 token address.");
      return;
    }
    const address = getAddress(value);
    setError("");
    try {
      await readTokenDecimals(address, publicClient);
      setCustomPairTokens((current) =>
        current.some((token) => token.toLowerCase() === address.toLowerCase())
          ? current
          : [...current, address],
      );
      setPairQuoteToken(address);
      setCustomPairToken("");
    } catch (caught) {
      setError(errorText(caught));
    }
  }

  async function inspectPairPool() {
    if (!isAddress(pairBaseToken) || !isAddress(pairQuoteToken)) {
      setError("Select two valid token addresses.");
      return;
    }
    const pair = [pairBaseToken.toLowerCase(), pairQuoteToken.toLowerCase()].sort();
    const candidates: AmmoraPoolOption[] = [
      ...rpcPools,
      ...pools.map(({ poolAddress, baseToken, quoteToken, poolType }) => ({
        poolAddress,
        baseToken,
        quoteToken,
        poolType,
      })),
      ...almmPools.map(({ poolAddress, baseToken, quoteToken }) => ({
        poolAddress,
        baseToken,
        quoteToken,
        poolType: "ARL" as const,
      })),
    ];
    const match = candidates.find((pool) =>
      [pool.baseToken.toLowerCase(), pool.quoteToken.toLowerCase()].sort().every(
        (address, index) => address === pair[index],
      ),
    );
    if (!match) {
      setError("No matching deployed pool was found on-chain for this token pair.");
      return;
    }
    if (match.poolType === "DBC") {
      setError("Ammora launch-curve pools can be swapped but do not support liquidity deposits here.");
      return;
    }
    const address = match.poolAddress;
    setManualDammPoolAddress(address);
    setManualALMMPoolAddress(address);
    if (match.poolType === "ARL") {
      setAddTarget("almm");
      await inspectALMMPool(address);
      return;
    }
    const poolKindValue =
      match.poolType === "ARLORA_COMPOUNDING_V3" || match.poolType === "ARL_COMPOUNDING"
        ? "compounding"
        : "concentrated";
    setManualDammPoolType(poolKindValue);
    await inspectDammPool(address, poolKindValue);
  }

  async function sendTransactions(transactions: readonly AmmoraTransaction[]) {
    if (!account || !walletClient) throw new Error("Connect a wallet to continue.");
    await assertAmmoraWriteAllowed();
    const receipts = [];
    const knownPoolAddresses = [
      ...pools.map((pool) => pool.poolAddress),
      ...almmPools.map((pool) => pool.poolAddress),
      ...rpcPools.map((pool) => pool.poolAddress),
    ];
    for (const transaction of transactions) {
      assertAmmoraStaticTarget(transaction.to, "transaction target", knownPoolAddresses);
      const hash = await walletClient.sendTransaction({
        account,
        chain: giwaSepolia,
        to: transaction.to,
        data: transaction.data,
        value: transaction.value ?? 0n,
      });
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      if (receipt.status !== "success") throw new Error(`Transaction ${hash} reverted.`);
      receipts.push(receipt);
    }
    return receipts;
  }

  async function approveRequirements(
    requirements: readonly { token: Address; spender: Address; amount: bigint; resetToZero?: boolean }[],
  ) {
    if (!account || !walletClient) throw new Error("Connect a wallet to continue.");
    await assertAmmoraWriteAllowed();
    for (const requirement of requirements) {
      assertAmmoraStaticTarget(requirement.spender, "approval spender", [
        ...pools.map((pool) => pool.poolAddress),
        ...almmPools.map((pool) => pool.poolAddress),
        ...rpcPools.map((pool) => pool.poolAddress),
      ]);
      const allowance = await publicClient.readContract({
        address: requirement.token,
        abi: ERC20_ABI,
        functionName: "allowance",
        args: [account, requirement.spender],
      });
      if (allowance >= requirement.amount) continue;
      if (allowance > 0n && requirement.resetToZero) {
        const resetHash = await walletClient.writeContract({
          account,
          chain: giwaSepolia,
          address: requirement.token,
          abi: ERC20_ABI,
          functionName: "approve",
          args: [requirement.spender, 0n],
        });
        const resetReceipt = await publicClient.waitForTransactionReceipt({ hash: resetHash });
        if (resetReceipt.status !== "success") throw new Error("Allowance reset transaction reverted.");
      }
      const hash = await walletClient.writeContract({
        account,
        chain: giwaSepolia,
        address: requirement.token,
        abi: ERC20_ABI,
        functionName: "approve",
        args: [requirement.spender, requirement.amount],
      });
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      if (receipt.status !== "success") throw new Error("Token approval transaction reverted.");
    }
  }

  async function submitLiquidityAction() {
    if (chainId !== 91_342) {
      onConnect();
      return;
    }
    if (!account || !walletClient) {
      onConnect();
      return;
    }
    if (
      mode === "remove" && !selectedPosition ||
      mode === "add" && addTarget === "position" && !selectedPosition ||
      mode === "add" && addTarget === "almm-position" && !selectedALMMPosition
    ) {
      setError("No active position is selected.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      if (mode === "add") {
        if (addTarget === "almm" || addTarget === "almm-position") {
          const almmPoolAddress = addTarget === "almm"
            ? selectedALMMPool?.poolAddress
            : selectedALMMPosition?.poolAddress;
          if (!almmPoolAddress) throw new Error("Select an active ALMM pool or position.");
          const client = almmClientFor(almmPoolAddress, publicClient);
          const state = await client.getPoolState();
          const [baseDecimals, quoteDecimals] = await Promise.all([
            readTokenDecimals(state.baseToken, publicClient),
            readTokenDecimals(state.quoteToken, publicClient),
          ]);
          const totalBaseAmount = parseUnits(baseAmount, baseDecimals);
          const totalQuoteAmount = parseUnits(quoteAmount, quoteDecimals);
          if (totalBaseAmount <= 0n || totalQuoteAmount <= 0n) {
            throw new Error("Enter positive amounts for both tokens.");
          }
          const deadline = BigInt(Math.floor(Date.now() / 1000) + 1_200);
          if (addTarget === "almm") {
            const lowerBinId = state.activeId - binWidth;
            const upperBinId = state.activeId + binWidth;
            const plan = await client.planCreateStrategyPosition({
              lowerBinId,
              upperBinId,
              totalBaseAmount,
              totalQuoteAmount,
              strategy,
              shareSlippageBps: 50,
              maxActiveBinSlippage: 50,
              recipient: account,
              deadline,
            });
            const minimumShares = plan.quote.minimumShares.reduce((sum, shares) => sum + shares, 0n);
            await approveRequirements(plan.approvalRequirements);
            const receipts = await sendTransactions([plan.transaction]);
            if (!receipts[0]) throw new Error("The confirmed ALMM transaction receipt is unavailable.");
            const created = client.resolvePositionCreation(receipts[0], {
              recipient: account,
              lowerBinId,
              upperBinId,
            });
            const position: LocalALMMPosition = {
              tokenId: created.tokenId.toString(),
              poolAddress: created.pool,
              lowerBinId: created.lowerBinId,
              upperBinId: created.upperBinId,
              baseToken: state.baseToken,
              quoteToken: state.quoteToken,
            };
            setAlmmPositions((current) => [position, ...current]);
            setSelectedALMMId(`${position.poolAddress}:${position.tokenId}`);
            onToast(`ALMM position #${position.tokenId} created · ${minimumShares.toString()} minimum share units.`, "success");
          } else {
            if (!selectedALMMPosition) throw new Error("Select an ALMM position to add liquidity.");
            const context = await client.getPositionContext(
              BigInt(selectedALMMPosition.tokenId),
              account,
            );
            if (context.owner.toLowerCase() !== account.toLowerCase()) {
              throw new Error("Connected account does not own this ALMM position.");
            }
            if (context.binCount > 200n) {
              throw new Error("This bin range is too wide for a single liquidity update.");
            }
            const weights = getALMMStrategyLiquidityWeights(
              state.activeId,
              context.lowerBinId,
              context.upperBinId,
              strategy,
              state.binStepBps,
            ).map((weight) => ({
              binId: weight.binId,
              baseWeight: weight.baseWeightX128,
              quoteWeight: weight.quoteWeightX128,
            }));
            const plan = await client.planAddLiquidityByWeight({
              tokenId: BigInt(selectedALMMPosition.tokenId),
              caller: account,
              totalBaseAmount,
              totalQuoteAmount,
              weights,
              shareSlippageBps: 50,
              deadline,
            });
            await approveRequirements(plan.approvalRequirements);
            await sendTransactions([plan.transaction]);
            onToast(`Liquidity added across ${plan.deposits.length} ALMM bins.`, "success");
          }
          setBaseAmount("");
          setQuoteAmount("");
        } else {
        const selectedPair = addTarget === "pool" ? selectedAddPool : selectedPosition;
        if (!selectedPair?.baseToken || !selectedPair.quoteToken) {
          throw new Error("Token pair data is unavailable for this position.");
        }
        const [baseDecimals, quoteDecimals] = await Promise.all([
          readTokenDecimals(selectedPair.baseToken, publicClient),
          readTokenDecimals(selectedPair.quoteToken, publicClient),
        ]);
        const maximumBaseAmount = parseUnits(baseAmount, baseDecimals);
        const maximumQuoteAmount = parseUnits(quoteAmount, quoteDecimals);
        if (maximumBaseAmount <= 0n || maximumQuoteAmount <= 0n) {
          throw new Error("Enter positive amounts for both tokens.");
        }
        let poolClient: DammV2Client | undefined;
        let plan;
        if (addTarget === "pool") {
          if (!selectedAddPool) throw new Error("Select an active liquidity pool.");
          poolClient = clientForPool(selectedAddPool, publicClient);
          plan = await poolClient.planAddLiquidity({
              maximumBaseAmount,
              maximumQuoteAmount,
              slippageBps: 50,
              recipient: account,
              deadline: BigInt(Math.floor(Date.now() / 1000) + 1_200),
            });
          const poolState = await poolClient.getPoolState();
          const nextLiquidity = poolState.totalLiquidity + plan.quote.liquidity;
          if (nextLiquidity > 0n) {
            const shareBps = (plan.quote.liquidity * 10_000n) / nextLiquidity;
            setPoolSharePreview(formatBpsPercent(shareBps));
          }
        } else {
          if (!selectedPosition) throw new Error("Select an active LP position.");
          const positionClient = clientFor(selectedPosition, publicClient);
          plan = await positionClient.planAddLiquidityToPosition({
              tokenId: BigInt(selectedPosition.tokenId),
              caller: account,
              maximumBaseAmount,
              maximumQuoteAmount,
              slippageBps: 50,
              deadline: BigInt(Math.floor(Date.now() / 1000) + 1_200),
            });
        }
        await approveRequirements(plan.approvalRequirements);
        const receipts = await sendTransactions([plan.transaction]);
        if (addTarget === "pool") {
          if (!poolClient || !receipts[0]) throw new Error("The new position receipt could not be decoded.");
          const created = poolClient.resolveAddedLiquidityPosition(receipts[0], account);
          onToast(`LP position #${created.tokenId.toString()} confirmed.`, "success");
        } else {
          onToast("Liquidity added successfully.", "success");
        }
        setBaseAmount("");
        setQuoteAmount("");
        }
      } else {
        if (!selectedPosition) throw new Error("Select an active LP position.");
        const client = clientFor(selectedPosition, publicClient);
        const positionLiquidity = BigInt(selectedPosition.unlockedLiquidity);
        const liquidity = (positionLiquidity * BigInt(percent)) / 100n;
        if (liquidity <= 0n) throw new Error("This position has no removable unlocked liquidity.");
        const plan = await client.planRemoveLiquidity({
          tokenId: BigInt(selectedPosition.tokenId),
          liquidity,
          caller: account,
          recipient: account,
          slippageBps: 50,
          deadline: BigInt(Math.floor(Date.now() / 1000) + 1_200),
        });
        await sendTransactions([plan.transaction]);
        onToast("Liquidity removed successfully.", "success");
      }
      await refreshTokenBalances();
      await loadPositions();
    } catch (caught) {
      const message = errorText(caught);
      setError(message);
      onToast(message, "error");
    } finally {
      setBusy(false);
    }
  }

  async function claimFees(position: AmmoraAmmUserPosition) {
    if (chainId !== 91_342) {
      onConnect();
      return;
    }
    if (!account || !walletClient) {
      onConnect();
      return;
    }
    setBusy(true);
    setError("");
    try {
      const client = clientFor(position, publicClient);
      const tokenId = BigInt(position.tokenId);
      const transaction =
        poolKind(position) === "compounding"
          ? await client.planClaimCompoundingFees(tokenId, account, account)
          : client.planClaimPositionFees(tokenId, account);
      await sendTransactions([transaction]);
      onToast("Position fees claimed.", "success");
      await loadPositions();
    } catch (caught) {
      const message = errorText(caught);
      setError(message);
      onToast(message, "error");
    } finally {
      setBusy(false);
    }
  }

  async function claimALMMFees(position: LocalALMMPosition) {
    if (chainId !== 91_342) {
      onConnect();
      return;
    }
    if (!account || !walletClient) {
      onConnect();
      return;
    }
    setBusy(true);
    setError("");
    try {
      const client = almmClientFor(position.poolAddress, publicClient);
      const plan = await client.planClaimPositionFees({
        tokenId: BigInt(position.tokenId),
        caller: account,
      });
      await sendTransactions(plan.transactions);
      onToast(`Fees claimed for ALMM position #${position.tokenId}.`, "success");
    } catch (caught) {
      const message = errorText(caught);
      setError(message);
      onToast(message, "error");
    } finally {
      setBusy(false);
    }
  }

  const canAct = Boolean(
    account &&
    chainId === 91_342 &&
    (mode === "remove"
      ? selectedPosition
      : addTarget === "pool"
        ? selectedAddPool
        : addTarget === "almm"
          ? selectedALMMPool
          : addTarget === "almm-position"
            ? selectedALMMPosition
            : selectedPosition) &&
    !busy,
  );

  return (
    <section className="surface rounded-xl p-4 sm:p-5" aria-label="Liquidity">
      <div className="mb-4 flex items-start justify-between">
        <div>
          <h1 className="text-[15px] font-semibold tracking-[-0.025em]">Liquidity</h1>
          <p className="mt-1 text-[11px] text-slate-500">Manage your active Ammora positions</p>
          {account && (
            <p className="mt-1 text-[10px] text-slate-600">
              GIWA ETH balance: {nativeBalance === null
                ? balanceError ? "unavailable" : "loading…"
                : formatTokenBalance(nativeBalance, 18)}
            </p>
          )}
        </div>
        <button
          onClick={() => void loadPositions()}
          disabled={loading || !account}
          aria-label="Refresh positions"
          className="grid h-8 w-8 place-items-center rounded-md text-slate-500 hover:bg-white/[0.05] hover:text-slate-200 disabled:opacity-40"
        >
          <RefreshCw size={14} className={loading ? "animate-spin" : ""} />
        </button>
      </div>

      <div className="mb-4 grid grid-cols-2 rounded-lg border border-white/[0.07] bg-[#0c1016] p-1">
        <button onClick={() => setMode("add")} className={`flex h-8 items-center justify-center gap-2 rounded-md text-xs ${mode === "add" ? "bg-white/[0.08] text-slate-100" : "text-slate-500"}`}>
          <Plus size={13} /> Add liquidity
        </button>
        <button onClick={() => setMode("remove")} className={`flex h-8 items-center justify-center gap-2 rounded-md text-xs ${mode === "remove" ? "bg-white/[0.08] text-slate-100" : "text-slate-500"}`}>
          <ArrowUpFromLine size={13} /> Remove
        </button>
      </div>

      {mode === "add" && (
        <div className="mb-3 grid grid-cols-2 gap-1 rounded-md border border-white/[0.07] bg-[#0c1016] p-1">
          <button
            onClick={() => setAddTarget("pool")}
            className={`h-7 rounded text-[10px] ${addTarget === "pool" ? "bg-white/[0.08] text-slate-200" : "text-slate-500"}`}
          >
            DAMM V2
          </button>
          <button
            onClick={() => setAddTarget("almm")}
            className={`h-7 rounded text-[10px] ${addTarget === "almm" ? "bg-white/[0.08] text-slate-200" : "text-slate-500"}`}
          >
            ALMM Bin
          </button>
          <button
            onClick={() => setAddTarget("position")}
            disabled={!activePositions.length}
            className={`h-7 rounded text-[10px] ${addTarget === "position" ? "bg-white/[0.08] text-slate-200" : "text-slate-500"} disabled:opacity-40`}
          >
            Existing DAMM
          </button>
          <button
            onClick={() => {
              const first = almmPositions[0];
              if (first) setSelectedALMMId(`${first.poolAddress}:${first.tokenId}`);
              setAddTarget("almm-position");
            }}
            disabled={!almmPositions.length}
            className={`h-7 rounded text-[10px] ${addTarget === "almm-position" ? "bg-white/[0.08] text-slate-200" : "text-slate-500"} disabled:opacity-40`}
          >
            Existing ALMM
          </button>
        </div>
      )}

      {(mode === "remove" || (mode === "add" && addTarget === "position")) && activePositions.length > 0 ? (
        <label className="mb-3 block">
          <span className="mb-1.5 block text-[11px] text-slate-500">Active LP position</span>
          <select
            value={selectedId}
            onChange={(event) => setSelectedId(event.target.value)}
            disabled={busy}
            className="h-10 w-full rounded-md border border-white/[0.07] bg-[#0c1016] px-3 text-xs text-slate-200 outline-none"
          >
            {activePositions.map((position) => (
              <option key={`${position.poolAddress}:${position.tokenId}`} value={`${position.poolAddress}:${position.tokenId}`}>
                {position.poolType ?? "Ammora pool"} · #{position.tokenId} · {shortAddress(position.poolAddress)}
              </option>
            ))}
          </select>
        </label>
      ) : mode === "remove" || (mode === "add" && addTarget === "position") ? (
        <div className="rounded-lg border border-dashed border-white/[0.09] px-4 py-6 text-center">
          <div className="mx-auto mb-2 grid h-8 w-8 place-items-center rounded-lg bg-white/[0.04] text-slate-500"><ArrowDownToLine size={15} /></div>
          <p className="text-xs text-slate-300">{account ? loading ? "Loading positions…" : "No active positions found" : "Connect to view your positions"}</p>
          <p className="mx-auto mt-1 max-w-[270px] text-[11px] leading-5 text-slate-600">Positions are loaded from Ammora’s GIWA Sepolia indexer and verified again on-chain before an action.</p>
        </div>
      ) : null}

      {mode === "add" && addTarget === "almm-position" && almmPositions.length > 0 && (
        <label className="mb-3 block">
          <span className="mb-1.5 block text-[11px] text-slate-500">ALMM bin position</span>
          <select
            value={selectedALMMId}
            onChange={(event) => setSelectedALMMId(event.target.value)}
            disabled={busy}
            className="h-10 w-full rounded-md border border-white/[0.07] bg-[#0c1016] px-3 text-xs text-slate-200 outline-none"
          >
            {almmPositions.map((position) => (
              <option key={`${position.poolAddress}:${position.tokenId}`} value={`${position.poolAddress}:${position.tokenId}`}>
                Position #{position.tokenId} · {shortAddress(position.poolAddress)}
              </option>
            ))}
          </select>
        </label>
      )}

      {mode === "add" && addTarget === "pool" && (
        <label className="mb-3 block">
          <span className="mb-1.5 block text-[11px] text-slate-500">Ammora pool</span>
          {supportedPools.length ? (
            <select
              value={addPoolAddress}
              onChange={(event) => setAddPoolAddress(event.target.value)}
              disabled={busy}
              className="h-10 w-full rounded-md border border-white/[0.07] bg-[#0c1016] px-3 text-xs text-slate-200 outline-none"
            >
              {supportedPools.map((pool) => (
                <option key={pool.poolAddress} value={pool.poolAddress}>
                  {shortAddress(pool.baseToken)} / {shortAddress(pool.quoteToken)} · {pool.poolType}
                </option>
              ))}
            </select>
          ) : (
            <span className="block rounded-md border border-white/[0.07] bg-[#0c1016] px-3 py-3 text-[11px] text-slate-600">
              No supported active pools are indexed. Add a pool address below.
            </span>
          )}
          <div className="mt-3 rounded-md border border-white/[0.07] bg-[#0c1016] p-3">
            <span className="mb-2 block text-[10px] text-slate-500">Find an on-chain pool by token pair</span>
            <div className="grid grid-cols-2 gap-2">
              {[pairBaseToken, pairQuoteToken].map((value, index) => (
                <label key={index} className="min-w-0">
                  <span className="mb-1 block text-[9px] text-slate-600">{index === 0 ? "Base token" : "Quote token"}</span>
                  <select
                    value={value}
                    onChange={(event) => index === 0 ? setPairBaseToken(event.target.value) : setPairQuoteToken(event.target.value)}
                    disabled={busy}
                    className="h-9 w-full min-w-0 rounded-md border border-white/[0.07] bg-[#0a0e13] px-2 text-[10px] text-slate-300 outline-none"
                  >
                    {pairTokenChoices.map((address) => (
                      <option key={address} value={address} className="bg-[#11151c]">
                        {address.toLowerCase() === WRAPPED_NATIVE_ADDRESS.toLowerCase()
                          ? "GIWA ETH / WETH"
                          : tokenLabel(address)}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
            <div className="mt-2 grid grid-cols-[minmax(0,1fr)_auto] gap-2">
              <input
                aria-label="Custom ERC-20 token address for pool lookup"
                value={customPairToken}
                onChange={(event) => setCustomPairToken(event.target.value)}
                placeholder="Add custom ERC-20 address"
                disabled={busy}
                className="h-8 min-w-0 rounded-md border border-white/[0.07] bg-[#0a0e13] px-2 text-[10px] text-slate-300 outline-none placeholder:text-slate-700"
              />
              <button
                onClick={() => void addCustomPairToken()}
                disabled={busy || !customPairToken.trim()}
                className="rounded-md border border-white/[0.08] px-2 text-[10px] text-slate-300 disabled:opacity-40"
              >
                Add token
              </button>
            </div>
            <button
              onClick={() => void inspectPairPool()}
              disabled={busy || !pairBaseToken || !pairQuoteToken || pairBaseToken.toLowerCase() === pairQuoteToken.toLowerCase()}
              className="mt-2 h-8 w-full rounded-md border border-cyan-300/15 text-[10px] text-cyan-200 hover:bg-cyan-300/[0.05] disabled:opacity-40"
            >
              Read matching pool state on-chain
            </button>
          </div>
          <div className="mt-2 grid grid-cols-[minmax(0,1fr)_auto] gap-2">
            <input
              aria-label="Manual DAMM pool address"
              value={manualDammPoolAddress}
              onChange={(event) => {
                setManualDammPoolAddress(event.target.value);
                setManualDammPool(undefined);
              }}
              placeholder="0x... DAMM pool address"
              disabled={busy}
              className="h-9 min-w-0 rounded-md border border-white/[0.07] bg-[#0c1016] px-2.5 text-[10px] text-slate-300 outline-none placeholder:text-slate-700"
            />
            <button
              onClick={() => void inspectDammPool()}
              disabled={busy || !manualDammPoolAddress.trim()}
              className="rounded-md border border-white/[0.08] px-2.5 text-[10px] text-slate-300 hover:border-cyan-300/30 disabled:opacity-40"
            >
              Read on-chain
            </button>
          </div>
          <div className="mt-2 flex items-center gap-2">
            <span className="text-[10px] text-slate-600">Pool type</span>
            <select
              value={manualDammPoolType}
              onChange={(event) => {
                setManualDammPoolType(event.target.value as "concentrated" | "compounding");
                setManualDammPool(undefined);
              }}
              disabled={busy}
              className="h-7 rounded border border-white/[0.07] bg-[#0c1016] px-2 text-[10px] text-slate-300 outline-none"
            >
              <option value="concentrated">Concentrated</option>
              <option value="compounding">Compounding</option>
            </select>
            {manualDammPool && (
              <span className="truncate text-[10px] text-emerald-300">
                Verified · {shortAddress(manualDammPool.poolAddress)}
              </span>
            )}
          </div>
        </label>
      )}

      {mode === "add" && addTarget === "almm" && (
        <div className="mb-3 space-y-2.5">
          <label className="block">
            <span className="mb-1.5 block text-[11px] text-slate-500">ALMM bin pool</span>
            {availableALMMPools.length ? (
              <select
                value={almmPoolAddress}
                onChange={(event) => setAlmmPoolAddress(event.target.value)}
                disabled={busy}
                className="h-10 w-full rounded-md border border-white/[0.07] bg-[#0c1016] px-3 text-xs text-slate-200 outline-none"
              >
                {availableALMMPools.map((pool) => (
                  <option key={pool.poolAddress} value={pool.poolAddress}>
                    {shortAddress(pool.baseToken)} / {shortAddress(pool.quoteToken)} · {pool.binStepBps} bps
                  </option>
                ))}
              </select>
            ) : (
              <span className="block rounded-md border border-white/[0.07] bg-[#0c1016] px-3 py-3 text-[11px] text-slate-600">
                No ALMM bin pools are indexed. Add a reviewed factory pool below.
              </span>
            )}
          </label>
          <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-2">
            <input
              aria-label="Manual ALMM pool address"
              value={manualALMMPoolAddress}
              onChange={(event) => {
                setManualALMMPoolAddress(event.target.value);
                setManualALMMPool(undefined);
              }}
              placeholder="0x... ALMM pool address"
              disabled={busy}
              className="h-9 min-w-0 rounded-md border border-white/[0.07] bg-[#0c1016] px-2.5 text-[10px] text-slate-300 outline-none placeholder:text-slate-700"
            />
            <button
              onClick={() => void inspectALMMPool()}
              disabled={busy || !manualALMMPoolAddress.trim()}
              className="rounded-md border border-white/[0.08] px-2.5 text-[10px] text-slate-300 hover:border-cyan-300/30 disabled:opacity-40"
            >
              Read on-chain
            </button>
          </div>
          {manualALMMPool && (
            <p className="text-[10px] text-emerald-300">
              Verified · {shortAddress(manualALMMPool.poolAddress)} · {manualALMMPool.binStepBps} bps
            </p>
          )}
          <div className="grid grid-cols-2 gap-2">
            <label className="block">
              <span className="mb-1.5 block text-[10px] text-slate-500">Bin strategy</span>
              <select
                value={strategy}
                onChange={(event) => setStrategy(Number(event.target.value) as ALMMStrategy)}
                disabled={busy}
                className="h-9 w-full rounded-md border border-white/[0.07] bg-[#0c1016] px-2 text-[11px] text-slate-300 outline-none"
              >
                <option value={ALMMStrategy.Spot}>Spot</option>
                <option value={ALMMStrategy.Curve}>Curve</option>
                <option value={ALMMStrategy.BidAsk}>Bid / Ask</option>
              </select>
            </label>
            <label className="block">
              <span className="mb-1.5 block text-[10px] text-slate-500">Range from active bin</span>
              <select
                value={binWidth}
                onChange={(event) => setBinWidth(Number(event.target.value))}
                disabled={busy}
                className="h-9 w-full rounded-md border border-white/[0.07] bg-[#0c1016] px-2 text-[11px] text-slate-300 outline-none"
              >
                <option value={5}>±5 bins</option>
                <option value={10}>±10 bins</option>
                <option value={20}>±20 bins</option>
              </select>
            </label>
          </div>
        </div>
      )}

      {mode === "add" && depositBaseToken && depositQuoteToken && (
        <div className="space-y-2.5">
          <AmountInput
            label={`${tokenLabel(depositBaseToken)} amount`}
            value={baseAmount}
            balance={baseTokenBalance === null
              ? balanceError ? "Balance unavailable" : "Balance loading"
              : `Balance ${formatTokenBalance(baseTokenBalance, baseTokenDecimals)}`}
            onChange={(value) => {
              setBaseAmount(value);
              setPoolSharePreview("");
            }}
          />
          <AmountInput
            label={`${tokenLabel(depositQuoteToken)} amount`}
            value={quoteAmount}
            balance={quoteTokenBalance === null
              ? balanceError ? "Balance unavailable" : "Balance loading"
              : `Balance ${formatTokenBalance(quoteTokenBalance, quoteTokenDecimals)}`}
            onChange={(value) => {
              setQuoteAmount(value);
              setPoolSharePreview("");
            }}
          />
          {(poolSharePreview || poolShareLoading || poolSharePreviewError) && addTarget === "pool" && (
            <div className="flex items-center justify-between rounded-md border border-white/[0.06] bg-[#0c1016] px-3 py-2 text-[11px]">
              <span className="text-slate-500">Estimated pool share</span>
              <span className={`mono text-right ${poolSharePreviewError ? "text-amber-300" : "text-slate-200"}`}>
                {poolShareLoading ? "Quoting…" : poolSharePreviewError || poolSharePreview}
              </span>
            </div>
          )}
          <p className="px-1 text-[10px] leading-4 text-slate-600">Amounts are quoted by the Ammora position manager before signing.</p>
        </div>
      )}

      {selectedPosition && (mode === "remove" || addTarget === "position") && (
        <div className="rounded-lg border border-white/[0.07] bg-[#0c1016] p-3.5">
          <div className="mb-2 flex justify-between text-xs">
            <span className="text-slate-400">Remove percentage</span>
            <span className="mono text-slate-200">{percent}%</span>
          </div>
          <input
            aria-label="Removal percentage"
            type="range"
            min="1"
            max="100"
            value={percent}
            onChange={(event) => setPercent(Number(event.target.value))}
            className="w-full accent-cyan-300"
            disabled={busy}
          />
          <div className="mt-2 flex justify-between text-[10px] text-slate-600">
            <span>Unlocked liquidity only</span>
            <span className="mono">{selectedPosition.unlockedLiquidity}</span>
          </div>
          {BigInt(selectedPosition.permanentLockedLiquidity) > 0n && (
            <p className="mt-2 text-[10px] leading-4 text-amber-300/80">Some liquidity is permanently locked and cannot be removed.</p>
          )}
        </div>
      )}

      {selectedPosition && (mode === "remove" || addTarget === "position") && (
        <div className="mt-3 flex items-center justify-between rounded-md border border-white/[0.06] bg-[#0c1016] px-3 py-2 text-[11px]">
          <span className="text-slate-500">Position value</span>
          <span className="mono text-slate-300">
            {selectedPosition.liquidityUsdE8
              ? `$${formatUnits(BigInt(selectedPosition.liquidityUsdE8), 8)}`
              : "Not indexed"}
          </span>
        </div>
      )}

      {positionDiscoveryError && (
        <div role="status" className="mt-3 flex items-start gap-2 rounded-md border border-amber-400/10 bg-amber-300/[0.04] px-3 py-2 text-[10px] leading-5 text-amber-200/80">
          <span className="flex-1">{positionDiscoveryError}</span>
          <button
            onClick={() => void loadPositions()}
            disabled={loading || !account}
            className="shrink-0 rounded px-2 py-1 font-medium text-amber-100 hover:bg-amber-200/[0.08] disabled:opacity-40"
          >
            Retry
          </button>
        </div>
      )}
      {error && <p role="alert" className="mt-3 text-xs leading-5 text-rose-300">{error}</p>}

      {account && chainId !== 91_342 ? (
        <button onClick={onConnect} className="primary-button mt-4">Switch to GIWA Sepolia</button>
      ) : account ? (
        <button onClick={() => void submitLiquidityAction()} disabled={!canAct} className="primary-button mt-4">
          {busy ? <><LoaderCircle size={15} className="animate-spin" /> Confirm in wallet</> : mode === "add" ? addTarget === "pool" ? "Create DAMM position" : addTarget === "almm" ? "Create ALMM position" : "Add liquidity" : "Review removal"}
        </button>
      ) : (
        <button onClick={onConnect} className="primary-button mt-4">Connect wallet</button>
      )}

      {activePositions.map((position) => (
        <div key={`claim:${position.poolAddress}:${position.tokenId}`} className="mt-3 flex items-center justify-between border-t border-white/[0.06] pt-3">
          <div className="min-w-0">
            <p className="text-[11px] text-slate-300">#{position.tokenId} · {shortAddress(position.poolAddress)}</p>
            <p className="mt-1 truncate text-[10px] text-slate-600">
              Fees {position.claimableFeesUsdE8 ? `~$${formatUnits(BigInt(position.claimableFeesUsdE8), 8)}` : "not indexed"}
            </p>
          </div>
          <button
            onClick={() => void claimFees(position)}
            disabled={busy || !account || chainId !== 91_342 || !poolKind(position)}
            className="ml-3 shrink-0 rounded-md border border-white/[0.08] px-2.5 py-1.5 text-[10px] text-slate-300 transition hover:border-emerald-400/30 hover:text-emerald-300 disabled:opacity-40"
          >
            Claim fees
          </button>
        </div>
      ))}
      {almmPositions.map((position) => (
        <div key={`claim:almm:${position.poolAddress}:${position.tokenId}`} className="mt-3 flex items-center justify-between border-t border-white/[0.06] pt-3">
          <div className="min-w-0">
            <p className="text-[11px] text-slate-300">ALMM position #{position.tokenId}</p>
            <p className="mt-1 truncate text-[10px] text-slate-600">
              {shortAddress(position.poolAddress)} · bins {position.lowerBinId}–{position.upperBinId}
            </p>
          </div>
          <button
            onClick={() => {
              setSelectedALMMId(`${position.poolAddress}:${position.tokenId}`);
              setAddTarget("almm-position");
              setMode("add");
            }}
            disabled={busy}
            className="ml-3 shrink-0 rounded-md border border-white/[0.08] px-2.5 py-1.5 text-[10px] text-slate-300 transition hover:border-cyan-300/30 hover:text-cyan-200 disabled:opacity-40"
          >
            Add / claim
          </button>
          <button
            onClick={() => void claimALMMFees(position)}
            disabled={busy || !account || chainId !== 91_342}
            className="ml-2 shrink-0 rounded-md border border-white/[0.08] px-2.5 py-1.5 text-[10px] text-slate-300 transition hover:border-emerald-400/30 hover:text-emerald-300 disabled:opacity-40"
          >
            Claim
          </button>
        </div>
      ))}
      <p className="mt-4 text-center text-[10px] text-slate-600">
        Transactions are confirmed on GIWA Sepolia.{" "}
        <a href={GIWA_EXPLORER_URL} target="_blank" rel="noreferrer" className="text-slate-400 hover:text-cyan-200">Explorer ↗</a>
      </p>
    </section>
  );
}

function AmountInput({
  label,
  value,
  balance,
  onChange,
}: {
  label: string;
  value: string;
  balance: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className="block rounded-lg border border-white/[0.07] bg-[#0c1016] px-3.5 py-2.5">
      <span className="mb-1.5 flex justify-between gap-2 text-[10px] text-slate-500">
        <span>{label}</span>
        <span>{balance}</span>
      </span>
      <input
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder="0.0"
        inputMode="decimal"
        className="mono w-full bg-transparent text-[18px] text-slate-200 outline-none placeholder:text-slate-700"
      />
    </label>
  );
}

function formatTokenBalance(balance: bigint, decimals: number): string {
  const [whole, fraction = ""] = formatUnits(balance, decimals).split(".");
  const trimmedFraction = fraction.slice(0, 6).replace(/0+$/, "");
  return trimmedFraction ? `${whole}.${trimmedFraction}` : whole;
}
