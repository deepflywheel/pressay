import { createHash, randomBytes, randomUUID } from 'node:crypto';

import type { PoolClient } from 'pg';

import { getServerEnv } from '../config/env.js';
import { getPool } from '../platform/db/database.js';

/**
 * The session token is stored in the database as a SHA-256 digest.
 * When the library is read away, the attacker obtains an irreversible digest, not a token that can be directly used.
 * The website handoff-ticket.repository continues to use the same summary: The secret tickets issued by the server have only this one form of storage.
 */
export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export interface SessionRecord {
  readonly id: string;
  readonly userId: string;
  readonly token: string;
  readonly expiresAt: string;
}

interface SessionRow {
  id: string;
  user_id: string;
  expires_at: Date;
}

export const sessionRepository = {
  async consumeDeletionProof(client: PoolClient, userId: string, token: string, proof: string) {
    const consumed = await client.query(
      `UPDATE sessions SET deletion_hash=NULL, deletion_expires_at=NULL
 WHERE user_id=$1 AND token_hash=$2 AND deletion_hash=$3
 AND deletion_expires_at>clock_timestamp() AND expires_at>clock_timestamp()`,
      [userId, hashToken(token), hashToken(proof)],
    );
    return consumed.rowCount === 1
      ? { ok: true as const }
      : { ok: false as const, reason: 'expired' as const };
  },

  /** Only for Admin-specific authentication access; shares the transaction with verification code consumption, does not increase existing customer sessions. */
  async createAdmin(
    userId: string,
    ttlSeconds: number,
    client: PoolClient,
  ): Promise<SessionRecord> {
    const session = await sessionRepository.create(userId, Math.min(ttlSeconds, 7 * 86400), client);
    await client.query('UPDATE sessions SET admin_scope = true WHERE id = $1', [session.id]);
    return session;
  },
  async hasAdminScope(token: string): Promise<boolean> {
    const result = await getPool().query(
      `SELECT 1 FROM sessions WHERE token_hash = $1 AND admin_scope = true AND expires_at > clock_timestamp() AND created_at + interval '720 hours' > clock_timestamp() AND last_seen_at + interval '168 hours' > clock_timestamp()`,
      [hashToken(token)],
    );
    return result.rows.length > 0;
  },
  /** When a transaction client is passed in, it is conducted in the same transaction as verification code consumption and file creation. For the issuance path, refer to the auth/service.ts file. */
  async create(
    userId: string,
    ttlSeconds: number,
    client?: PoolClient,
    method: string | null = null,
  ): Promise<SessionRecord> {
    const id = randomUUID();
    const token = randomBytes(32).toString('base64url');
    const result = await (client ?? getPool()).query<SessionRow>(
      `INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at, last_seen_at,auth_method)
       VALUES ($1, $2, $3, statement_timestamp() + $4::interval, statement_timestamp(), statement_timestamp(),$5)
       RETURNING id, user_id, expires_at`,
      [id, userId, hashToken(token), `${ttlSeconds} seconds`, method],
    );

    return { id, userId, token, expiresAt: result.rows[0]!.expires_at.toISOString() };
  },

  /** PostgreSQL performs atomic verification and sliding window operations at once; even after row lock delays, the results must remain valid. Neither expiration nor revocation can revive the state. */
  async resolve(token: string): Promise<{ id: string; userId: string; expiresAt: string } | null> {
    return sessionRepository.resolveTokenHash(hashToken(token));
  },

  /**
   * Verify and slide window by token summary, with the same semantics as `resolve`.
   * For use by the party holding only the summary (the voice run ticket only encapsulates the summary of the issued session, not the token itself).
   */
  async resolveTokenHash(
    tokenHash: string,
  ): Promise<{ id: string; userId: string; expiresAt: string } | null> {
    const ttlSeconds = getServerEnv().AUTH_SESSION_TTL_SECONDS;
    const result = await getPool().query<SessionRow>(
      `UPDATE sessions
       SET last_seen_at = GREATEST(last_seen_at, statement_timestamp()),
           expires_at = CASE WHEN admin_scope THEN
             LEAST(created_at + interval '720 hours',
               GREATEST(LEAST(expires_at, last_seen_at + interval '168 hours'),
                 statement_timestamp() + LEAST($2::interval, interval '168 hours')))
             ELSE GREATEST(expires_at, statement_timestamp() + $2::interval) END
       WHERE token_hash = $1 AND expires_at > clock_timestamp()
         AND (NOT admin_scope OR (created_at + interval '720 hours' > clock_timestamp()
          AND last_seen_at + interval '168 hours' > clock_timestamp()))
       RETURNING id, user_id, expires_at`,
      [tokenHash, `${ttlSeconds} seconds`],
    );
    const row = result.rows[0];
    if (!row) return null;
    return { id: row.id, userId: row.user_id, expiresAt: row.expires_at.toISOString() };
  },

  async deletedWithAccount(token: string): Promise<boolean> {
    const result = await getPool().query(
      'SELECT 1 FROM account_deletion_receipts WHERE token_hash=$1',
      [hashToken(token)],
    );
    return result.rows.length > 0;
  },

  async revoke(token: string): Promise<void> {
    await getPool().query('DELETE FROM sessions WHERE token_hash = $1', [hashToken(token)]);
  },

  async deleteExpired(): Promise<void> {
    await getPool().query('DELETE FROM sessions WHERE expires_at <= clock_timestamp()');
  },
};
