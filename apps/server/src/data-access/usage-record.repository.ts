import { randomUUID } from 'node:crypto';

import {
  secondsSavedForWords,
  type UsageQuota,
  type UsageRecordFeature,
  type UsageStats,
} from '@pressay/contracts';

import { getPool, type DbClient } from '../platform/db/database.js';
import { quotaPolicyRepository, type EffectiveQuotaPolicy } from './quota-policy.repository.js';

const QUOTA_LOW_NOTICE_RATIO = 0.8;
export const FREE_REALTIME_WEEKLY_WORDS = 5_000;

export function quotaNoticeLevel(
  wordsUsedThisPeriod: number,
  wordsLimitPerPeriod: number | null,
): UsageQuota['noticeLevel'] {
  if (wordsLimitPerPeriod === null) return 'none';
  if (wordsUsedThisPeriod >= wordsLimitPerPeriod) return 'exhausted';
  if (wordsUsedThisPeriod >= wordsLimitPerPeriod * QUOTA_LOW_NOTICE_RATIO) return 'low';
  return 'none';
}

/** The start point of the cycle is fixed to UTC Monday at 0:00, aligning with the quota reset time. */
function currentPeriodStart(now: Date): Date {
  const start = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0, 0),
  );
  // getUTCDay: 0 represents Sunday, which is converted to "number of days since the last Monday".
  const daysSinceMonday = (now.getUTCDay() + 6) % 7;
  start.setUTCDate(start.getUTCDate() - daysSinceMonday);
  return start;
}

export function currentUsagePeriod(now: Date = new Date()): {
  readonly start: Date;
  readonly end: Date;
} {
  const start = currentPeriodStart(now);
  return { start, end: new Date(start.getTime() + 7 * 24 * 3600 * 1000) };
}

export const usageRecordRepository = {
  /** Return whether it is a new insertion; return false if the same identical key already exists. The caller should not write the cost record for the same operation again. */
  async record(
    input: {
      userId: string;
      /** Measurement scope: Only functions with user quotas and statistics are allowed. */
      feature: UsageRecordFeature;
      /** Complete, stable raw transcription of the voice run in number of words; text operations without ASR are 0. */
      rawWordCount: number;
      wordCount: number;
      realtimePeriodStart?: string | undefined;
      realtimeRunId?: string | undefined;
      asrDurationMs: number;
      detectedLanguage: string | null;
      /** Voice processing using `speech:<runId>`, commands processed using `command:<requestId>` for deduplication; historical data `writing:` retained as is. */
      requestId: string;
    },
    db: DbClient = getPool(),
  ): Promise<boolean> {
    const id = randomUUID();
    const insert = (period: string | null, realtimeRunId: string | null) =>
      db.query(
        `INSERT INTO usage_records
         (id, user_id, feature, raw_word_count, word_count, asr_duration_ms, detected_language, created_at, request_id, realtime_period_start, realtime_run_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       ON CONFLICT DO NOTHING`,
        [
          id,
          input.userId,
          input.feature,
          input.rawWordCount,
          input.wordCount,
          input.asrDurationMs,
          input.detectedLanguage,
          createdAt,
          input.requestId,
          period,
          realtimeRunId,
        ],
      );
    const createdAt = new Date();
    const inserted = await insert(input.realtimePeriodStart ?? null, input.realtimeRunId ?? null);
    // It may continue to receive another server-side final state. It still retains the existing settlement facts, but the same voice task will only be deducted once the real-time quota.
    if (!inserted.rowCount && input.realtimeRunId) await insert(null, null);
    // Determined by the row id read back: Concurrency duplicates and replay occur on the same row, only the id written this time is considered a new record.
    const row = await db.query<{ id: string }>(
      'SELECT id FROM usage_records WHERE user_id = $1 AND request_id = $2',
      [input.userId, input.requestId],
    );
    return row.rows[0]?.id === id;
  },

  async quota(userId: string, plan: string, now: Date = new Date()): Promise<UsageQuota> {
    const period = currentUsagePeriod(now);
    const policy = await quotaPolicyRepository.effectivePolicy(userId, plan, now);

    const result = await getPool().query<{ words: string | number }>(
      'SELECT COALESCE(SUM(word_count), 0) AS words FROM usage_records WHERE user_id = $1 AND created_at >= $2',
      [userId, period.start],
    );

    const wordsUsedThisPeriod = Number(result.rows[0]?.words ?? 0);
    return {
      wordsUsedThisPeriod,
      wordsLimitPerPeriod: policy.limit,
      periodEndsAt: period.end.toISOString(),
      noticeLevel: quotaNoticeLevel(wordsUsedThisPeriod, policy.limit),
    };
  },

  async quotaForVoice(
    userId: string,
    source: EffectiveQuotaPolicy['source'],
    now: Date = new Date(),
  ): Promise<UsageQuota> {
    const period = currentUsagePeriod(now);
    const result = await getPool().query<{ words: string | number }>(
      'SELECT COALESCE(SUM(word_count), 0) AS words FROM usage_records WHERE user_id = $1 AND realtime_period_start = $2',
      [userId, period.start],
    );
    const wordsUsedThisPeriod = Number(result.rows[0]?.words ?? 0);
    const wordsLimitPerPeriod = source === 'pro' ? null : FREE_REALTIME_WEEKLY_WORDS;
    return {
      wordsUsedThisPeriod,
      wordsLimitPerPeriod,
      periodEndsAt: period.end.toISOString(),
      noticeLevel: quotaNoticeLevel(wordsUsedThisPeriod, wordsLimitPerPeriod),
    };
  },

  async quotaPolicy(
    userId: string,
    plan: string,
    now: Date = new Date(),
  ): Promise<EffectiveQuotaPolicy> {
    return quotaPolicyRepository.effectivePolicy(userId, plan, now);
  },

  /**
   * Home Insights: Count both spoken and instructed records—they are all handled by Pressay for the user
   * Written words; counts, duration, and average speed are only for spoken parts, no duration for spoken instructions is recorded.
   */
  async stats(userId: string): Promise<UsageStats> {
    const result = await getPool().query<{
      runs: string | number;
      words: string | number;
      raw_words: string | number;
      duration: string | number;
    }>(
      `SELECT COALESCE(SUM(CASE WHEN feature = 'dictate' THEN 1 ELSE 0 END), 0) AS runs,
              COALESCE(SUM(word_count), 0) AS words,
              COALESCE(SUM(CASE WHEN feature = 'dictate' THEN raw_word_count ELSE 0 END), 0) AS raw_words,
              COALESCE(SUM(CASE WHEN feature = 'dictate' THEN asr_duration_ms ELSE 0 END), 0) AS duration
       FROM usage_records WHERE user_id = $1 AND feature IN ('dictate', 'command')`,
      [userId],
    );
    const row = result.rows[0];

    const totalWords = Number(row?.words ?? 0);
    const rawWords = Number(row?.raw_words ?? 0);
    const totalDurationMs = Number(row?.duration ?? 0);
    const durationMinutes = totalDurationMs / 60_000;

    return {
      totalRuns: Number(row?.runs ?? 0),
      totalWords,
      totalDurationMs,
      secondsSaved: secondsSavedForWords(totalWords),
      averageWordsPerMinute:
        durationMinutes > 0 ? Number((rawWords / durationMinutes).toFixed(1)) : 0,
    };
  },
};
