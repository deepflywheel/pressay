import { randomUUID } from 'node:crypto';
import type {
  GrantSpeechFileBody,
  CompleteSpeechFileBody,
  SpeechFileTask,
} from '@pressay/contracts';
import { getPool, withTransaction } from '../platform/db/database.js';

export interface SpeechFileRow {
  id: string;
  user_id: string | null;
  request_id: string;
  provider: SpeechFileTask['provider'];
  model: string;
  mode: 'dictation' | 'command' | null;
  duration_ms: number | null;
  status: SpeechFileTask['status'];
  deadline_at: Date;
  expires_at: Date;
  grant_started_at: Date | null;
  next_poll_at: Date;
  lease_until: Date | null;
  lease_token: string | null;
  cost_recorded: boolean;
  settled: boolean;
  error_code: SpeechFileTask['errorCode'] | null;
  created_at: Date;
  updated_at: Date;
}
export interface FileReservation {
  userId: string;
  body: GrantSpeechFileBody;
  provider: SpeechFileTask['provider'];
  model: string;
  now: Date;
}
export const speechFileRepository = {
  async reserve(input: FileReservation): Promise<{ row: SpeechFileRow } | { error: 'conflict' }> {
    return withTransaction(async (db) => {
      // The account line is created serially with idempotence; the authorization and processing of different recordings are not restricted by each other's status.
      const owner = await db.query('SELECT id FROM users WHERE id=$1 FOR UPDATE', [input.userId]);
      if (!owner.rows[0]) return { error: 'conflict' };
      const existing = await db.query<SpeechFileRow>(
        'SELECT * FROM speech_file_tasks WHERE user_id=$1 AND request_id=$2',
        [input.userId, input.body.requestId],
      );
      if (existing.rows[0]) return { row: existing.rows[0] };
      const id = randomUUID();
      const expires = new Date(input.now.getTime() + 86_400_000);
      const deadline = new Date(input.now.getTime() + 60_000);
      const result = await db.query<SpeechFileRow>(
        `INSERT INTO speech_file_tasks
        (id,user_id,request_id,provider,model,status,deadline_at,expires_at,next_poll_at,created_at,updated_at)
        VALUES($1,$2,$3,$4,$5,'prepared',$6,$7,$8,$8,$8) RETURNING *`,
        [
          id,
          input.userId,
          input.body.requestId,
          input.provider,
          input.model,
          deadline,
          expires,
          input.now,
        ],
      );
      return { row: result.rows[0]! };
    });
  },
  async get(id: string, userId: string): Promise<SpeechFileRow | null> {
    return (
      (
        await getPool().query<SpeechFileRow>(
          "SELECT * FROM speech_file_tasks WHERE id=$1 AND user_id=$2 AND provider='elevenlabs'",
          [id, userId],
        )
      ).rows[0] ?? null
    );
  },
  async findByRequestId(userId: string, requestId: string): Promise<SpeechFileRow | null> {
    return (
      (
        await getPool().query<SpeechFileRow>(
          'SELECT * FROM speech_file_tasks WHERE user_id=$1 AND request_id=$2',
          [userId, requestId],
        )
      ).rows[0] ?? null
    );
  },
  async expireDirect(id: string, userId: string, now: Date): Promise<void> {
    await getPool().query(
      `UPDATE speech_file_tasks SET status='failed',error_code='expired',updated_at=$3,next_poll_at=$3
      WHERE id=$1 AND user_id=$2 AND status IN ('prepared','running') AND deadline_at<=$3`,
      [id, userId, now],
    );
  },
  async claimDirectGrant(id: string, userId: string, now: Date): Promise<SpeechFileRow | null> {
    return (
      (
        await getPool().query<SpeechFileRow>(
          `UPDATE speech_file_tasks SET status='running',grant_started_at=$3,
      deadline_at=$4,updated_at=$3 WHERE id=$1 AND user_id=$2 AND provider='elevenlabs'
      AND status='prepared' AND grant_started_at IS NULL AND deadline_at>$3 RETURNING *`,
          [id, userId, now, new Date(now.getTime() + 1_400_000)],
        )
      ).rows[0] ?? null
    );
  },
  async reportCompletion(
    id: string,
    userId: string,
    body: CompleteSpeechFileBody,
    now: Date,
  ): Promise<SpeechFileRow | null> {
    return withTransaction(async (db) => {
      const row = (
        await db.query<SpeechFileRow>(
          "SELECT * FROM speech_file_tasks WHERE id=$1 AND user_id=$2 AND provider='elevenlabs' FOR UPDATE",
          [id, userId],
        )
      ).rows[0];
      if (!row) return null;
      const reported = body.mode !== undefined && body.durationMs !== undefined;
      if (
        reported &&
        row.mode !== null &&
        (row.mode !== body.mode || row.duration_ms !== body.durationMs)
      )
        return null;
      const late = row.status === 'abandoned' || row.error_code === 'expired';
      const active = row.status === 'running' && row.deadline_at > now;
      if (body.status !== 'abandoned' && row.status !== body.status && !late && !active)
        return null;
      if (row.status === 'acknowledged' && body.status !== 'abandoned') return null;
      const status = body.status === 'abandoned' ? 'abandoned' : active ? body.status : row.status;
      const newMetering = reported && row.mode === null;
      // The new metering system makes tasks that have not been recorded yet reschedulable; the leases of old non-metering workers are invalidated accordingly.
      return (
        (
          await db.query<SpeechFileRow>(
            `UPDATE speech_file_tasks SET
        status=$3,mode=COALESCE(mode,$4),duration_ms=COALESCE(duration_ms,$5),
        error_code=CASE WHEN $6 THEN $7 ELSE error_code END,
        deadline_at=CASE WHEN $8 AND (status IN ('succeeded','failed','acknowledged') OR grant_started_at IS NULL) THEN $9 ELSE deadline_at END,
        settled=CASE WHEN $10 THEN false ELSE settled END,
        lease_token=CASE WHEN $10 THEN NULL ELSE lease_token END,lease_until=CASE WHEN $10 THEN NULL ELSE lease_until END,
        next_poll_at=$9,updated_at=$9 WHERE id=$1 AND user_id=$2 RETURNING *`,
            [
              id,
              userId,
              status,
              body.mode ?? null,
              body.durationMs ?? null,
              active,
              body.status === 'failed' ? 'upstream_failed' : null,
              body.status === 'abandoned',
              now,
              newMetering,
            ],
          )
        ).rows[0] ?? null
      );
    });
  },
  async due(now: Date): Promise<string[]> {
    const result = await getPool().query<{ id: string }>(
      `SELECT id FROM speech_file_tasks WHERE settled=false AND next_poll_at <= $1
      AND (lease_until IS NULL OR lease_until < $1) ORDER BY next_poll_at LIMIT 4`,
      [now],
    );
    return result.rows.map((row) => row.id);
  },
  async acquire(id: string, now: Date): Promise<SpeechFileRow | null> {
    // The backend is only responsible for final state and cost settlement; short-term leases can be taken over after the process exits.
    const result = await getPool().query<SpeechFileRow>(
      `UPDATE speech_file_tasks SET lease_token=$2,
      lease_until=$3
      WHERE id=$1 AND settled=false AND (lease_until IS NULL OR lease_until<$4) RETURNING *`,
      [id, randomUUID(), new Date(now.getTime() + 60_000), now],
    );
    return result.rows[0] ?? null;
  },
  async update(
    row: SpeechFileRow,
    patch: Partial<Pick<SpeechFileRow, 'status' | 'cost_recorded' | 'settled' | 'error_code'>>,
    now: Date,
  ): Promise<SpeechFileRow | null> {
    const next = { ...row, ...patch };
    const result = await getPool().query<SpeechFileRow>(
      `UPDATE speech_file_tasks SET
      status=CASE WHEN user_id IS NULL OR status='abandoned' THEN 'abandoned' WHEN status IN ('succeeded','failed','acknowledged') THEN status ELSE $3 END,
      cost_recorded=$4,settled=$5,error_code=CASE WHEN status IN ('succeeded','failed','acknowledged') THEN error_code ELSE $6 END,
      next_poll_at=$7,updated_at=$8 WHERE id=$1 AND lease_token=$2 RETURNING *`,
      [
        row.id,
        row.lease_token,
        next.status,
        next.cost_recorded,
        next.settled,
        next.error_code,
        new Date(now.getTime() + 5_000),
        now,
      ],
    );
    return result.rows[0] ?? null;
  },
  async release(row: SpeechFileRow, now: Date, delayMs = 5_000): Promise<void> {
    await getPool().query(
      'UPDATE speech_file_tasks SET lease_token=NULL,lease_until=NULL,next_poll_at=$3 WHERE id=$1 AND lease_token=$2',
      [row.id, row.lease_token, new Date(now.getTime() + delayMs)],
    );
  },
  async purge(now: Date): Promise<void> {
    // Retain seven-day idempotent records; unknown or pending tasks will never be discarded over time.
    await getPool().query(
      `DELETE FROM speech_file_tasks WHERE settled=true
      AND (user_id IS NULL OR created_at <= $1)`,
      [new Date(now.getTime() - 7 * 86_400_000)],
    );
  },
};
