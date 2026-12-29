import { randomUUID } from 'node:crypto';

import {
  safeDiagnostics,
  ADMIN_FEEDBACK_PAGE_SIZE,
  FEEDBACK_ENTRY_SCHEMA,
  FEEDBACK_ENVIRONMENT_SCHEMA,
  type AdminFeedback,
  type AdminFeedbackQuery,
  type AdminFeedbackSummary,
  type CreateFeedbackBody,
  type FeedbackAudioState,
  type FeedbackAuditSnapshot,
  type FeedbackEntry,
  type FeedbackStatus,
} from '@pressay/contracts';
import type { PoolClient } from 'pg';

import { productRepository } from './product.repository.js';
import { getPool, withTransaction, type DbClient } from '../platform/db/database.js';

/** Retention period for feedback and recordings. */
export const FEEDBACK_RETENTION_MS = 90 * 24 * 60 * 60 * 1_000;
/** The uploaded recording has not been confirmed as orphaned during the period since submission. */
export const FEEDBACK_AUDIO_ORPHAN_MS = 24 * 60 * 60 * 1_000;
/** Daily submission limit per account; consistent across tasks, so calculated based on database count. */
export const FEEDBACK_DAILY_LIMIT = 50;

/** The recording object path is uniquely determined by the feedback id, and the path is not stored in the database. */
export function feedbackAudioKey(feedbackId: string): string {
  return `feedback/${feedbackId}.ogg`;
}

export interface FeedbackRow {
  readonly id: string;
  readonly userId: string;
  readonly audioState: FeedbackAudioState;
  readonly audioBytes: number | null;
}

export interface FeedbackActor {
  readonly id: string;
  readonly email: string;
}

interface SummaryRow {
  id: string;
  created_at: Date;
  email: string;
  platform: AdminFeedbackSummary['platform'];
  client_version: string;
  mode: AdminFeedbackSummary['mode'];
  entry_status: AdminFeedbackSummary['entryStatus'];
  message: string;
  audio_state: FeedbackAudioState;
  status: FeedbackStatus;
}

interface DetailRow extends SummaryRow {
  user_id: string;
  entry_json: unknown;
  environment_json: unknown;
  audio_bytes: number | null;
  resolved_at: Date | null;
  resolved_by_email: string | null;
}

const SUMMARY_COLUMNS = `f.id, f.created_at, u.email, f.platform, f.client_version, f.mode, f.entry_status,
  f.message, f.audio_state, f.status`;

const decodeJson = (value: unknown): unknown =>
  typeof value === 'string' ? JSON.parse(value) : value;

/**
 * Read the attached records. Lines written before the oral context are not marked with the `context` key: read as "null".
 * The remaining fields are handled according to the contract; the key is retained as it is, without modification here.
 */
function decodeEntry(value: unknown): FeedbackEntry {
  const raw = decodeJson(value);
  const legacy =
    typeof raw === 'object' && raw !== null && !Array.isArray(raw) && !('context' in raw);
  return FEEDBACK_ENTRY_SCHEMA.parse(legacy ? { ...raw, context: null } : raw);
}

function toSummary(row: SummaryRow): AdminFeedbackSummary {
  return {
    id: row.id,
    createdAt: row.created_at.toISOString(),
    email: row.email,
    platform: row.platform,
    clientVersion: row.client_version,
    mode: row.mode,
    entryStatus: row.entry_status,
    message: row.message,
    audioState: row.audio_state,
    status: row.status,
  };
}

async function insertAudit(
  client: PoolClient,
  input: {
    actor: FeedbackActor;
    targetUserId: string;
    targetEmail: string;
    action: 'feedback_audio_accessed' | 'feedback_deleted';
    snapshot: FeedbackAuditSnapshot;
    reason: string;
    now: Date;
  },
): Promise<void> {
  await client.query(
    `INSERT INTO admin_audit_logs
       (id, actor_user_id, actor_email, target_user_id, target_email, action,
        before_json, after_json, reason, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, NULL, $8, $9)`,
    [
      randomUUID(),
      input.actor.id,
      input.actor.email,
      input.targetUserId,
      input.targetEmail,
      input.action,
      JSON.stringify(input.snapshot),
      input.reason,
      input.now,
    ],
  );
}

export const feedbackRepository = {
  async find(id: string, db: DbClient = getPool()): Promise<FeedbackRow | null> {
    const result = await db.query<{
      id: string;
      user_id: string;
      audio_state: FeedbackAudioState;
      audio_bytes: number | null;
    }>('SELECT id, user_id, audio_state, audio_bytes FROM feedback WHERE id = $1', [id]);
    const row = result.rows[0];
    return row
      ? {
          id: row.id,
          userId: row.user_id,
          audioState: row.audio_state,
          audioBytes: row.audio_bytes,
        }
      : null;
  },

  /** Number of submissions made by this account in the past 24 hours, used for daily limits. */
  async countRecent(userId: string, now: Date): Promise<number> {
    const result = await getPool().query<{ total: string }>(
      'SELECT count(*) AS total FROM feedback WHERE user_id = $1 AND created_at > $2',
      [userId, new Date(now.getTime() - 24 * 60 * 60 * 1_000)],
    );
    return Number(result.rows[0]?.total ?? 0);
  },

  /**
   * Move one line down; do nothing if the same ID already exists.
   * The return value is the line after the database insertion—retries and concurrent submissions thus result in the same facts being obtained.
   */
  async insert(
    userId: string,
    body: CreateFeedbackBody,
    withAudio: boolean,
    now: Date,
  ): Promise<FeedbackRow | null> {
    return withTransaction(async (client) => {
      if (withAudio) {
        // A concurrent deletion may still own this row. Wait for its purge
        // registration to commit before deciding whether the key is reusable.
        await client.query('SELECT id FROM feedback WHERE id=$1 FOR UPDATE', [body.feedbackId]);
        const pending = await client.query(
          'SELECT 1 FROM feedback_audio_purges WHERE object_key=$1',
          [feedbackAudioKey(body.feedbackId)],
        );
        if (pending.rowCount) return null;
      }
      await client.query(
        `INSERT INTO feedback
         (id, user_id, message, entry_json, environment_json, platform, client_version, mode, entry_status,
          audio_state, audio_bytes, status, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'open', $12)
       ON CONFLICT (id) DO NOTHING`,
        [
          body.feedbackId,
          userId,
          body.message,
          JSON.stringify(body.entry),
          JSON.stringify(body.environment),
          body.environment.platform,
          body.environment.clientVersion,
          body.entry.inputMode ?? body.entry.mode,
          body.entry.status,
          withAudio ? 'pending' : 'none',
          withAudio ? body.audioBytes : null,
          now,
        ],
      );
      return this.find(body.feedbackId, client);
    });
  },

  async markAudioAttached(id: string, userId: string, bytes: number): Promise<boolean> {
    const updated = await getPool().query(
      `UPDATE feedback SET audio_state = 'attached'
       WHERE id=$1 AND user_id=$2 AND audio_state='pending' AND audio_bytes=$3
       AND NOT EXISTS (SELECT 1 FROM feedback_audio_purges WHERE object_key=$4)`,
      [id, userId, bytes, feedbackAudioKey(id)],
    );
    return updated.rowCount === 1;
  },

  async list(
    query: AdminFeedbackQuery,
  ): Promise<{ items: AdminFeedbackSummary[]; openCount: number; nextBefore: string | null }> {
    const conditions: string[] = [];
    const values: unknown[] = [];
    if (query.status !== 'all') {
      values.push(query.status);
      conditions.push(`f.status = $${values.length}`);
    }
    if (query.platform) {
      values.push(query.platform);
      conditions.push(`f.platform = $${values.length}`);
    }
    if (query.before) {
      values.push(new Date(query.before));
      conditions.push(`f.created_at < $${values.length}`);
    }
    values.push(ADMIN_FEEDBACK_PAGE_SIZE + 1);
    const rows = await getPool().query<SummaryRow>(
      `SELECT ${SUMMARY_COLUMNS}
       FROM feedback f JOIN users u ON u.id = f.user_id
       ${conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : ''}
       ORDER BY f.created_at DESC, f.id DESC
       LIMIT $${values.length}`,
      values,
    );
    const open = await getPool().query<{ total: string }>(
      "SELECT count(*) AS total FROM feedback WHERE status = 'open'",
    );
    const page = rows.rows.slice(0, ADMIN_FEEDBACK_PAGE_SIZE);
    return {
      items: page.map(toSummary),
      openCount: Number(open.rows[0]?.total ?? 0),
      nextBefore:
        rows.rows.length > ADMIN_FEEDBACK_PAGE_SIZE ? page.at(-1)!.created_at.toISOString() : null,
    };
  },

  async detail(id: string): Promise<AdminFeedback | null> {
    const result = await getPool().query<DetailRow>(
      `SELECT ${SUMMARY_COLUMNS}, f.user_id, f.entry_json, f.environment_json, f.audio_bytes, f.resolved_at, f.resolved_by_email
       FROM feedback f JOIN users u ON u.id = f.user_id WHERE f.id = $1`,
      [id],
    );
    const row = result.rows[0];
    if (!row) return null;
    const entry = decodeEntry(row.entry_json);
    // A recording id is authoritative. Never guess by timestamp, device or email.
    const eventId = entry.recordingId ?? entry.id;
    let linkedDiagnostics;
    if (/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(eventId) && row.user_id) {
      const sample = await productRepository.timingSample(eventId, row.user_id).catch(() => null);
      if (sample) {
        const {
          runDiagnostics,
          speechTrace,
          calls,
          asrFinishResult,
          asrFinishWaitMs,
          realtimeAsrResult,
          realtimeAsrFailureStep,
          realtimeGrantWaitMs,
          realtimeGrantAttempts,
          fileAsrResult,
          fileAsrFailureStep,
          fileAsrWaitMs,
          audioDurationMs,
          stopKeyToDeliveryMs,
          stopKeyToAsrFinishedMs,
          stopKeyToStopSentMs,
          stopSentToFinalReceivedMs,
          stopReceivedToFinalSendMs,
          finalReceivedToDeliveryMs,
          tailMs,
          settlementMs,
          outcome,
        } = sample;
        linkedDiagnostics = safeDiagnostics({
          schemaVersion: 1,
          runDiagnostics,
          speechTrace,
          asrFinishResult,
          asrFinishWaitMs,
          realtimeAsrResult,
          realtimeAsrFailureStep,
          realtimeGrantWaitMs,
          realtimeGrantAttempts,
          fileAsrResult,
          fileAsrFailureStep,
          fileAsrWaitMs,
          audioDurationMs,
          stopKeyToDeliveryMs,
          stopKeyToAsrFinishedMs,
          stopKeyToStopSentMs,
          stopSentToFinalReceivedMs,
          stopReceivedToFinalSendMs,
          finalReceivedToDeliveryMs,
          tailMs,
          settlementMs,
          outcome,
          refinement: calls?.map((call) => ({
            durationMs: Math.round(call.diagnostics?.durationMs ?? call.endMs - call.startMs),
            attempt: call.attempt,
            providerLatencyMs:
              call.diagnostics?.providerLatencyMs === undefined
                ? undefined
                : Math.round(call.diagnostics.providerLatencyMs),
            outcome: call.outcome,
          })),
        });
      }
    }
    return {
      ...toSummary(row),
      ...(linkedDiagnostics ? { linkedDiagnostics } : {}),
      entry,
      environment: FEEDBACK_ENVIRONMENT_SCHEMA.parse(decodeJson(row.environment_json)),
      audioBytes: row.audio_state === 'attached' ? row.audio_bytes : null,
      expiresAt: new Date(row.created_at.getTime() + FEEDBACK_RETENTION_MS).toISOString(),
      resolvedAt: row.resolved_at?.toISOString() ?? null,
      resolvedByEmail: row.resolved_by_email,
    };
  },

  async setStatus(
    id: string,
    status: FeedbackStatus,
    actor: FeedbackActor,
    now: Date,
  ): Promise<boolean> {
    const result = await getPool().query(
      `UPDATE feedback SET status = $2, resolved_at = $3, resolved_by_email = $4 WHERE id = $1`,
      [id, status, status === 'resolved' ? now : null, status === 'resolved' ? actor.email : null],
    );
    return (result.rowCount ?? 0) > 0;
  },

  /** Recorded one audio visit; returning null indicates no feedback available, `attached: false` indicates no playable recordings. */
  async recordAudioAccess(
    id: string,
    actor: FeedbackActor,
    now: Date,
  ): Promise<{ attached: boolean } | null> {
    return withTransaction(async (client) => {
      const target = await lockTarget(client, id);
      if (!target) return null;
      if (target.audioState !== 'attached') return { attached: false };
      await insertAudit(client, {
        actor,
        targetUserId: target.userId,
        targetEmail: target.email,
        action: 'feedback_audio_accessed',
        snapshot: { feedbackId: id, audioState: target.audioState },
        reason: '播放反馈录音',
        now,
      });
      return { attached: true };
    });
  },

  /** Delete one feedback: Record deletion, row deletion, and audit submission are the same tasks. */
  async deleteWithAudit(
    id: string,
    actor: FeedbackActor,
    reason: string,
    now: Date,
  ): Promise<boolean> {
    return withTransaction(async (client) => {
      const target = await lockTarget(client, id);
      if (!target) return false;
      if (target.audioState !== 'none') await queuePurge(client, [feedbackAudioKey(id)], now);
      await client.query('DELETE FROM feedback WHERE id = $1', [id]);
      await insertAudit(client, {
        actor,
        targetUserId: target.userId,
        targetEmail: target.email,
        action: 'feedback_deleted',
        snapshot: { feedbackId: id, audioState: target.audioState },
        reason,
        now,
      });
      return true;
    });
  },

  /** Expiration deletion and orphan recording recycling; only the database is updated, object cleanup is handled by `pendingPurges`. */
  async expire(now: Date): Promise<{ expired: number; orphaned: number }> {
    return withTransaction(async (client) => {
      const cutoff = new Date(now.getTime() - FEEDBACK_RETENTION_MS);
      const expired = await client.query<{ id: string; audio_state: FeedbackAudioState }>(
        'SELECT id, audio_state FROM feedback WHERE created_at < $1 FOR UPDATE',
        [cutoff],
      );
      await queuePurge(
        client,
        expired.rows
          .filter((row) => row.audio_state !== 'none')
          .map((row) => feedbackAudioKey(row.id)),
        now,
      );
      if (expired.rows.length > 0)
        await client.query('DELETE FROM feedback WHERE created_at < $1', [cutoff]);

      const orphanCutoff = new Date(now.getTime() - FEEDBACK_AUDIO_ORPHAN_MS);
      const orphans = await client.query<{ id: string }>(
        "SELECT id FROM feedback WHERE audio_state = 'pending' AND created_at < $1 FOR UPDATE",
        [orphanCutoff],
      );
      await queuePurge(
        client,
        orphans.rows.map((row) => feedbackAudioKey(row.id)),
        now,
      );
      if (orphans.rows.length > 0) {
        await client.query(
          "UPDATE feedback SET audio_state = 'none', audio_bytes = NULL WHERE audio_state = 'pending' AND created_at < $1",
          [orphanCutoff],
        );
      }
      return { expired: expired.rows.length, orphaned: orphans.rows.length };
    });
  },

  async allowUpload(id: string, userId: string): Promise<boolean> {
    // Revalidate after signing so no response can expose a URL issued after the purge window started.
    const found = await getPool().query(
      `SELECT 1 FROM feedback WHERE id=$1 AND user_id=$2 AND audio_state='pending'
       AND NOT EXISTS (SELECT 1 FROM feedback_audio_purges WHERE object_key=$3)`,
      [id, userId, feedbackAudioKey(id)],
    );
    return found.rows.length > 0;
  },

  async pendingPurges(db: DbClient, now: Date, limit = 100): Promise<string[]> {
    const result = await db.query<{ object_key: string }>(
      'SELECT object_key FROM feedback_audio_purges WHERE recheck_at IS NULL OR recheck_at <= $2 ORDER BY created_at ASC LIMIT $1',
      [limit, now],
    );
    return result.rows.map((row) => row.object_key);
  },

  async completePurge(
    db: DbClient,
    objectKey: string,
    now: Date,
    grantSeconds: number,
  ): Promise<void> {
    // Every exposed grant predates deletion. Leave one orphan window for in-flight PUTs.
    await db.query(
      `WITH finalized AS (
        DELETE FROM feedback_audio_purges WHERE object_key = $1 AND recheck_at <= $2
      )
      UPDATE feedback_audio_purges SET recheck_at = GREATEST(created_at, $2::timestamptz) + $3::interval
      WHERE object_key = $1 AND recheck_at IS NULL`,
      [objectKey, now, String(FEEDBACK_AUDIO_ORPHAN_MS + grantSeconds * 1000) + ' milliseconds'],
    );
  },
};

async function lockTarget(
  client: PoolClient,
  id: string,
): Promise<{ userId: string; email: string; audioState: FeedbackAudioState } | null> {
  const result = await client.query<{
    user_id: string;
    email: string;
    audio_state: FeedbackAudioState;
  }>(
    `SELECT f.user_id, u.email, f.audio_state
     FROM feedback f JOIN users u ON u.id = f.user_id WHERE f.id = $1 FOR UPDATE OF f`,
    [id],
  );
  const row = result.rows[0];
  return row ? { userId: row.user_id, email: row.email, audioState: row.audio_state } : null;
}

async function queuePurge(client: PoolClient, keys: readonly string[], now: Date): Promise<void> {
  for (const key of keys) {
    await client.query(
      'INSERT INTO feedback_audio_purges (object_key, created_at) VALUES ($1, $2) ON CONFLICT (object_key) DO NOTHING',
      [key, now],
    );
  }
}
