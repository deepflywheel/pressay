/**
 * Alarm count window deduplicated by account".
 *
 * This type of alert should answer "how many different accounts failed", so the same account is counted only once within the window: a user repeatedly retrying that should not be allowed to cause the phone to ring.
 * Duplication is only within the memory of this instance, and the account ID does not leave the process. In multiple instances, the same account may be counted multiple times, but a threshold is set based on the number of accounts to ensure sufficient capacity.
 */
const MAX_TRACKED_ACCOUNTS = 10_000;

export interface AlarmAccountDedupe {
  /** The account returns true the first time it appears in the window and is registered; it returns false repeatedly in the window. */
  readonly first: (userId: string, now?: number) => boolean;
  /** For testing only: Clear the deduplication window. */
  readonly reset: () => void;
}

export function createAlarmAccountDedupe(windowMs: number): AlarmAccountDedupe {
  const lastCountedAt = new Map<string, number>();
  return {
    first(userId, now = Date.now()) {
      const last = lastCountedAt.get(userId);
      if (last !== undefined && now - last < windowMs) return false;
      if (lastCountedAt.size >= MAX_TRACKED_ACCOUNTS) {
        for (const [account, at] of lastCountedAt)
          if (now - at >= windowMs) lastCountedAt.delete(account);
        if (lastCountedAt.size >= MAX_TRACKED_ACCOUNTS) lastCountedAt.clear();
      }
      lastCountedAt.set(userId, now);
      return true;
    },
    reset: () => lastCountedAt.clear(),
  };
}
