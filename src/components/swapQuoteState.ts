export function hasPositiveSwapAmount(value: string): boolean {
  const trimmed = value.trim();
  return /^(?:\d+\.?\d*|\.\d+)$/.test(trimmed) && /[1-9]/.test(trimmed);
}

export function swapQuoteAction(state: {
  amount: string;
  quoting: boolean;
  quoteFailed: boolean;
  quoteReady: boolean;
}): "enter" | "loading" | "retry" | "review" {
  if (!hasPositiveSwapAmount(state.amount)) return "enter";
  if (state.quoting) return "loading";
  if (state.quoteFailed || !state.quoteReady) return "retry";
  return "review";
}
export function shortcutAmount(balance: bigint, reserve: bigint, half: boolean): bigint {
  const spendable = balance > reserve ? balance - reserve : 0n;
  return half ? spendable / 2n : spendable;
}
export function validDecimalInput(value: string, decimals: number): boolean {
  if (value.length > 79 + decimals || /[^0-9.]/.test(value)) return false;
  const [whole, fraction = "", ...extra] = value.split(".");
  if (extra.length || fraction.length > decimals) return false;
  return BigInt(whole + fraction.padEnd(decimals, "0")) <= MAX_UINT256;
}
const MAX_UINT256 = (1n << 256n) - 1n;

