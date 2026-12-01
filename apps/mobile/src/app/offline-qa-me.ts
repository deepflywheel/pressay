import { secondsSavedForWords, type GetMeResponse } from '@pressay/contracts';
import type { AccountFile } from '@pressay/local-storage';

const DEMO_WORDS = 1_882;
const DEMO_DURATION_MS = 767_881;

/**
 * Simulator network-disconnect fixture's `/v1/me` dummy:
 * Report `offlineQaFixture` only on the native side, never send requests; identity and preferences are retrieved from the local account cache.
 * Statistics and quota are fixed demonstration values, with the quota limit set to the default weekly word count for the Free plan.
 */
export function offlineQaMe(account: AccountFile): GetMeResponse | null {
  if (!account.preferences) return null;
  return {
    user: account.user,
    preferences: account.preferences,
    quota: {
      wordsUsedThisPeriod: DEMO_WORDS,
      wordsLimitPerPeriod: 50_000,
      periodEndsAt: '2099-01-05T00:00:00.000Z',
      noticeLevel: 'none',
    },
    stats: {
      totalRuns: 47,
      totalWords: DEMO_WORDS,
      secondsSaved: secondsSavedForWords(DEMO_WORDS),
      averageWordsPerMinute: Math.round(DEMO_WORDS / (DEMO_DURATION_MS / 60_000)),
      totalDurationMs: DEMO_DURATION_MS,
    },
    entitlement: { source: 'free' },
  };
}
