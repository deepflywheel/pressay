import { createHash } from 'node:crypto';

import type { Pool } from 'pg';

import { getPool } from '../platform/db/database.js';

/**
 * Voice conversion record for run bills.
 *
 * The ticket itself contains the ciphertext with all the necessary information for handshake, which can be decrypted by any instance; the only two things that must be shared across instances are:
 * One ticket can only be exchanged once, and each account also has a certain number of provider credentials that may still incur costs.
 * The production implementation is PostgreSQL, and the test case proxy runs under the same contract as tests/speech-runs/speech-run-ticket-store.test.ts.
 */
export interface SpeechRunTicketRecord {
  readonly ticket: string;
  readonly userId: string;
  /** Millisecond timestamp; the earlier expiration time between the ticket and the provider credentials. */
  readonly expiresAt: number;
  /** Whether the provider requires the credentials to be used once only; whether the quota remains after the exchange is decided. */
  readonly credentialSingleUse: boolean;
  /** Preheating tank identifier; cold issuance, alternate ticket replacement, and document tickets omitted. */
  readonly warmSlot?: string;
  readonly continuationFrom?: string;
  readonly retainUntil?: number;
}

export interface SpeechRunTicketLedger {
  record(input: SpeechRunTicketRecord): Promise<void>;
  /** The number of credentials that may still incur costs: those that have not expired and have not been redeemed, or those that have been redeemed but can be reused; those that have been replaced are not counted. */
  countLive(userId: string): Promise<number>;
  /** Number of credentials being replaced and still potentially costing: The criterion is the same as `countLive`, and only the rows that have been replaced are considered. */
  countSuperseded(userId: string): Promise<number>;
  /** Number of tickets that will be replaced with new preheated tickets: unredeemed, not expired, and not yet replaced. */
  countReplaceable(userId: string, warmSlot: string): Promise<number>;
  /** Record the unredeemed, non-expired, and unreplaced tickets as replaced, and return the row number; this does not affect the redemption. */
  supersede(userId: string, warmSlot: string): Promise<number>;
  /** Has this bill been reissued? Check before issuing provider credentials to avoid creating credentials that are destined to conflict. */
  isContinued(continuationFrom: string): Promise<boolean>;
  /** Confirm before returning that the ticket is still redeemable: other instances may have already redeemed it. */
  isRedeemable(ticket: string): Promise<boolean>;
  /** Exchange is invalid: Only successful if not exchanged and not expired. The concurrent exchange of all instances can only succeed once. */
  redeem(ticket: string): Promise<boolean>;
  /** Delete expired lines; multi-instance concurrent calls are harmless. */
  sweep(): Promise<void>;
  /** Clear all records. Used only for calling cases at boundaries. */
  reset(): Promise<void>;
}

/** Same digest format as the session token: Secrets issued by the server are stored in the database using SHA-256. */
function digest(ticket: string): string {
  return createHash('sha256').update(ticket).digest('hex');
}

export class SpeechTicketAlreadyContinued extends Error {}

export function createPostgresSpeechRunTicketLedger(
  pool: () => Pool = getPool,
): SpeechRunTicketLedger {
  return {
    async record(input) {
      const result = await pool().query(
        `INSERT INTO speech_run_tickets
           (ticket_hash, user_id, credential_single_use, expires_at, warm_slot, created_at, continuation_from_hash, retain_until)
         VALUES ($1, $2, $3, $4, $5, clock_timestamp(), $6, $7)
         ON CONFLICT (continuation_from_hash) DO NOTHING`,
        [
          digest(input.ticket),
          input.userId,
          input.credentialSingleUse,
          new Date(input.expiresAt),
          input.warmSlot ?? null,
          input.continuationFrom ? digest(input.continuationFrom) : null,
          input.retainUntil ? new Date(input.retainUntil) : null,
        ],
      );
      if (result.rowCount !== 1) throw new SpeechTicketAlreadyContinued();
    },
    async countLive(userId) {
      const result = await pool().query<{ live: string }>(
        `SELECT count(*) AS live FROM speech_run_tickets
         WHERE user_id = $1 AND expires_at > clock_timestamp() AND superseded_at IS NULL
           AND (redeemed_at IS NULL OR NOT credential_single_use)`,
        [userId],
      );
      return Number(result.rows[0]!.live);
    },
    async countSuperseded(userId) {
      const result = await pool().query<{ live: string }>(
        `SELECT count(*) AS live FROM speech_run_tickets
         WHERE user_id = $1 AND expires_at > clock_timestamp() AND superseded_at IS NOT NULL
           AND (redeemed_at IS NULL OR NOT credential_single_use)`,
        [userId],
      );
      return Number(result.rows[0]!.live);
    },
    async countReplaceable(userId, warmSlot) {
      const result = await pool().query<{ live: string }>(
        `SELECT count(*) AS live FROM speech_run_tickets
         WHERE user_id = $1 AND warm_slot = $2 AND expires_at > clock_timestamp()
           AND redeemed_at IS NULL AND superseded_at IS NULL`,
        [userId, warmSlot],
      );
      return Number(result.rows[0]!.live);
    },
    async supersede(userId, warmSlot) {
      const result = await pool().query(
        `UPDATE speech_run_tickets SET superseded_at = clock_timestamp()
         WHERE user_id = $1 AND warm_slot = $2 AND expires_at > clock_timestamp()
           AND redeemed_at IS NULL AND superseded_at IS NULL`,
        [userId, warmSlot],
      );
      return result.rowCount ?? 0;
    },
    async isContinued(continuationFrom) {
      const result = await pool().query(
        'SELECT 1 FROM speech_run_tickets WHERE continuation_from_hash = $1',
        [digest(continuationFrom)],
      );
      return result.rowCount === 1;
    },
    async isRedeemable(ticket) {
      const result = await pool().query(
        `SELECT 1 FROM speech_run_tickets
         WHERE ticket_hash = $1 AND redeemed_at IS NULL AND expires_at > clock_timestamp()`,
        [digest(ticket)],
      );
      return result.rowCount === 1;
    },
    async redeem(ticket) {
      // Conditional update means redemption: Under row lock, `redeemed_at` is updated, and for concurrent redemption, only one change is made to the row.
      const result = await pool().query(
        `UPDATE speech_run_tickets SET redeemed_at = clock_timestamp()
         WHERE ticket_hash = $1 AND redeemed_at IS NULL AND expires_at > clock_timestamp()`,
        [digest(ticket)],
      );
      return result.rowCount === 1;
    },
    async sweep() {
      await pool().query(
        'DELETE FROM speech_run_tickets WHERE GREATEST(expires_at, retain_until) <= clock_timestamp()',
      );
    },
    async reset() {
      await pool().query('DELETE FROM speech_run_tickets');
    },
  };
}

let ledger: SpeechRunTicketLedger = createPostgresSpeechRunTicketLedger();

export function speechRunTicketLedger(): SpeechRunTicketLedger {
  return ledger;
}

/** Replace non-library routing cases with contract proxies; return values are used for recovery. */
export function __setSpeechRunTicketLedgerForTests(
  next: SpeechRunTicketLedger,
): SpeechRunTicketLedger {
  const previous = ledger;
  ledger = next;
  return previous;
}
