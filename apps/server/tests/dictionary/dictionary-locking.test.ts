import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';

process.env['NODE_ENV'] = 'development';

import type { Pool } from 'pg';

import { dictionaryRepository } from '../../src/data-access/dictionary.repository.js';
import { userRepository } from '../../src/data-access/user.repository.js';
import { __setPoolForTests } from '../../src/platform/db/database.js';
import {
  startEmbeddedPostgres,
  type EmbeddedPostgresDatabase,
} from '../helpers/embedded-postgres.js';

let database: EmbeddedPostgresDatabase;
let pool: Pool;

beforeAll(async () => {
  database = await startEmbeddedPostgres();
  pool = database.pool;
  __setPoolForTests(pool);
}, 60_000);

afterAll(async () => {
  __setPoolForTests(null);
  await database.stop();
}, 60_000);

describe('词典状态锁边界', () => {
  it('单轮分批回收超过 100 个账户，删除前批数据不导致后续账户跳过', async () => {
    const stale = new Date(Date.now() - 91 * 86_400_000).toISOString();
    const ids = Array.from({ length: 205 }, () => randomUUID());
    try {
      // Prepare stock accounts; this case verifies that the dictionary is recovered in batches, without repeated execution of 205 registrations and RSA key generation.
      await pool.query(
        `INSERT INTO users(id,email,plan,created_at)
        SELECT id,'dictionary-batch-' || ordinal || '@pressay.ai','free',now()
        FROM unnest($1::uuid[]) WITH ORDINALITY AS batch(id,ordinal)`,
        [ids],
      );
      await pool.query(
        `INSERT INTO user_preferences(user_id,updated_at)
        SELECT id,now() FROM unnest($1::uuid[]) AS batch(id)`,
        [ids],
      );
      for (const id of ids) {
        await dictionaryRepository.merge(id, [
          {
            id: 'expired',
            word: '过期',
            source: 'manual',
            heardAs: [],
            frequencyUsed: 0,
            lastUsedAt: null,
            pinned: false,
            createdAt: stale,
            modifiedAt: stale,
            deletedAt: stale,
            revision: null,
          },
        ]);
      }
      await dictionaryRepository.pruneExpired();

      expect(
        (
          await pool.query('SELECT 1 FROM dictionary_entries WHERE user_id = ANY($1::uuid[])', [
            ids,
          ])
        ).rows,
      ).toEqual([]);

      const states = await pool.query(
        'SELECT revision, pruned_revision FROM dictionary_sync_states WHERE user_id = ANY($1::uuid[])',
        [ids],
      );

      expect(states.rows).toHaveLength(205);
      expect(
        states.rows.every((row) => Number(row.revision) === 1 && Number(row.pruned_revision) === 1),
      ).toBe(true);
    } finally {
      await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [ids]);
    }
  });

  it('回收线更新失败时，物理删除在同一事务中回滚', async () => {
    const user = await userRepository.findOrCreateByEmail('dictionary-prune-rollback@pressay.ai');
    const stale = new Date(Date.now() - 91 * 86_400_000).toISOString();
    await dictionaryRepository.merge(user.id, [
      {
        id: 'rollback',
        word: '保留',
        source: 'manual',
        heardAs: [],
        frequencyUsed: 0,
        lastUsedAt: null,
        pinned: false,
        createdAt: stale,
        modifiedAt: stale,
        deletedAt: stale,
        revision: null,
      },
    ]);
    await pool.query(`CREATE FUNCTION reject_dictionary_prune() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'prune failure'; END $$`);
    await pool.query(`CREATE TRIGGER reject_dictionary_prune BEFORE UPDATE OF pruned_revision
      ON dictionary_sync_states FOR EACH ROW EXECUTE FUNCTION reject_dictionary_prune()`);
    try {
      await expect(dictionaryRepository.pruneExpired()).rejects.toThrow('prune failure');
      expect((await dictionaryRepository.pull(user.id, 0)).entries.map((row) => row.id)).toEqual([
        'rollback',
      ]);

      const state = await pool.query(
        'SELECT pruned_revision FROM dictionary_sync_states WHERE user_id = $1',
        [user.id],
      );

      expect(Number(state.rows[0].pruned_revision)).toBe(0);
    } finally {
      await pool.query('DROP TRIGGER reject_dictionary_prune ON dictionary_sync_states');
      await pool.query('DROP FUNCTION reject_dictionary_prune()');
      await userRepository.deleteAccount(user.id);
    }
  });

  it('两轮后台回收与同步并发时，活词不丢失且回收线不超过当前序号', async () => {
    const user = await userRepository.findOrCreateByEmail('dictionary-prune-race@pressay.ai');
    const stale = new Date(Date.now() - 91 * 86_400_000).toISOString();
    const entry = {
      id: 'race',
      word: '恢复',
      source: 'manual' as const,
      heardAs: [],
      frequencyUsed: 0,
      lastUsedAt: null,
      pinned: false,
      createdAt: stale,
      modifiedAt: stale,
      deletedAt: stale,
      revision: null,
    };
    await dictionaryRepository.merge(user.id, [entry]);
    await Promise.all([
      dictionaryRepository.pruneExpired(),
      dictionaryRepository.pruneExpired(),
      dictionaryRepository.merge(user.id, [
        { ...entry, modifiedAt: new Date().toISOString(), deletedAt: null },
      ]),
    ]);
    const result = await dictionaryRepository.pull(user.id, 0);

    expect(result.entries).toHaveLength(1);
    expect(result.entries[0]?.deletedAt).toBeNull();
    expect(result.revision).toBe(2);
    await userRepository.deleteAccount(user.id);
  });

  it('[dictionary-sync-state.lock-isolated] User 行被锁时词典写入仍可取得自己的状态锁', async () => {
    const user = await userRepository.findOrCreateByEmail('dictionary-state-lock@pressay.ai');
    // First complete the lazy creation, and narrow the scope of this test case to the lock boundary of the stable state number assignment.
    const entry = {
      id: 'locked',
      word: '词条',
      source: 'manual' as const,
      heardAs: [],
      frequencyUsed: 0,
      lastUsedAt: null,
      pinned: false,
      createdAt: new Date().toISOString(),
      modifiedAt: new Date().toISOString(),
      deletedAt: null,
      revision: null,
    };
    await dictionaryRepository.merge(user.id, [entry]);

    const userLock = await pool.connect();
    try {
      await userLock.query('BEGIN');
      await userLock.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [user.id]);
      const result = await Promise.race([
        dictionaryRepository.merge(user.id, [{ ...entry, frequencyUsed: 1 }]),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('词典写入被 User 行锁阻塞')), 1_000),
        ),
      ]);

      expect(result[0]?.frequencyUsed).toBe(1);
    } finally {
      await userLock.query('ROLLBACK');
      userLock.release();
    }
  });

  it('真实只读连接可拉取；持有回收状态锁时 GET 仍返回已提交的完整快照', async () => {
    const user = await userRepository.findOrCreateByEmail('dictionary-read-only@pressay.ai');
    const stale = new Date(Date.now() - 91 * 86_400_000).toISOString();
    await dictionaryRepository.merge(user.id, [
      {
        id: 'expired',
        word: '词条',
        source: 'manual',
        heardAs: [],
        frequencyUsed: 0,
        lastUsedAt: null,
        pinned: false,
        createdAt: stale,
        modifiedAt: stale,
        deletedAt: stale,
        revision: null,
      },
    ]);
    const writer = await pool.connect();
    const reader = await pool.connect();
    try {
      await writer.query('BEGIN');
      await writer.query('SELECT 1 FROM dictionary_sync_states WHERE user_id = $1 FOR UPDATE', [
        user.id,
      ]);
      await writer.query('DELETE FROM dictionary_entries WHERE user_id = $1', [user.id]);
      await writer.query(
        'UPDATE dictionary_sync_states SET pruned_revision = revision WHERE user_id = $1',
        [user.id],
      );
      await reader.query('BEGIN READ ONLY');
      await reader.query("SET LOCAL statement_timeout = '1000ms'");
      __setPoolForTests(reader as unknown as Pool);
      const before = await dictionaryRepository.pull(user.id, 0);

      expect(before.entries.map((row) => row.id)).toEqual(['expired']);
      expect(before.revision).toBe(1);
      await reader.query('COMMIT');
      await writer.query('COMMIT');

      expect((await dictionaryRepository.pull(user.id, 0)).entries).toEqual([]);
    } finally {
      __setPoolForTests(pool);
      await writer.query('ROLLBACK');
      await reader.query('ROLLBACK');
      writer.release();
      reader.release();
    }
  });
});
