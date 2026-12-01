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
import type { UserPlan } from './user.repository.js';

export interface AdminUserUsageRow {
  readonly id: string;
  readonly email: string;
  readonly plan: UserPlan;
  readonly createdAt: string;
  readonly lastActiveAt: string | null;
  readonly runsThisPeriod: number;
  readonly wordsThisPeriod: number;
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
  async listUserUsage(periodStart: string): Promise<AdminUserUsageRow[]> {
    const result = await getPool().query<{
      id: string;
      email: string;
      plan: UserPlan;
      created_at: Date;
      last_active_at: Date | null;
      runs_this_period: string | number;
      words_this_period: string | number;
      realtime_words_this_period: string | number;
      total_runs: string | number;
      total_words: string | number;
    }>(
      `SELECT u.id, u.email, u.plan, u.created_at,
              MAX(v.created_at) AS last_active_at,
              COUNT(CASE WHEN v.created_at >= $1 THEN 1 END) AS runs_this_period,
              COALESCE(SUM(CASE WHEN v.created_at >= $1 THEN v.word_count ELSE 0 END), 0) AS words_this_period,
              COALESCE(SUM(CASE WHEN v.realtime_period_start = $1 THEN v.word_count ELSE 0 END), 0) AS realtime_words_this_period,
              COUNT(v.id) AS total_runs,
              COALESCE(SUM(v.word_count), 0) AS total_words
       FROM users u
       LEFT JOIN usage_records v ON v.user_id = u.id
       GROUP BY u.id, u.email, u.plan, u.created_at
       ORDER BY realtime_words_this_period DESC, u.created_at DESC`,
      [new Date(periodStart)],
    );
    return result.rows.map((row) => ({
      id: row.id,
      email: row.email,
      plan: row.plan,
      createdAt: row.created_at.toISOString(),
      lastActiveAt: row.last_active_at ? row.last_active_at.toISOString() : null,
      runsThisPeriod: Number(row.runs_this_period),
      wordsThisPeriod: Number(row.words_this_period),
      realtimeWordsThisPeriod: Number(row.realtime_words_this_period),
      totalRuns: Number(row.total_runs),
      totalWords: Number(row.total_words),
    }));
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
