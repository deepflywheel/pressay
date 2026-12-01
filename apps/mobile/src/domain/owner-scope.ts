import type { OwnerGuard } from '@pressay/local-storage';

/**
 * Unified access for account-level asynchronous implementation.
 *
 * As long as there is only one await, a timer, or a retry between saving and actual execution, the owner may have changed.
 * Three conditions are required to be met:
 * - `guard.valid()`: Since the cache was updated, the auth binding has never changed—it only fails to prevent the same account from logging out and relogging in when compared to ownerId.
 *   The owner of the old snapshot exactly matches the new owner, so the old state is still marked with the newly loaded disk copy.
 * - `loadedOwner === guard.ownerId`: The memory projection indeed contains the directory of this owner.
 * -`accountLoaded`: The directory has been completely read already. However, it’s not enough to rely solely on this to avoid encountering errors during the loading process.
 *   At this point, the implementation means using a placeholder for login or overwriting the disk with an empty copy.
 */
export function canLandAccountAsync(input: {
  guard: OwnerGuard;
  loadedOwner: string | null;
  accountLoaded: boolean;
}): boolean {
  return (
    input.guard.valid() &&
    input.guard.ownerId !== null &&
    input.loadedOwner === input.guard.ownerId &&
    input.accountLoaded
  );
}
