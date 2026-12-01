import { usageRecordRepository } from '../../data-access/usage-record.repository.js';
import type { UserAccount } from '../../data-access/user.repository.js';

/** New requests are only allowed based on the package amount. Operations that have already started will still be delivered and settled normally. */
export async function hasQuotaRemaining(user: UserAccount): Promise<boolean> {
  const quota = await usageRecordRepository.quota(user.id, user.plan);
  if (quota.wordsLimitPerPeriod === null || quota.wordsUsedThisPeriod < quota.wordsLimitPerPeriod)
    return true;
  return false;
}
