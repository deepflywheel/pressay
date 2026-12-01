import { devlog } from './devlog';

export type LocalCleanupStatus = 'clear' | 'pending' | 'unavailable';

export interface AccountReclaimRuntime {
  listPendingAccountDeletions(): Promise<string[]>;
  deleteAccountData(ownerId: string): Promise<void>;
}

/** Only confirmed cancellation records are processed. If a failure occurs, the task is retained for continued processing in this process or next time. */
export async function reclaimPendingAccountDeletions(
  runtime: AccountReclaimRuntime,
  currentOwnerId: () => string | null,
  pending: Set<string> = new Set(),
): Promise<LocalCleanupStatus> {
  let listingFailed = false;
  try {
    for (const ownerId of await runtime.listPendingAccountDeletions()) pending.add(ownerId);
  } catch {
    listingFailed = true;
    devlog('warn', 'account.reclaim.list_failed', {});
  }
  for (const ownerId of pending) {
    if (ownerId === currentOwnerId()) continue;
    try {
      await runtime.deleteAccountData(ownerId);
      pending.delete(ownerId);
    } catch {
      devlog('error', 'account.reclaim.delete_failed', {});
    }
  }
  return pending.size > 0 ? 'pending' : listingFailed ? 'unavailable' : 'clear';
}
