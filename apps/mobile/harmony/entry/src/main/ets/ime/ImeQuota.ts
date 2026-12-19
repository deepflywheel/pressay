/**
 * Quota notices of the input method (Android `PressayVoiceClient.requestQuotaSnapshot` and
 * `PressayQuotaNoticePolicy`): read `/api/v1/me` before a run and again after it delivered; only the server's
 * `noticeLevel` decides, never a local ratio. A notice shows when the level went up during this run
 * (none -> low -> exhausted) and the main app has not already acknowledged that level for this period.
 */
import type { PressayStore } from '../pressay/PressayStore';
import { SUPPORTED_PROVIDER_IDS } from './ProviderAdapters';
import http from '@ohos.net.http';
import { API_BASE_URL } from './ImeVoiceSession';

export interface QuotaSnapshot {
  level: 'none' | 'low' | 'exhausted';
  periodEndsAt: string;
  /** Realtime quota (file recovery available): the free plan keeps working, only slower, once it runs out. */
  realtime: boolean;
  /** Words left this period, known only with a realtime quota. */
  remaining: number | null;
}

export interface QuotaNotice {
  level: 'low' | 'exhausted';
  periodEndsAt: string;
  remaining: number | null;
}

function rank(level: string): number {
  return level === 'low' ? 1 : level === 'exhausted' ? 2 : 0;
}

/** Best effort only. The server still checks quota and routing at the actual press. */
export async function prepareGrant(
  store: PressayStore,
  accessToken: string,
  clientHeader: string,
  preference: string,
): Promise<void> {
  const client = http.createHttp();
  try {
    const response = await client.request(`${API_BASE_URL}/api/v1/speech/runs/prepare-grant`, {
      method: http.RequestMethod.POST,
      header: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
        'X-DF-Client': clientHeader,
        'X-DF-Client-Capabilities': 'quota-backup',
      },
      extraData: JSON.stringify({
        preferredProviderId: preference,
        supportedProviderIds: SUPPORTED_PROVIDER_IDS,
      }),
      connectTimeout: 3000,
      readTimeout: 3000,
    });
    if (response.responseCode === 401) store.invalidateSession(accessToken, response.header);
  } finally {
    client.destroy();
  }
}

export function requestQuotaSnapshot(
  store: PressayStore,
  accessToken: string,
  clientHeader: string,
): Promise<QuotaSnapshot | null> {
  const client = http.createHttp();
  return client
    .request(`${API_BASE_URL}/api/v1/me`, {
      method: http.RequestMethod.GET,
      header: {
        Authorization: `Bearer ${accessToken}`,
        'X-DF-Client': clientHeader,
        'X-DF-Client-Capabilities': 'quota-backup',
      },
      expectDataType: http.HttpDataType.STRING,
      connectTimeout: 15_000,
      readTimeout: 15_000,
    })
    .then(
      (response) => {
        client.destroy();
        if (response.responseCode === 401) store.invalidateSession(accessToken, response.header);
        if (response.responseCode < 200 || response.responseCode >= 300) return null;
        try {
          return parseQuotaSnapshot(JSON.parse(String(response.result)) as Record<string, unknown>);
        } catch {
          return null;
        }
      },
      () => {
        client.destroy();
        return null;
      },
    );
}

export function parseQuotaSnapshot(payload: Record<string, unknown>): QuotaSnapshot | null {
  const capabilities = payload.speechFileCapabilities as Record<string, unknown> | undefined;
  const realtime = capabilities?.enabled === true;
  const quota = payload.quota as Record<string, unknown> | undefined;
  if (!quota) return null;
  const level = quota.noticeLevel;
  const periodEndsAt = typeof quota.periodEndsAt === 'string' ? quota.periodEndsAt : '';
  if ((level !== 'none' && level !== 'low' && level !== 'exhausted') || !periodEndsAt) return null;
  const limit = typeof quota.wordsLimitPerPeriod === 'number' ? quota.wordsLimitPerPeriod : -1;
  const used = typeof quota.wordsUsedThisPeriod === 'number' ? quota.wordsUsedThisPeriod : 0;
  return { level, periodEndsAt, realtime, remaining: realtime && limit > 0 ? limit - used : null };
}

/** `PressayQuotaNoticePolicy.afterDelivery`. */
export function quotaNoticeAfterDelivery(
  before: QuotaSnapshot | null,
  after: QuotaSnapshot | null,
  ownerId: string | null,
  acknowledgment: Record<string, unknown> | null,
): QuotaNotice | null {
  if (
    !before ||
    !after ||
    !ownerId ||
    before.periodEndsAt !== after.periodEndsAt ||
    before.realtime !== after.realtime ||
    (after.realtime && (after.level !== 'low' || (after.remaining ?? 0) <= 0)) ||
    rank(after.level) <= rank(before.level)
  )
    return null;
  if (
    acknowledgment &&
    acknowledgment.ownerId === ownerId &&
    acknowledgment.periodEndsAt === after.periodEndsAt &&
    rank(String(acknowledgment.level ?? '')) >= rank(after.level)
  )
    return null;
  return {
    level: after.level as 'low' | 'exhausted',
    periodEndsAt: after.periodEndsAt,
    remaining: after.remaining,
  };
}
