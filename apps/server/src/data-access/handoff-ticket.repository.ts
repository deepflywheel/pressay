import { createHash, randomBytes } from 'node:crypto';

import { HANDOFF_TICKET_TTL_SECONDS } from '@pressay/contracts';
import type { PoolClient } from 'pg';

import { getPool } from '../platform/db/database.js';
import { hashToken } from './session.repository.js';

/**
 * One-time handoff ticket issued by the website for the desktop app.
 *
 * Same set of rules as Google Tickets: 32 bytes of randomness, only storing the SHA-256 digest, 60 seconds, deleted upon redemption.
 * The plaintext appears only once in the issued response and is then passed to the App via a deep-link fragment.
 */
export const handoffTicketRepository = {
  async issue(
    userId: string,
    now: Date = new Date(),
    codeChallenge?: string,
    sourceToken?: string,
  ): Promise<{ readonly ticket: string; readonly expiresAt: string }> {
    const ticket = randomBytes(32).toString('base64url');
    const expiresAt = new Date(now.getTime() + HANDOFF_TICKET_TTL_SECONDS * 1_000);
    // Clean up expired lines during issuance; the ticket only lasts for 60 seconds, not worth setting a timer for it.
    await getPool().query('DELETE FROM handoff_tickets WHERE expires_at <= $1', [now]);
    await getPool().query(
      `INSERT INTO handoff_tickets (ticket_hash, user_id, expires_at, created_at, code_challenge,auth_method)
       VALUES ($1, $2, $3, $4, $5,(SELECT auth_method FROM sessions WHERE token_hash=$6 AND user_id=$2))`,
      [
        hashToken(ticket),
        userId,
        expiresAt,
        now,
        codeChallenge ?? null,
        sourceToken ? hashToken(sourceToken) : null,
      ],
    );
    return { ticket, expiresAt: expiresAt.toISOString() };
  },

  /** Delete and read the account statement: Consecutive redemption is limited to one time only; any expired lines are considered non-existent. */
  async redeem(
    ticket: string,
    now: Date = new Date(),
    client?: PoolClient,
    codeVerifier?: string,
  ): Promise<{ user_id: string; auth_method: string | null } | null> {
    const result = await (client ?? getPool()).query<{
      user_id: string;
      auth_method: string | null;
    }>(
      'DELETE FROM handoff_tickets WHERE ticket_hash = $1 AND expires_at > $2 AND (code_challenge IS NULL OR code_challenge = $3) RETURNING user_id,auth_method',
      [
        hashToken(ticket),
        now,
        codeVerifier ? createHash('sha256').update(codeVerifier).digest('base64url') : null,
      ],
    );
    return result.rows[0] ?? null;
  },
};
