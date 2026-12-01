/** When the racing cancel branch has no service provider receipt, only the explicitly provided estimate will be counted, and the unknown usage will not be considered zero. */
export function benchmarkUsage(calls, estimates) {
  const reported = calls.filter(
    (call) => Number.isFinite(call.inputTokens) && Number.isFinite(call.outputTokens),
  );
  const missing = calls.length - reported.length;
  const completeEstimates = estimates.filter(
    (usage) => Number.isFinite(usage.inputTokens) && Number.isFinite(usage.outputTokens),
  );
  const sum = (entries) =>
    entries.reduce((total, item) => total + item.inputTokens + item.outputTokens, 0);
  return {
    reportedCalls: reported.length,
    totalCalls: calls.length,
    estimatedTokens:
      calls.length && completeEstimates.length === missing
        ? sum(reported) + sum(completeEstimates)
        : null,
  };
}

/**
 * Time spent on the first few rounds of validation rejected in the final draft: The final completed call that produced the result.
 * If it is a retry round, the time from the completion of the draft until its start is considered as retry overhead; if it passes in the first round, it is 0.
 */
export function retryOverheadMs(calls, startedAt) {
  const result = calls
    .filter((call) => call.outcome === 'completed')
    .reduce((last, call) => (!last || call.endMs > last.endMs ? call : last), null);
  if (!result || result.attempt <= 1) return 0;
  return Math.max(0, result.startMs - startedAt);
}
