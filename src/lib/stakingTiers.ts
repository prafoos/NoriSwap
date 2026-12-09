/** Publicly advertised tier thresholds, expressed in six-decimal tAMM units. */
const UNIT = 1_000_000n;
const RAW_TO_X18 = 1_000_000_000_000n;

export const STAKING_TIERS = [
  { name: "Bronze", minimum: 100n * UNIT, band: "First 100", cap: "5%" },
  { name: "Silver", minimum: 1_000n * UNIT, band: "100–1,000", cap: "11%" },
  { name: "Gold", minimum: 5_000n * UNIT, band: "1,000–10,000", cap: "14%" },
  { name: "Platinum", minimum: 15_000n * UNIT, band: "10,000–60,000", cap: "17%" },
  { name: "Genesis", minimum: 60_000n * UNIT, band: "60,000–150,000", cap: "20%" },
] as const;

export const STAKING_REWARD_BANDS = [
  { lower: 0n, upper: 100n * UNIT, aprBps: 500n },
  { lower: 100n * UNIT, upper: 1_000n * UNIT, aprBps: 1_100n },
  { lower: 1_000n * UNIT, upper: 10_000n * UNIT, aprBps: 1_400n },
  { lower: 10_000n * UNIT, upper: 60_000n * UNIT, aprBps: 1_700n },
  { lower: 60_000n * UNIT, upper: 150_000n * UNIT, aprBps: 2_000n },
] as const;

/** Indicative qualification only: legacy contract tier semantics are not authenticated. */
export function advertisedTier(stake: bigint) {
  if (stake < 0n) throw new Error("Invalid stake.");
  return [...STAKING_TIERS].reverse().find((tier) => stake >= tier.minimum) ?? null;
}

export type IndicativeStakingRewards = {
  annualRewardX18: bigint;
  effectiveAprPercentX4: bigint;
  dailyTammRaw: bigint;
};

/** Published marginal rate caps only; this does not model or promise on-chain rewards. */
export function calculateIndicativeStakingRewards(stake: bigint): IndicativeStakingRewards {
  if (stake < 0n) throw new Error("Invalid stake.");
  if (stake === 0n) {
    return { annualRewardX18: 0n, effectiveAprPercentX4: 0n, dailyTammRaw: 0n };
  }

  let annualRewardX18 = 0n;
  for (const band of STAKING_REWARD_BANDS) {
    const portion = stake > band.lower
      ? (stake < band.upper ? stake : band.upper) - band.lower
      : 0n;
    annualRewardX18 += portion * band.aprBps * RAW_TO_X18 / 10_000n;
  }

  const stakeX18 = stake * RAW_TO_X18;
  const effectiveAprPercentX4 = annualRewardX18 * 1_000_000n / stakeX18;
  const dailyRewardX18 = annualRewardX18 / 365n;
  const dailyTammRaw = (dailyRewardX18 + RAW_TO_X18 / 2n) / RAW_TO_X18;
  return { annualRewardX18, effectiveAprPercentX4, dailyTammRaw };
}
