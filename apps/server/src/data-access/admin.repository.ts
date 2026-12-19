import {
  ADMIN_AUDIT_LOG_LIMIT,
  HISTORICAL_QUOTA_OVERRIDE_SNAPSHOT_SCHEMA,
  BILLING_OPERATION_AUDIT_SNAPSHOT_SCHEMA,
  FEATURE_FLAG_SNAPSHOT_SCHEMA,
  FEEDBACK_AUDIT_SNAPSHOT_SCHEMA,
  SPEECH_PROVIDER_POLICY_SNAPSHOT_SCHEMA,
  type AdminAuditLog,
} from '@pressay/contracts';

import type { z } from 'zod';

import { getPool } from '../platform/db/database.js';
import { getServerEnv } from '../config/env.js';
import {
  currentGrantCandidates,
  projectPaidEntitlement,
  type PaidGrantProjection,
} from './paid-entitlement.repository.js';

export interface AdminUserUsageRow {
  readonly id: string;
  readonly email: string;
  readonly pro: boolean;
  readonly createdAt: string;
  readonly lastActiveAt: string | null;
  readonly runsThisPeriod: number;
  readonly realtimeWordsThisPeriod: number;
  readonly totalRuns: number;
  readonly totalWords: number;
}

interface AdminAuditRow {
  id: string;
  actor_email: string;
  target_email: string | null;
  action: AdminAuditLog['action'];
  before_json: unknown;
  after_json: unknown;
  reason: string;
  created_at: Date;
}

/**
 * Snapshot parsed strictly according to the schema selected by `action`.
 *
 * `action` The type of structure for the snapshot has been determined. The approach is to "first try, then check the balance, and finally fill in based on the quota field".
 * It allows oneself to reserve three possible interpretations in the same line—when the guess is wrong, it doesn’t report an error, but simply quietly projects into another form.
 * Each action has only one valid shape; if it cannot be parsed, it is considered a defect, and null should be reported accordingly.
 *
 * The jsonb column is parsed into an object by the pg driver and returned; the tolerance for strings is implemented for memory optimization in Postgres testing.
 */
const AUDIT_SNAPSHOT_SCHEMA = {
  quota_override_set: HISTORICAL_QUOTA_OVERRIDE_SNAPSHOT_SCHEMA,
  quota_override_revoked: HISTORICAL_QUOTA_OVERRIDE_SNAPSHOT_SCHEMA,
  speech_policy_updated: SPEECH_PROVIDER_POLICY_SNAPSHOT_SCHEMA,
  billing_operation: BILLING_OPERATION_AUDIT_SNAPSHOT_SCHEMA,
  feedback_audio_accessed: FEEDBACK_AUDIT_SNAPSHOT_SCHEMA,
  feedback_deleted: FEEDBACK_AUDIT_SNAPSHOT_SCHEMA,
  feature_flag_updated: FEATURE_FLAG_SNAPSHOT_SCHEMA,
} as const satisfies Record<AdminAuditLog['action'], z.ZodTypeAny>;

export function auditSnapshotForAction(action: string, value: unknown): AdminAuditLog['before'] {
  if (value == null) return null;
  // The CHECK is listed, but the read side still does not assume that the action must be in the table: a failure to check the table results in an undefined state.
  // Directly `.safeParse` will throw a TypeError and cause the entire audit list to return a 500 error.
  // The invariant of this resource is precisely "it cannot be resolved, only making the field null without breaking the entire list."
  const schema = AUDIT_SNAPSHOT_SCHEMA[action as AdminAuditLog['action']];
  if (!schema) return null;
  const decoded = typeof value === 'string' ? safeJsonParse(value) : value;
  if (!decoded || typeof decoded !== 'object') return null;
  const parsed = schema.safeParse(decoded);
  return parsed.success ? (parsed.data as AdminAuditLog['before']) : null;
}

function safeJsonParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export const adminRepository = {
  async listUserUsage(periodStart: Date, now: Date): Promise<AdminUserUsageRow[]> {
    const grants = currentGrantCandidates(now);
    const result = await getPool().query<{
      id: string;
      email: string;
      beta: boolean;
      grants: PaidGrantProjection[] | null;
      created_at: Date;
      last_active_at: Date | null;
      runs_this_period: string | number;
      realtime_words_this_period: string | number;
      total_runs: string | number;
      total_words: string | number;
    }>(
      `WITH candidates AS (${grants.text}),
       paid AS (
         SELECT user_id, json_agg(c) AS grants FROM candidates c GROUP BY user_id
       ), usage_by_user AS (
         SELECT user_id, MAX(created_at) AS last_active_at,
                COUNT(*) FILTER (WHERE created_at >= $7) AS runs_this_period,
                SUM(word_count) FILTER (WHERE realtime_period_start = $7) AS realtime_words_this_period,
                COUNT(*) AS total_runs, SUM(word_count) AS total_words
         FROM usage_records GROUP BY user_id
       )
       SELECT u.id, u.email, u.created_at, v.last_active_at, p.grants,
              b.user_id IS NOT NULL AS beta,
              COALESCE(v.runs_this_period, 0) AS runs_this_period,
              COALESCE(v.realtime_words_this_period, 0) AS realtime_words_this_period,
              COALESCE(v.total_runs, 0) AS total_runs,
              COALESCE(v.total_words, 0) AS total_words
       FROM users u
       LEFT JOIN usage_by_user v ON v.user_id = u.id
       LEFT JOIN paid p ON p.user_id = u.id
       LEFT JOIN beta_pro_grants b ON $8 AND b.user_id = u.id
       ORDER BY realtime_words_this_period DESC, u.created_at DESC`,
      [...grants.values, periodStart, getServerEnv().PRESSAY_BETA_PRO_ENABLED],
    );
    return result.rows.map((row) => ({
      id: row.id,
      email: row.email,
      pro: row.beta || (row.grants !== null && projectPaidEntitlement(row.grants, now).active),
      createdAt: row.created_at.toISOString(),
      lastActiveAt: row.last_active_at ? row.last_active_at.toISOString() : null,
      runsThisPeriod: Number(row.runs_this_period),
      realtimeWordsThisPeriod: Number(row.realtime_words_this_period),
      totalRuns: Number(row.total_runs),
      totalWords: Number(row.total_words),
    }));
  },

  // This query returns one summary row. Only an account reaching the free limit
  // without Beta Pro needs the paid projection, never the entire user directory.
  async usageOverview(periodStart: Date, now: Date, freeLimit: number) {
    const grants = currentGrantCandidates(now);
    const activeCutoff = new Date(now.getTime() - 7 * 86_400_000);
    const result = await getPool().query<{
      total_users: string;
      active_users: string;
      runs_this_period: string;
      words_this_period: string;
      reached_limit: string;
      grants: PaidGrantProjection[][] | null;
    }>(
      `WITH candidates AS (${grants.text}),
       usage_by_user AS (
         SELECT user_id, MAX(created_at) AS last_active_at,
                COUNT(*) FILTER (WHERE created_at >= $7) AS runs,
                SUM(word_count) FILTER (WHERE created_at >= $7) AS words,
                SUM(word_count) FILTER (WHERE realtime_period_start = $7) AS realtime_words
         FROM usage_records
         WHERE created_at >= $9 OR realtime_period_start = $7
         GROUP BY user_id
       ), reached AS (
         SELECT v.user_id FROM usage_by_user v
         LEFT JOIN beta_pro_grants b ON $8 AND b.user_id = v.user_id
         WHERE v.realtime_words >= $10 AND b.user_id IS NULL
       ), paid AS (
         SELECT json_agg(c) AS grants FROM candidates c JOIN reached USING (user_id)
         GROUP BY c.user_id
       )
       SELECT (SELECT COUNT(*) FROM users) AS total_users,
              COUNT(*) FILTER (WHERE last_active_at >= $9) AS active_users,
              COALESCE(SUM(runs), 0) AS runs_this_period,
              COALESCE(SUM(words), 0) AS words_this_period,
              (SELECT COUNT(*) FROM reached) AS reached_limit,
              (SELECT json_agg(grants) FROM paid) AS grants
       FROM usage_by_user`,
      [
        ...grants.values,
        periodStart,
        getServerEnv().PRESSAY_BETA_PRO_ENABLED,
        activeCutoff,
        freeLimit,
      ],
    );
    const row = result.rows[0]!;
    const paid = (row.grants ?? []).filter((group) => projectPaidEntitlement(group, now).active);
    return {
      totalUsers: Number(row.total_users),
      activeUsersLast7Days: Number(row.active_users),
      runsThisPeriod: Number(row.runs_this_period),
      wordsThisPeriod: Number(row.words_this_period),
      quotaExhaustedUsers: Number(row.reached_limit) - paid.length,
    };
  },

  /** Number of accounts for which each provider ID is currently explicitly selected; auto is not included. */
  async countPreferredSpeechProviders(): Promise<Record<string, number>> {
    const result = await getPool().query<{
      preferred_speech_provider: string;
      total: string | number;
    }>(
      `SELECT preferred_speech_provider, COUNT(*) AS total
       FROM user_preferences WHERE preferred_speech_provider <> 'auto'
       GROUP BY preferred_speech_provider`,
    );
    return Object.fromEntries(
      result.rows.map((row) => [row.preferred_speech_provider, Number(row.total)]),
    );
  },

  async listAuditLogs(limit = ADMIN_AUDIT_LOG_LIMIT): Promise<AdminAuditLog[]> {
    const result = await getPool().query<AdminAuditRow>(
      `SELECT id, actor_email, target_email, action, before_json, after_json, reason, created_at
       FROM admin_audit_logs
       ORDER BY created_at DESC, id DESC
       LIMIT $1`,
      [limit],
    );
    return result.rows.map((row) => ({
      id: row.id,
      actorEmail: row.actor_email,
      targetEmail: row.target_email,
      action: row.action,
      before: auditSnapshotForAction(row.action, row.before_json),
      after: auditSnapshotForAction(row.action, row.after_json),
      reason: row.reason,
      createdAt: row.created_at.toISOString(),
    }));
  },
};
