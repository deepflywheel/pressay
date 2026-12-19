import { randomUUID } from 'node:crypto';
import { getPool, type DbClient } from '../platform/db/database.js';

interface CommandRequestRow {
  request_digest: string;
  completed_at: Date | string | null;
}

export type CommandRequestLookup =
  | { readonly kind: 'missing' }
  | { readonly kind: 'mismatch' }
  | { readonly kind: 'known'; readonly completed: boolean };

async function read(
  userId: string,
  requestId: string,
  digest: string,
): Promise<CommandRequestLookup> {
  const found = await getPool().query<CommandRequestRow>(
    `SELECT request_digest, completed_at FROM command_requests
      WHERE user_id = $1 AND request_id = $2`,
    [userId, requestId],
  );
  const row = found.rows[0];
  if (!row) return { kind: 'missing' };
  if (row.request_digest !== digest) return { kind: 'mismatch' };
  return { kind: 'known', completed: row.completed_at !== null };
}

export const commandRequestRepository = {
  lookup: read,
  async claim(userId: string, requestId: string, digest: string): Promise<CommandRequestLookup> {
    await getPool().query(
      `INSERT INTO command_requests
         (user_id, request_id, request_digest, created_at, completed_at)
       VALUES ($1, $2, $3, $4, NULL)
       ON CONFLICT (user_id, request_id) DO NOTHING`,
      [userId, requestId, digest, new Date()],
    );
    return read(userId, requestId, digest);
  },
  async acquire(
    userId: string,
    requestId: string,
    digest: string,
    durationMs: number,
  ): Promise<string | null> {
    const executionId = randomUUID();
    const result = await getPool().query(
      `UPDATE command_requests SET execution_id=$4, lease_until=clock_timestamp()+$5::interval
       WHERE user_id=$1 AND request_id=$2 AND request_digest=$3 AND completed_at IS NULL
       AND (lease_until IS NULL OR lease_until <= clock_timestamp())`,
      [userId, requestId, digest, executionId, durationMs + ' milliseconds'],
    );
    return result.rowCount ? executionId : null;
  },
  async release(userId: string, requestId: string, executionId: string): Promise<void> {
    await getPool().query(
      'UPDATE command_requests SET execution_id=NULL,lease_until=NULL WHERE user_id=$1 AND request_id=$2 AND execution_id=$3',
      [userId, requestId, executionId],
    );
  },
  async complete(
    userId: string,
    requestId: string,
    digest: string,
    executionId: string,
    db: DbClient = getPool(),
  ): Promise<void> {
    const result = await db.query(
      `UPDATE command_requests SET completed_at=clock_timestamp(),execution_id=NULL,lease_until=NULL
       WHERE user_id=$1 AND request_id=$2 AND request_digest=$3 AND execution_id=$4`,
      [userId, requestId, digest, executionId],
    );
    if (!result.rowCount) throw new Error('Command execution lease lost');
  },
};
