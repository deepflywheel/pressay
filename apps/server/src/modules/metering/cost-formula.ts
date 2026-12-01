/** provider costs are stored as micro-USD integers, and each event is rounded up. */
const TOKENS_PER_PRICE_UNIT = 1_000_000;
const MS_PER_HOUR = 3_600_000;

export interface TokenUsage {
  readonly inputTokens?: number | undefined;
  readonly cacheReadInputTokens?: number | undefined;
  readonly cacheWriteInputTokens?: number | undefined;
  readonly outputTokens?: number | undefined;
}

export interface TokenPrice {
  readonly inputUsdMicrosPerMillion: number;
  readonly cacheReadInputUsdMicrosPerMillion: number;
  readonly cacheWriteInputUsdMicrosPerMillion: number;
  readonly outputUsdMicrosPerMillion: number;
}

export interface CostSnapshot {
  readonly usdMicros: number;
}

/**
 * Four types of tokens do not overlap; normal inputs no longer deduct cache read/write.
 * Return the exact numerator of micro-USD (unit: micro-USD × 1e6), rounded to the nearest integer by the caller.
 */
function tokenCostNumerator(usage: TokenUsage, price: TokenPrice): number {
  const cached = Math.max(0, usage.cacheReadInputTokens ?? 0);
  const uncached = Math.max(0, usage.inputTokens ?? 0);
  const output = Math.max(0, usage.outputTokens ?? 0);
  return (
    uncached * price.inputUsdMicrosPerMillion +
    cached * price.cacheReadInputUsdMicrosPerMillion +
    Math.max(0, usage.cacheWriteInputTokens ?? 0) * price.cacheWriteInputUsdMicrosPerMillion +
    output * price.outputUsdMicrosPerMillion
  );
}

export function tokenCost(usage: TokenUsage, price: TokenPrice): CostSnapshot {
  const numerator = tokenCostNumerator(usage, price);
  return {
    usdMicros: Math.ceil(numerator / TOKENS_PER_PRICE_UNIT),
  };
}

export function audioCost(audioMs: number, usdMicrosPerHour: number): CostSnapshot {
  const numerator = Math.max(0, audioMs) * usdMicrosPerHour;
  return {
    usdMicros: Math.ceil(numerator / MS_PER_HOUR),
  };
}
