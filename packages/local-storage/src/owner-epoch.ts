/**
 * Owner level.
 *
 * The account-level status can transition from "pending" to "active" as long as there is one await, a timer, or one retry between them.
 * The owner may have changed. Just comparing ownerId doesn't prevent the same account from logging out and then logging in again: The owner of the old snapshot
 * Just equal to the new owner, the old state is still marked with the newly loaded disk copy.
 *
 * Therefore, every change in binding—login, logout, account change, relogin with the same account—increases the level.
 * The asynchronous path takes a guard during caching, and it checks the validity() once before being written to memory or written back. If it is not valid, the entire operation is discarded.
 * This is the only implementation on the JS side (desktop main process, mobile JS layer); the Swift/Kotlin resident process is unaware of it.
 * Levels of the main process, which are isomorphic self-roots using "compare the owner in the currently read auth.json with the owner in the memory cache".
 */

export interface OwnerGuard {
  /** Save the current owner; null indicates no login at that time. */
  readonly ownerId: string | null;
  /** The binding since saving has never changed (relogin as the same account is also considered a change). */
  valid(): boolean;
}

export interface OwnerEpoch {
  /** Every change in the auth binding must be called, including when bound to the same owner; each call increments the level. */
  bind(ownerId: string | null): void;
  ownerId(): string | null;
  /** Captured during the asynchronous path in the cache; rechecked with valid() before execution. */
  guard(): OwnerGuard;
}

export function createOwnerEpoch(): OwnerEpoch {
  let epoch = 0;
  let boundOwnerId: string | null = null;
  return {
    bind(ownerId) {
      epoch += 1;
      boundOwnerId = ownerId;
    },
    ownerId() {
      return boundOwnerId;
    },
    guard() {
      const capturedEpoch = epoch;
      const capturedOwnerId = boundOwnerId;
      return {
        ownerId: capturedOwnerId,
        valid: () => epoch === capturedEpoch,
      };
    },
  };
}
