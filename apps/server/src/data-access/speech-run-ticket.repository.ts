import { createHash } from 'node:crypto';

import type { Pool, PoolClient } from 'pg';

import {
  nextAdmission,
  type HandshakeBudget,
  admit,
  RESERVATION_MS,
  type Admission,
  type AdmissionRow,
  type AdmissionRequest,
  type Credential,
} from './speech-admission.js';
import { getPool } from '../platform/db/database.js';

/** One redemption record per attempt. Only the first assignment of a reusable
 * credential contains ciphertext. Subsequent tickets reference its random ID. */
export interface SpeechRunTicketRecord {
  readonly ticket: string;
  readonly reservation?: string;
  readonly file?: boolean;
  readonly grantId?: string;
  readonly credential?: Credential;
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
  reserve(request: AdmissionRequest): Promise<Admission>;
  release(reservation: string): Promise<void>;
  preparedUntil(userId: string, scope: string): Promise<number | null>;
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
  redeem(ticket: string, budget?: HandshakeBudget): Promise<boolean>;
  close(ticket: string): Promise<void>;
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
  async function locked<T>(
    userId: string,
    work: (client: PoolClient, now: Date) => Promise<T>,
  ): Promise<T> {
    const client = await pool().connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(740005, hashtext($1))', [
        'speech:' + userId,
      ]);
      const time = await client.query<{ now: Date }>('SELECT clock_timestamp() AS now');
      const result = await work(client, time.rows[0]!.now);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
  return {
    async preparedUntil(userId, scope) {
      const result = await pool().query<{ expiry: Date | null }>(
        'SELECT max(expires_at) AS expiry FROM speech_run_tickets WHERE user_id=$1 AND grant_scope=$2 AND sealed_grant IS NOT NULL AND expires_at>clock_timestamp()',
        [userId, scope],
      );
      return result.rows[0]?.expiry?.getTime() ?? null;
    },
    async reserve(request) {
      return locked(request.userId, async (client, now) => {
        const rows = await client.query<AdmissionRow>(
          `SELECT coalesce(grant_id,ticket_hash) AS id, is_file AS file, redeemed_at IS NULL AS pending,
            (extract(epoch FROM expires_at)*1000)::float8 AS "expiresAt", grant_scope AS scope, sealed_grant AS sealed
           FROM speech_run_tickets WHERE user_id=$1 AND expires_at>$2 AND superseded_at IS NULL
           AND (redeemed_at IS NULL OR NOT credential_single_use)`,
          [request.userId, now],
        );
        const result = admit(request, rows.rows, now.getTime());
        if (result.kind === 'reserved') {
          await client.query(
            `INSERT INTO speech_run_tickets
            (ticket_hash,user_id,credential_single_use,expires_at,created_at,is_reservation,is_file,grant_id,grant_scope)
            VALUES ($1,$2,true,$3,$4,true,$5,$6,$7)`,
            [
              result.reservation,
              request.userId,
              new Date(now.getTime() + RESERVATION_MS),
              now,
              request.file,
              result.credential?.id ?? null,
              result.credential ? null : (request.scope ?? null),
            ],
          );
        }
        return result;
      });
    },
    async release(reservation) {
      await pool().query('DELETE FROM speech_run_tickets WHERE ticket_hash=$1 AND is_reservation', [
        reservation,
      ]);
    },
    async record(input) {
      // The claim and the final ticket change places atomically. A late issuer cannot
      // consume a new reservation or publish a key after its own claim timed out.
      const result = await pool().query(
        `WITH claimed AS (
           DELETE FROM speech_run_tickets WHERE ticket_hash=$12 AND user_id=$2
             AND is_reservation AND expires_at>clock_timestamp() RETURNING 1
         )
         INSERT INTO speech_run_tickets
           (ticket_hash,user_id,credential_single_use,expires_at,warm_slot,created_at,continuation_from_hash,retain_until,
            is_file,grant_id,grant_scope,sealed_grant)
         SELECT $1,$2,$3,$4,$5,clock_timestamp(),$6,$7,$8,$9,$10,$11
         WHERE $12::text IS NULL OR EXISTS (SELECT FROM claimed)
         ON CONFLICT (continuation_from_hash) DO NOTHING`,
        [
          digest(input.ticket),
          input.userId,
          input.credentialSingleUse,
          new Date(input.expiresAt),
          input.warmSlot ?? null,
          input.continuationFrom ? digest(input.continuationFrom) : null,
          input.retainUntil ? new Date(input.retainUntil) : null,
          input.file ?? false,
          input.grantId ?? null,
          input.credential?.scope ?? null,
          input.credential?.sealed ?? null,
          input.reservation ?? null,
        ],
      );
      if (result.rowCount !== 1) {
        if (input.continuationFrom) throw new SpeechTicketAlreadyContinued();
        throw new Error('Speech reservation expired');
      }
    },
    async countLive(userId) {
      const result = await pool().query<{ live: string }>(
        `SELECT count(DISTINCT coalesce(grant_id,ticket_hash)) AS live FROM speech_run_tickets
         WHERE user_id = $1 AND NOT is_file AND expires_at > clock_timestamp() AND superseded_at IS NULL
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
    async close(ticket) {
      await pool().query(
        'UPDATE speech_run_tickets SET active_until=NULL WHERE ticket_hash=$1 AND active_until IS NOT NULL',
        [digest(ticket)],
      );
    },
    async redeem(ticket, budget) {
      if (budget)
        return locked(budget.userId, async (client, now) => {
          const hash = digest(ticket);
          const valid = await client.query(
            'SELECT 1 FROM speech_run_tickets WHERE ticket_hash=$1 AND user_id=$2 AND redeemed_at IS NULL AND expires_at>$3 FOR UPDATE',
            [hash, budget.userId, now],
          );
          if (!valid.rowCount) return false;
          const state = await client.query<{ queued: string | null; active: string }>(
            `SELECT extract(epoch FROM max(budget_until))*1000 AS queued,
             count(distinct active_root) FILTER(WHERE active_until>$2 AND active_root<>$3) AS active
           FROM speech_run_tickets WHERE user_id=$1 AND (budget_until>$2 OR active_until>$2)`,
            [budget.userId, now, budget.root],
          );
          const row = state.rows[0]!;
          const next = nextAdmission(now.getTime(), Number(row.queued), Number(row.active), budget);
          await client.query(
            `UPDATE speech_run_tickets SET redeemed_at=$2,budget_until=to_timestamp($3::float8/1000),
          active_root=$4,active_until=$2::timestamptz + interval '12 minutes' WHERE ticket_hash=$1`,
            [hash, now, next, budget.root],
          );
          return true;
        });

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
        'UPDATE speech_run_tickets SET sealed_grant=NULL,grant_scope=NULL WHERE sealed_grant IS NOT NULL AND expires_at<=clock_timestamp()',
      );
      await pool().query(
        'DELETE FROM speech_run_tickets WHERE GREATEST(expires_at, retain_until, active_until,budget_until) <= clock_timestamp()',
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
