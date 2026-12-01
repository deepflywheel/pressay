export function benchmarkUsage(
  calls: readonly { inputTokens: number | null; outputTokens: number | null }[],
  estimates: readonly { inputTokens?: number; outputTokens?: number }[],
): { reportedCalls: number; totalCalls: number; estimatedTokens: number | null };
export function retryOverheadMs(
  calls: readonly { attempt: number; outcome: string; startMs: number; endMs: number }[],
  startedAt: number,
): number;
