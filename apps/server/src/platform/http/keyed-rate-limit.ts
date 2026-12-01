interface Bucket {
  startedAt: number;
  observedAt: number;
  count: number;
}

/**
 * A process with fixed window throttling is divided by key buckets.
 *
 * What the value of “key” should be determined by the caller. For logged-in endpoints, it can be the account ID (issued by the voice system, modified in the editing area, or determined through the dictionary).
 * Public read-only endpoints use the source IP. Both types share the same implementation.
 * "Which bucket to use" is a judgment made by each endpoint. "How to count and what to do in case of clock retracement" should not have a second version.
 *
 * Login to initiate session exchange without using it: Only based on the source IP to determine access to WAF.
 * For details on layering, see the product behavior.
 */
export function createKeyedRateLimiter(
  input: {
    maxPerMinute?: number;
    now?: () => number;
  } = {},
) {
  const maxPerMinute = input.maxPerMinute ?? 20;
  const now = input.now ?? Date.now;
  const buckets = new Map<string, Bucket>();

  return {
    consume(key: string): { allowed: true } | { allowed: false; retryAfterSeconds: number } {
      const existing = buckets.get(key);
      // Each key stores the maximum observed time; the logical clock after callback cannot return to the window start point.
      // Otherwise, the Retry-After time, which has been reduced from 60 seconds to 1 second, will be increased again.
      const current = Math.max(now(), existing?.observedAt ?? Number.NEGATIVE_INFINITY);
      const bucket =
        !existing || current - existing.startedAt >= 60_000
          ? { startedAt: current, observedAt: current, count: 0 }
          : existing;
      bucket.observedAt = current;
      buckets.set(key, bucket);
      if (bucket.count >= maxPerMinute) {
        return {
          allowed: false,
          retryAfterSeconds: Math.max(1, Math.ceil((bucket.startedAt + 60_000 - current) / 1_000)),
        };
      }
      bucket.count += 1;
      return { allowed: true };
    },
    /**
     * Clear all windows. Only called at boundary cases.
     *
     * Module-level flow controllers should inherently survive across requests in production, but they can be "rejected for the nth time" between test cases.
     * Whichever runs first—sequential dependency of red lights is worse than no assertions.
     */
    reset(): void {
      buckets.clear();
    },
  };
}
