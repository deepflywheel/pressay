import { setImmediate as yieldToEventLoop } from 'node:timers/promises';

import {
  DICTIONARY_TOMBSTONE_RETENTION_DAYS,
  mergeDictionaryEntry,
  sameDictionaryContent,
  type DictionaryEntry,
  type DictionaryPull,
} from '@pressay/contracts';
import type { PoolClient, QueryResult } from 'pg';

import { getPool, withTransaction } from '../platform/db/database.js';

/**
 * Copies of the account dictionary converged together.
 *
 * Server is not the judge: When encountering the same id, call the `mergeDictionaryEntry` in the contract package that is **identical to that of the client**.
 * The choice between new and old is determined by `modifiedAt`, and the usage statistics are taken as a union. The only fact contributed by the server side is `revision`:
 * Allocate monotonically per account so clients can fetch incrementally and detect whether they are behind the tombstone reclamation cutoff.
 */

interface Row {
  id: string;
  word: string;
  source: DictionaryEntry['source'];
  heard_as: unknown;
  frequency_used: number;
  last_used_at: Date | null;
  pinned: boolean;
  created_at: Date;
  modified_at: Date;
  deleted_at: Date | null;
  revision: string | number;
}

const SELECT = `SELECT id, word, source, heard_as, frequency_used, last_used_at, pinned, created_at, modified_at, deleted_at, revision
                FROM dictionary_entries`;

function toEntry(row: Row): DictionaryEntry {
  return {
    id: row.id,
    word: row.word,
    source: row.source,
    createdAt: row.created_at.toISOString(),
    modifiedAt: row.modified_at.toISOString(),
    heardAs: Array.isArray(row.heard_as)
      ? row.heard_as.filter((form): form is string => typeof form === 'string')
      : [],
    frequencyUsed: row.frequency_used,
    lastUsedAt: row.last_used_at?.toISOString() ?? null,
    pinned: row.pinned,
    deletedAt: row.deleted_at?.toISOString() ?? null,
    // The bigint value returned by pg is a string; the serial number is within 2^53.
    revision: Number(row.revision),
  };
}

interface Counters {
  revision: number;
  prunedRevision: number;
}

/** Lazy creation and locking of dictionary state line: When two devices with the same account push simultaneously, serial numbers are allocated to avoid occupying the User line lock. */
async function lockCounters(client: PoolClient, userId: string): Promise<Counters> {
  await client.query(
    `INSERT INTO dictionary_sync_states (user_id)
     VALUES ($1)
     ON CONFLICT (user_id) DO NOTHING`,
    [userId],
  );
  const result = await client.query<{
    revision: string | number;
    pruned_revision: string | number;
  }>('SELECT revision, pruned_revision FROM dictionary_sync_states WHERE user_id = $1 FOR UPDATE', [
    userId,
  ]);
  const row = result.rows[0];
  if (!row) throw new Error('dictionary counters: user not found');
  return { revision: Number(row.revision), prunedRevision: Number(row.pruned_revision) };
}

/** Recycle expired tombstones and advance the recycling line; return the advanced recycling line. */
async function pruneTombstones(
  client: PoolClient,
  userId: string,
  counters: Counters,
  nowMs: number,
): Promise<number> {
  const cutoff = new Date(nowMs - DICTIONARY_TOMBSTONE_RETENTION_DAYS * 86_400_000);
  const expired = await client.query<{ revision: string | number }>(
    'SELECT revision FROM dictionary_entries WHERE user_id = $1 AND deleted_at IS NOT NULL AND deleted_at < $2',
    [userId, cutoff],
  );
  if (expired.rows.length === 0) return counters.prunedRevision;
  const horizon = expired.rows.reduce(
    (max, row) => Math.max(max, Number(row.revision)),
    counters.prunedRevision,
  );
  await client.query(
    'DELETE FROM dictionary_entries WHERE user_id = $1 AND deleted_at IS NOT NULL AND deleted_at < $2',
    [userId, cutoff],
  );
  await client.query('UPDATE dictionary_sync_states SET pruned_revision = $2 WHERE user_id = $1', [
    userId,
    horizon,
  ]);
  return horizon;
}

export const dictionaryRepository = {
  /**
   * Pull: If `since` is 0 or lower than the threshold, all lines are pulled; otherwise, only the lines that have been updated are pulled.
   * The single SELECT guarantee state corresponds to the same snapshot as the entry; the read path does not create state rows, nor does it hold row locks.
   */
  async pull(userId: string, since: number): Promise<DictionaryPull> {
    const result = await getPool().query<
      Row & { account_revision: string | number; pruned_revision: string | number }
    >(
      `SELECT e.*, s.revision AS account_revision, s.pruned_revision
       FROM dictionary_sync_states s
       LEFT JOIN dictionary_entries e ON e.user_id = s.user_id
         AND ($2 = 0 OR $2 < s.pruned_revision OR e.revision > $2)
       WHERE s.user_id = $1 ORDER BY e.revision`,
      [userId, since],
    );
    const state = result.rows[0];
    return {
      entries: result.rows.filter((row) => row.id !== null).map(toEntry),
      revision: Number(state?.account_revision ?? 0),
      full: since === 0 || since < Number(state?.pruned_revision ?? 0),
    };
  },

  /** Scan in batches by account cursor; share the account state lock with merge; delete and recycle the progress in the same transaction commit. */
  async pruneExpired(nowMs: number = Date.now()): Promise<void> {
    const cutoff = new Date(nowMs - DICTIONARY_TOMBSTONE_RETENTION_DAYS * 86_400_000);
    let afterUserId: string | null = null;
    while (true) {
      const accounts: QueryResult<{ user_id: string }> = await getPool().query(
        `SELECT DISTINCT user_id FROM dictionary_entries
         WHERE deleted_at IS NOT NULL AND deleted_at < $1
           AND ($2::uuid IS NULL OR user_id > $2::uuid)
         ORDER BY user_id LIMIT 100`,
        [cutoff, afterUserId],
      );
      for (const { user_id: userId } of accounts.rows) {
        await withTransaction(async (client) => {
          const state = await client.query<{
            revision: string | number;
            pruned_revision: string | number;
          }>(
            'SELECT revision, pruned_revision FROM dictionary_sync_states WHERE user_id = $1 FOR UPDATE',
            [userId],
          );
          const row = state.rows[0];
          // After the candidate scan, the account may have been deleted; the state of "recovery" cannot be recreated.
          if (!row) return;
          await pruneTombstones(
            client,
            userId,
            {
              revision: Number(row.revision),
              prunedRevision: Number(row.pruned_revision),
            },
            nowMs,
          );
        });
      }
      const last = accounts.rows.at(-1);
      if (!last || accounts.rows.length < 100) return;
      afterUserId = last.user_id;
      await yieldToEventLoop();
    }
  },

  /**
   * Merge a batch of entries and return their merged storage representation, with each entry having a newly assigned `revision`.
   * Batch processing in one transaction: The last participant reads the lines already committed by the previous participant and merges them, without overwriting the old data.
   */
  async merge(userId: string, incoming: readonly DictionaryEntry[]): Promise<DictionaryEntry[]> {
    const ids = incoming.map((entry) => entry.id);
    return withTransaction(async (client) => {
      const counters = await lockCounters(client, userId);
      const existing = await client.query<Row>(
        `${SELECT} WHERE user_id = $1 AND id = ANY($2::text[])`,
        [userId, ids],
      );
      const stored = new Map(existing.rows.map((row) => [row.id, toEntry(row)]));
      let revision = counters.revision;
      const merged: DictionaryEntry[] = [];
      for (const mine of incoming) {
        const theirs = stored.get(mine.id);
        const outcome = theirs ? mergeDictionaryEntry(mine, theirs) : mine;
        // After merging, it matches exactly the library: no writing, no advancing sequence numbers. Retries and replaying are thus truly idempotent, and no empty increments are created.
        if (theirs && sameDictionaryContent(outcome, theirs)) {
          merged.push(theirs);
          continue;
        }
        revision += 1;
        const next: DictionaryEntry = { ...outcome, revision };
        merged.push(next);
        await client.query(
          `INSERT INTO dictionary_entries
             (user_id, id, word, source, heard_as, frequency_used, last_used_at, pinned, created_at, modified_at, deleted_at, revision)
           VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9, $10, $11, $12)
           ON CONFLICT (user_id, id) DO UPDATE SET
             word = EXCLUDED.word,
             source = EXCLUDED.source,
             heard_as = EXCLUDED.heard_as,
             frequency_used = EXCLUDED.frequency_used,
             last_used_at = EXCLUDED.last_used_at,
             pinned = EXCLUDED.pinned,
             created_at = EXCLUDED.created_at,
             modified_at = EXCLUDED.modified_at,
             deleted_at = EXCLUDED.deleted_at,
             revision = EXCLUDED.revision`,
          [
            userId,
            next.id,
            next.word,
            next.source,
            JSON.stringify(next.heardAs),
            next.frequencyUsed,
            next.lastUsedAt === null ? null : new Date(next.lastUsedAt),
            next.pinned,
            new Date(next.createdAt),
            new Date(next.modifiedAt),
            next.deletedAt === null ? null : new Date(next.deletedAt),
            revision,
          ],
        );
      }
      if (revision !== counters.revision) {
        await client.query('UPDATE dictionary_sync_states SET revision = $2 WHERE user_id = $1', [
          userId,
          revision,
        ]);
      }
      return merged;
    });
  },
};
