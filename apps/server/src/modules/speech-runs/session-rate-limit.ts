/**
 * Voice session creation protection (hard protection for @deepflywheel/speech's `120/min`).
 * This is a fixed window count within the process of product responsibilities, not a shared package capability; the total quota for multiple instances is managed by the deployment side guardian.
 */
export interface SpeechSessionRateLimiter {
  consume():
    | { readonly allowed: true }
    | { readonly allowed: false; readonly retryAfterSeconds: number };
  /** Clear the current window. The count within the process is accumulated across test cases, so the "number of times rejected" depends on the order in which it is written. */
  reset(): void;
}

export function createSpeechSessionRateLimiter(
  input: {
    readonly maxPerMinute?: number;
    readonly now?: () => number;
  } = {},
): SpeechSessionRateLimiter {
  const maxPerMinute = input.maxPerMinute ?? 120;
  const now = input.now ?? Date.now;
  let windowStartedAt = now();
  let observedAt = windowStartedAt;
  let count = 0;

  return {
    consume() {
      // The observed maximum time constitutes a monotonic logical clock; system clock rewinding cannot restore the consumed waiting time.
      const current = Math.max(now(), observedAt);
      observedAt = current;
      if (current - windowStartedAt >= 60_000) {
        windowStartedAt = current;
        count = 0;
      }
      if (count >= maxPerMinute) {
        return {
          allowed: false,
          retryAfterSeconds: Math.max(1, Math.ceil((windowStartedAt + 60_000 - current) / 1_000)),
        };
      }
      count += 1;
      return { allowed: true };
    },
    reset() {
      windowStartedAt = now();
      observedAt = windowStartedAt;
      count = 0;
    },
  };
}
