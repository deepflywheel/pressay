import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import * as path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/**
 * Deriving a stable UUID from business elements to create an idempotent key.
 * Use this function instead of generating a new random key each time when there is no stable business ID (such as better-auth OTP callback).
 * Reattempts of the same business email should still be recorded in the same idempotent record.
 */
export function deriveMailIdempotencyKey(...parts: readonly [string, ...string[]]): string {
  if (parts.some((part) => part.length === 0)) {
    throw new Error('deriveMailIdempotencyKey 的业务要素不得为空');
  }
  const digest = createHash('sha256')
    .update(parts.map((part) => `${part.length}:${part}`).join('|'))
    .digest('hex');
  const variant = ((Number.parseInt(digest[16] ?? '0', 16) & 0x3) | 0x8).toString(16);
  return [
    digest.slice(0, 8),
    digest.slice(8, 12),
    `4${digest.slice(13, 16)}`,
    `${variant}${digest.slice(17, 20)}`,
    digest.slice(20, 32),
  ].join('-');
}

export type MailReservation =
  | { readonly kind: 'owner' }
  | { readonly kind: 'conflict' }
  | { readonly kind: 'inflight' }
  | { readonly kind: 'uncertain' }
  | {
      readonly kind: 'accepted';
      readonly messageId: string;
      readonly requestId: string;
    };

/** The commonalities between SQLite (synchronous, single-process) and PostgreSQL (asynchronous, cross-instance) in terms of idempotent storage. */
export interface MailIdempotencyStore {
  reserve(
    identityScope: string,
    key: string,
    payloadHash: string,
  ): MailReservation | Promise<MailReservation>;
  accept(
    identityScope: string,
    key: string,
    messageId: string,
    requestId: string,
  ): void | Promise<void>;
  release(identityScope: string, key: string): void | Promise<void>;
  markUncertain(identityScope: string, key: string): void | Promise<void>;
  close(): void | Promise<void>;
}

export class IdempotencyStore {
  readonly #database: DatabaseSync;

  constructor(file: string) {
    if (file !== ':memory:') mkdirSync(path.dirname(file), { recursive: true });
    this.#database = new DatabaseSync(file);
    this.#database.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS mail_idempotency (
        identity_scope TEXT NOT NULL,
        idempotency_key TEXT NOT NULL,
        payload_hash TEXT NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('processing', 'accepted')),
        message_id TEXT,
        request_id TEXT,
        retry_safe INTEGER NOT NULL DEFAULT 1 CHECK (retry_safe IN (0, 1)),
        created_at INTEGER NOT NULL,
        PRIMARY KEY (identity_scope, idempotency_key)
      );
    `);
    const columns = this.#database.prepare('PRAGMA table_info(mail_idempotency)').all() as Array<{
      name: string;
    }>;
    if (!columns.some((column) => column.name === 'retry_safe')) {
      this.#database.exec(
        'ALTER TABLE mail_idempotency ADD COLUMN retry_safe INTEGER NOT NULL DEFAULT 1',
      );
    }
  }

  reserve(identityScope: string, key: string, payloadHash: string): MailReservation {
    const expiresBefore = Date.now() - 24 * 60 * 60 * 1000;
    this.#database.exec('BEGIN IMMEDIATE');
    try {
      this.#database
        .prepare('DELETE FROM mail_idempotency WHERE created_at < ?')
        .run(expiresBefore);
      const inserted = this.#database
        .prepare(
          `INSERT OR IGNORE INTO mail_idempotency
           (identity_scope, idempotency_key, payload_hash, state, created_at)
           VALUES (?, ?, ?, 'processing', ?)`,
        )
        .run(identityScope, key, payloadHash, Date.now());
      if (inserted.changes === 1) {
        this.#database.exec('COMMIT');
        return { kind: 'owner' };
      }

      const row = this.#database
        .prepare(
          `SELECT payload_hash, state, message_id, request_id, retry_safe
           FROM mail_idempotency WHERE identity_scope = ? AND idempotency_key = ?`,
        )
        .get(identityScope, key) as
        | {
            payload_hash: string;
            state: 'processing' | 'accepted';
            message_id: string | null;
            request_id: string | null;
            retry_safe: number;
          }
        | undefined;
      this.#database.exec('COMMIT');
      if (!row || row.payload_hash !== payloadHash) return { kind: 'conflict' };
      if (row.state === 'processing') {
        return row.retry_safe === 0 ? { kind: 'uncertain' } : { kind: 'inflight' };
      }
      if (!row.message_id || !row.request_id) return { kind: 'inflight' };
      return { kind: 'accepted', messageId: row.message_id, requestId: row.request_id };
    } catch (error) {
      this.#database.exec('ROLLBACK');
      throw error;
    }
  }

  accept(identityScope: string, key: string, messageId: string, requestId: string): void {
    this.#database
      .prepare(
        `UPDATE mail_idempotency
         SET state = 'accepted', message_id = ?, request_id = ?
         WHERE identity_scope = ? AND idempotency_key = ?`,
      )
      .run(messageId, requestId, identityScope, key);
  }

  release(identityScope: string, key: string): void {
    this.#database
      .prepare(
        `DELETE FROM mail_idempotency
         WHERE identity_scope = ? AND idempotency_key = ? AND state = 'processing'`,
      )
      .run(identityScope, key);
  }

  markUncertain(identityScope: string, key: string): void {
    this.#database
      .prepare(
        `UPDATE mail_idempotency SET retry_safe = 0
         WHERE identity_scope = ? AND idempotency_key = ? AND state = 'processing'`,
      )
      .run(identityScope, key);
  }

  close(): void {
    this.#database.close();
  }
}
