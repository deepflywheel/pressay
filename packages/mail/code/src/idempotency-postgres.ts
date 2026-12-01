import * as pg from 'pg';
import type { Pool, PoolClient } from 'pg';

import type { MailReservation } from './idempotency.js';

/** Retention period consistent with SQLite idempotent library: Records must be retained for at least 24 hours. */
const RETENTION_MS = 24 * 60 * 60 * 1000;

interface IdempotencyRow {
  payload_hash: string;
  state: 'processing' | 'accepted';
  message_id: string | null;
  request_id: string | null;
  retry_safe: boolean;
}

function classifyRow(row: IdempotencyRow, payloadHash: string): MailReservation {
  if (row.payload_hash !== payloadHash) return { kind: 'conflict' };
  if (row.state === 'processing') {
    return row.retry_safe ? { kind: 'inflight' } : { kind: 'uncertain' };
  }
  if (!row.message_id || !row.request_id) return { kind: 'inflight' };
  return { kind: 'accepted', messageId: row.message_id, requestId: row.request_id };
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && (error as { code?: unknown }).code === '23505'
  );
}

/**
 * PostgreSQL Idempotent Storage: Provides idempotent semantics across instances with multi-instance and rolling releases.
 * The table structure is created using the `CREATE TABLE IF NOT EXISTS` command, and can be shared with the product database.
 * Do not join the product migration chain; semantics are one-to-one corresponding with the SQLite version of IdempotencyStore.
 */
export class PostgresIdempotencyStore {
  readonly #pool: Pool;
  #ready: Promise<void> | null = null;

  /** If a connection string is provided, a custom pool will be created; if a pre-existing pool is used (such as the test memory-based Postgres), it will be directly utilized. */
  constructor(connection: string | Pool) {
    this.#pool =
      typeof connection === 'string'
        ? new pg.Pool({
            connectionString: connection,
            max: 3,
            application_name: 'df-mail-idempotency',
            options: '-c timezone=UTC',
          })
        : connection;
  }

  #ensureSchema(): Promise<void> {
    this.#ready ??= this.#pool
      .query(
        `CREATE TABLE IF NOT EXISTS mail_idempotency (
           identity_scope text NOT NULL,
           idempotency_key text NOT NULL,
           payload_hash text NOT NULL,
           state text NOT NULL CHECK (state IN ('processing', 'accepted')),
           message_id text,
           request_id text,
           retry_safe boolean NOT NULL DEFAULT true,
           created_at bigint NOT NULL,
           PRIMARY KEY (identity_scope, idempotency_key)
         )`,
      )
      .then(
        () => undefined,
        (error: unknown) => {
          // Table creation failed, no failure state cached; retry the next call.
          this.#ready = null;
          throw error;
        },
      );
    return this.#ready;
  }

  async reserve(identityScope: string, key: string, payloadHash: string): Promise<MailReservation> {
    await this.#ensureSchema();
    const client = await this.#pool.connect();
    try {
      await client.query('BEGIN');
      const reservation = await this.#reserveWithClient(client, identityScope, key, payloadHash);
      await client.query('COMMIT');
      return reservation;
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Retained original errors.
      }
      // Concurrent race condition: Another instance inserted a record with the same key in the "Search → Insert" window first.
      // Unique conflict, give way; reclassify according to existing records.
      if (isUniqueViolation(error)) {
        return this.#classifyExisting(identityScope, key, payloadHash);
      }
      throw error;
    } finally {
      client.release();
    }
  }

  async #reserveWithClient(
    client: PoolClient,
    identityScope: string,
    key: string,
    payloadHash: string,
  ): Promise<MailReservation> {
    const now = Date.now();
    await client.query('DELETE FROM mail_idempotency WHERE created_at < $1', [now - RETENTION_MS]);
    const existing = await client.query<IdempotencyRow>(
      `SELECT payload_hash, state, message_id, request_id, retry_safe
       FROM mail_idempotency WHERE identity_scope = $1 AND idempotency_key = $2`,
      [identityScope, key],
    );
    const row = existing.rows[0];
    if (row) return classifyRow(row, payloadHash);

    await client.query(
      `INSERT INTO mail_idempotency
         (identity_scope, idempotency_key, payload_hash, state, created_at)
       VALUES ($1, $2, $3, 'processing', $4)`,
      [identityScope, key, payloadHash, now],
    );
    return { kind: 'owner' };
  }

  async #classifyExisting(
    identityScope: string,
    key: string,
    payloadHash: string,
  ): Promise<MailReservation> {
    const result = await this.#pool.query<IdempotencyRow>(
      `SELECT payload_hash, state, message_id, request_id, retry_safe
       FROM mail_idempotency WHERE identity_scope = $1 AND idempotency_key = $2`,
      [identityScope, key],
    );
    const row = result.rows[0];
    // Conflict resolved and released again: Conservative processing as if it were still in flight, allowing the caller to retry the failed operation.
    if (!row) return { kind: 'inflight' };
    return classifyRow(row, payloadHash);
  }

  async accept(
    identityScope: string,
    key: string,
    messageId: string,
    requestId: string,
  ): Promise<void> {
    await this.#ensureSchema();
    await this.#pool.query(
      `UPDATE mail_idempotency
       SET state = 'accepted', message_id = $1, request_id = $2
       WHERE identity_scope = $3 AND idempotency_key = $4`,
      [messageId, requestId, identityScope, key],
    );
  }

  async release(identityScope: string, key: string): Promise<void> {
    await this.#ensureSchema();
    await this.#pool.query(
      `DELETE FROM mail_idempotency
       WHERE identity_scope = $1 AND idempotency_key = $2 AND state = 'processing'`,
      [identityScope, key],
    );
  }

  async markUncertain(identityScope: string, key: string): Promise<void> {
    await this.#ensureSchema();
    await this.#pool.query(
      `UPDATE mail_idempotency SET retry_safe = false
       WHERE identity_scope = $1 AND idempotency_key = $2 AND state = 'processing'`,
      [identityScope, key],
    );
  }

  async close(): Promise<void> {
    await this.#pool.end();
  }
}
