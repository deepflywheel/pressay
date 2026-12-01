import { getPool } from '../platform/db/database.js';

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
  async complete(userId: string, requestId: string, digest: string): Promise<void> {
    await getPool().query(
      `UPDATE command_requests SET completed_at = $4
        WHERE user_id = $1 AND request_id = $2 AND request_digest = $3`,
      [userId, requestId, digest, new Date()],
    );
  },
};
