import { createHash, randomUUID } from 'node:crypto';

import type { Pool } from 'pg';
import { describe, expect, it } from 'vitest';

process.env['NODE_ENV'] = 'development';

import { withTransaction } from '../../../src/platform/db/database.js';
import {
  POSTGRES_MIGRATIONS,
  PRESSAY_SCHEMA_INCOMPATIBLE_CODE,
  listPendingPostgresMigrations,
  runPostgresMigrations,
} from '../../../src/platform/db/migrations.js';
import { usageRecordRepository } from '../../../src/data-access/usage-record.repository.js';
import { commandRequestRepository } from '../../../src/data-access/command-request.repository.js';
import { userRepository } from '../../../src/data-access/user.repository.js';
import { createEmptyDatabase, useIsolatedDatabase } from '../../helpers/postgres-test-db.js';

let pool: Pool;

useIsolatedDatabase(async (database) => {
  pool = database.pool;
});

async function createUser(email: string): Promise<string> {
  return (await userRepository.findOrCreateByEmail(email)).id;
}

describe('迁移链', () => {
  it('新库以非空 SHA-256 登记全部迁移，且幂等重放', async () => {
    const database = await createEmptyDatabase();
    try {
      await runPostgresMigrations(database.pool);
      const columns = await database.pool.query<{ is_nullable: string }>(
        `SELECT is_nullable FROM information_schema.columns
         WHERE table_schema = 'public'
           AND table_name = 'schema_migrations'
           AND column_name = 'checksum'`,
      );

      expect(columns.rows).toEqual([{ is_nullable: 'NO' }]);

      const applied = await database.pool.query<{ checksum: string; id: string }>(
        'SELECT id, checksum FROM schema_migrations',
      );
      const expected = POSTGRES_MIGRATIONS.map((migration) => ({
        checksum: createHash('sha256').update(JSON.stringify(migration.statements)).digest('hex'),
        id: migration.id,
      }));

      expect(applied.rows.sort((left, right) => left.id.localeCompare(right.id))).toEqual(
        expected.sort((left, right) => left.id.localeCompare(right.id)),
      );

      // Repeat execution should not report errors, nor should it result in duplicate registrations.
      await runPostgresMigrations(database.pool);
      const again = await database.pool.query<{ checksum: string; id: string }>(
        'SELECT id, checksum FROM schema_migrations',
      );

      expect(again.rows.sort((left, right) => left.id.localeCompare(right.id))).toEqual(
        applied.rows.sort((left, right) => left.id.localeCompare(right.id)),
      );
    } finally {
      await database.stop();
    }
  });

  it('从 0.8 登记表升级，删除未上线的 Pro 意向表并为已知历史补齐 checksum', async () => {
    const database = await createEmptyDatabase();
    try {
      await database.pool.query(
        `CREATE TABLE schema_migrations (
           id text PRIMARY KEY,
           applied_at timestamptz NOT NULL DEFAULT now()
         )`,
      );
      const releaseMigrationIndex = POSTGRES_MIGRATIONS.findIndex(
        (migration) => migration.id === '0010_release_0_9',
      );
      const legacyMigrations = POSTGRES_MIGRATIONS.slice(0, releaseMigrationIndex);

      expect(legacyMigrations.at(-1)?.id).toBe('0009_speech_provider_policy');
      for (const migration of legacyMigrations) {
        for (const statement of migration.statements) await database.pool.query(statement);
        await database.pool.query('INSERT INTO schema_migrations (id) VALUES ($1)', [migration.id]);
      }

      const userId = randomUUID();
      await database.pool.query(
        `INSERT INTO users (id, email, plan, locale, created_at, updated_at)
         VALUES ($1, 'legacy@pressay.ai', 'free', 'zh-CN',
                 '2020-01-02T03:04:05Z', '2021-02-03T04:05:06Z')`,
        [userId],
      );
      await database.pool.query(
        `INSERT INTO usage_records
           (id, user_id, mode, word_count, duration_ms, created_at, idempotency_key)
         VALUES
           ($1, $3, 'compose', 7, 1000, now(), NULL),
           ($2, $3, 'ask', 3, 0, now(), 'old-text-request')`,
        [randomUUID(), randomUUID(), userId],
      );
      await database.pool.query(
        `INSERT INTO text_processing_requests
           (user_id, text_request_id, request_digest, created_at)
         VALUES ($1, 'rewrite-legacy', 'digest', now())`,
        [userId],
      );
      await database.pool.query(
        `INSERT INTO email_otp_challenges
           (id, email, code_hash, attempts, expires_at, created_at)
         VALUES ($1, 'legacy@pressay.ai', 'hash', 0, now(), now())`,
        [randomUUID()],
      );
      await database.pool.query(
        `INSERT INTO pro_interests (email, locale, source, created_at, updated_at)
         VALUES ('legacy@pressay.ai', 'zh-CN', 'web', now(), now())`,
      );

      await runPostgresMigrations(database.pool);

      const applied = await database.pool.query<{ checksum: string; id: string }>(
        'SELECT id, checksum FROM schema_migrations ORDER BY id',
      );

      expect(applied.rows).toHaveLength(POSTGRES_MIGRATIONS.length);
      expect(applied.rows.every((row) => /^[0-9a-f]{64}$/u.test(row.checksum))).toBe(true);
      // Upgraded all the way to the end of the registry; instead of hard-coding the ID, add new migrations without having to go back and change this here.
      expect(applied.rows.at(-1)?.id).toBe(POSTGRES_MIGRATIONS.at(-1)?.id);

      const eventColumns = await database.pool.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'client_events'
            AND column_name IN ('outcome', 'reason')`,
      );

      expect(eventColumns.rows).toEqual([{ column_name: 'reason' }]);
      expect(
        await database.pool.query(
          `SELECT table_name FROM information_schema.tables
           WHERE table_schema = 'public' AND table_name = 'pro_interests'`,
        ),
      ).toMatchObject({ rows: [] });
      expect(
        await database.pool.query(
          'SELECT feature, request_id, asr_duration_ms FROM usage_records ORDER BY word_count DESC',
        ),
      ).toMatchObject({
        rows: [
          { feature: 'dictate', asr_duration_ms: 1_000 },
          { feature: 'command', request_id: 'writing:old-text-request', asr_duration_ms: 0 },
        ],
      });
      expect(
        await database.pool.query(
          `SELECT column_name FROM information_schema.columns
           WHERE table_schema = 'public'
             AND table_name = 'cost_records'
             AND column_name = 'asr_duration_ms'`,
        ),
      ).toMatchObject({ rows: [{ column_name: 'asr_duration_ms' }] });
      expect(
        await database.pool.query('SELECT request_id FROM command_requests WHERE user_id = $1', [
          userId,
        ]),
      ).toMatchObject({ rows: [{ request_id: 'rewrite-legacy' }] });
      expect(
        await database.pool.query(
          'SELECT delivery_state, delivery_locale FROM email_otp_challenges',
        ),
      ).toMatchObject({ rows: [{ delivery_locale: 'zh-CN', delivery_state: 'delivered' }] });
      expect(
        await database.pool.query(
          `SELECT column_name FROM information_schema.columns
           WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'updated_at'`,
        ),
      ).toMatchObject({ rows: [] });
      expect(
        await database.pool.query(
          'SELECT locale, updated_at FROM user_preferences WHERE user_id = $1',
          [userId],
        ),
      ).toMatchObject({
        rows: [{ locale: 'zh-CN', updated_at: new Date('2021-02-03T04:05:06Z') }],
      });
    } finally {
      await database.stop();
    }
  });

  it('追加迁移归一旧 feature，保留历史 request_id 并删除历史服务端事件', async () => {
    const database = await createEmptyDatabase();
    try {
      const commandMigrationIndex = POSTGRES_MIGRATIONS.findIndex(
        (migration) => migration.id === '0014_command_usage',
      );

      expect(commandMigrationIndex).toBeGreaterThan(0);
      const historicalMigrations = POSTGRES_MIGRATIONS.slice(0, commandMigrationIndex);
      await database.pool.query(
        `CREATE TABLE schema_migrations (
           id text PRIMARY KEY,
           checksum text NOT NULL,
           applied_at timestamptz NOT NULL DEFAULT now()
         )`,
      );
      for (const migration of historicalMigrations) {
        for (const statement of migration.statements) await database.pool.query(statement);
        const checksum = createHash('sha256')
          .update(JSON.stringify(migration.statements))
          .digest('hex');
        await database.pool.query('INSERT INTO schema_migrations (id, checksum) VALUES ($1, $2)', [
          migration.id,
          checksum,
        ]);
      }

      const userId = randomUUID();
      await database.pool.query(
        `INSERT INTO users (id, email, plan, created_at, updated_at)
         VALUES ($1, 'command-history@pressay.ai', 'free', now(), now())`,
        [userId],
      );
      for (const [index, feature] of ['edit', 'translate'].entries()) {
        const requestId = `writing:historical-${feature}`;
        await database.pool.query(
          `INSERT INTO usage_settlements
             (id, user_id, feature, word_count, duration_ms, created_at, request_id, funding)
           VALUES ($1, $2, $3, 1, 0, now(), $4, 'quota')`,
          [randomUUID(), userId, feature, requestId],
        );
        await database.pool.query(
          `INSERT INTO usage_events
             (id, user_id, request_id, feature, capability, model, occurred_at)
           VALUES ($1, $2, $3, $4, 'llm', $5, now())`,
          [randomUUID(), userId, requestId, feature, `historical-model-${index}`],
        );
      }
      await database.pool.query(
        `INSERT INTO product_events (id, user_id, name, outcome, created_at)
         VALUES ($1, $2, 'rewrite_completed', 'succeeded', now())`,
        [randomUUID(), userId],
      );

      await runPostgresMigrations(database.pool);

      expect(
        await database.pool.query(
          'SELECT feature, request_id FROM usage_records WHERE user_id = $1 ORDER BY request_id',
          [userId],
        ),
      ).toMatchObject({
        rows: [
          { feature: 'command', request_id: 'writing:historical-edit' },
          { feature: 'command', request_id: 'writing:historical-translate' },
        ],
      });
      expect(
        await database.pool.query(
          'SELECT feature, request_id FROM cost_records WHERE user_id = $1 ORDER BY request_id',
          [userId],
        ),
      ).toMatchObject({
        rows: [
          { feature: 'command', request_id: 'writing:historical-edit' },
          { feature: 'command', request_id: 'writing:historical-translate' },
        ],
      });
      expect(
        await database.pool.query('SELECT name FROM client_events WHERE user_id = $1', [userId]),
      ).toMatchObject({ rows: [] });
      await expect(
        database.pool.query(
          `INSERT INTO usage_records
           (id, user_id, feature, word_count, asr_duration_ms, created_at, request_id)
         VALUES ($1, $2, 'edit', 1, 0, now(), 'command:rejected-edit')`,
          [randomUUID(), userId],
        ),
      ).rejects.toThrow();
    } finally {
      await database.stop();
    }
  });

  it('[events.server-events-retired] 追加迁移删除全部历史服务端事件且保留客户端事件', async () => {
    const database = await createEmptyDatabase();
    try {
      const removalMigrationIndex = POSTGRES_MIGRATIONS.findIndex(
        (migration) => migration.id === '0019_remove_quota_product_events',
      );

      expect(removalMigrationIndex).toBeGreaterThan(0);
      const historicalMigrations = POSTGRES_MIGRATIONS.slice(0, removalMigrationIndex);
      await database.pool.query(
        `CREATE TABLE schema_migrations (
           id text PRIMARY KEY,
           checksum text NOT NULL,
           applied_at timestamptz NOT NULL DEFAULT now()
         )`,
      );
      for (const migration of historicalMigrations) {
        for (const statement of migration.statements) await database.pool.query(statement);
        const checksum = createHash('sha256')
          .update(JSON.stringify(migration.statements))
          .digest('hex');
        await database.pool.query('INSERT INTO schema_migrations (id, checksum) VALUES ($1, $2)', [
          migration.id,
          checksum,
        ]);
      }

      const userId = randomUUID();
      await database.pool.query(
        `INSERT INTO users (id, email, plan, created_at, updated_at)
         VALUES ($1, 'quota-event-history@pressay.ai', 'free', now(), now())`,
        [userId],
      );
      for (const name of [
        'quota_warning',
        'quota_exhausted',
        'dictation_started',
        'dictation_completed',
        'command_completed',
        'rewrite_completed',
        'direct_delivery_succeeded',
        'direct_delivery_recovered',
        'direct_delivery_failed',
      ]) {
        await database.pool.query(
          `INSERT INTO product_events (id, user_id, name, created_at)
           VALUES ($1, $2, $3, now())`,
          [randomUUID(), userId, name],
        );
      }
      await database.pool.query(
        `INSERT INTO product_events (id, user_id, name, platform, created_at)
         VALUES ($1, $2, 'direct_delivery_recovered', 'ios', now())`,
        [randomUUID(), userId],
      );
      await database.pool.query(
        `INSERT INTO product_events (id, user_id, name, created_at)
         VALUES ($1, $2, 'run_cancelled_preserved', now())`,
        [randomUUID(), userId],
      );
      await database.pool.query(
        `INSERT INTO product_events (id, user_id, name, created_at)
         VALUES ($1, $2, 'run_practice_completed', now())`,
        [randomUUID(), userId],
      );

      await runPostgresMigrations(database.pool);

      expect(
        await database.pool.query(
          'SELECT name, mode, reason FROM client_events WHERE user_id = $1 ORDER BY name',
          [userId],
        ),
      ).toMatchObject({
        rows: [
          { name: 'run_cancelled', mode: null, reason: null },
          { name: 'run_editable_clipboard', mode: null, reason: null },
          { name: 'run_editable_failed', mode: null, reason: null },
          { name: 'run_editable_history', mode: null, reason: null },
          { name: 'run_editable_inserted', mode: null, reason: null },
        ],
      });
    } finally {
      await database.stop();
    }
  });

  it('无 checksum 的登记表含未知 id 时 fail-fast 且绝不回填', async () => {
    const database = await createEmptyDatabase();
    try {
      await database.pool.query(
        `CREATE TABLE schema_migrations (
           id text PRIMARY KEY,
           applied_at timestamptz NOT NULL DEFAULT now()
         )`,
      );
      await database.pool.query('INSERT INTO schema_migrations (id) VALUES ($1)', [
        '0001_baseline',
      ]);

      await expect(runPostgresMigrations(database.pool)).rejects.toMatchObject({
        code: PRESSAY_SCHEMA_INCOMPATIBLE_CODE,
      });

      const checksumColumn = await database.pool.query(
        `SELECT 1 FROM information_schema.columns
         WHERE table_schema = 'public'
           AND table_name = 'schema_migrations'
           AND column_name = 'checksum'`,
      );

      expect(checksumColumn.rows).toHaveLength(0);
    } finally {
      await database.stop();
    }
  });

  it('存在 unknown id 时 fail-fast 且不改写登记', async () => {
    const database = await createEmptyDatabase();
    try {
      await runPostgresMigrations(database.pool);
      const unknownId = '0000_pre_flatten_chain';
      const checksum = '0'.repeat(64);
      await database.pool.query('INSERT INTO schema_migrations (id, checksum) VALUES ($1, $2)', [
        unknownId,
        checksum,
      ]);

      await expect(runPostgresMigrations(database.pool)).rejects.toMatchObject({
        code: PRESSAY_SCHEMA_INCOMPATIBLE_CODE,
      });
      expect(
        await database.pool.query('SELECT id, checksum FROM schema_migrations WHERE id = $1', [
          unknownId,
        ]),
      ).toMatchObject({ rows: [{ checksum, id: unknownId }] });
    } finally {
      await database.stop();
    }
  });

  it('更新版本的迁移排在注册表末尾时旧版本照常启动，不改写更新版本的登记', async () => {
    const database = await createEmptyDatabase();
    try {
      await runPostgresMigrations(database.pool);
      const newerId = '9999_newer_release_expand';
      const checksum = 'a'.repeat(64);
      await database.pool.query('INSERT INTO schema_migrations (id, checksum) VALUES ($1, $2)', [
        newerId,
        checksum,
      ]);

      await expect(runPostgresMigrations(database.pool)).resolves.toEqual([]);
      await expect(listPendingPostgresMigrations(database.pool)).resolves.toEqual([]);
      expect(
        await database.pool.query('SELECT id, checksum FROM schema_migrations WHERE id = $1', [
          newerId,
        ]),
      ).toMatchObject({ rows: [{ checksum, id: newerId }] });
    } finally {
      await database.stop();
    }
  });

  it('更新版本的迁移已执行而当前注册表仍有未执行 id 时 fail-fast', async () => {
    const database = await createEmptyDatabase();
    try {
      await runPostgresMigrations(database.pool);
      const lastKnown = POSTGRES_MIGRATIONS.at(-1)?.id;

      expect(lastKnown).toBeDefined();
      await database.pool.query('DELETE FROM schema_migrations WHERE id = $1', [lastKnown]);
      await database.pool.query('INSERT INTO schema_migrations (id, checksum) VALUES ($1, $2)', [
        '9999_newer_release_expand',
        'a'.repeat(64),
      ]);

      await expect(runPostgresMigrations(database.pool)).rejects.toMatchObject({
        code: PRESSAY_SCHEMA_INCOMPATIBLE_CODE,
      });
      expect(
        await database.pool.query('SELECT id FROM schema_migrations WHERE id = $1', [lastKnown]),
      ).toMatchObject({ rows: [] });
    } finally {
      await database.stop();
    }
  });

  it('已知 id 的 checksum 不匹配时 fail-fast 且不修改历史', async () => {
    const database = await createEmptyDatabase();
    try {
      await runPostgresMigrations(database.pool);
      const migrationId = POSTGRES_MIGRATIONS[0]?.id;

      expect(migrationId).toBeDefined();
      const incompatibleChecksum = 'f'.repeat(64);
      await database.pool.query('UPDATE schema_migrations SET checksum = $1 WHERE id = $2', [
        incompatibleChecksum,
        migrationId,
      ]);

      await expect(runPostgresMigrations(database.pool)).rejects.toMatchObject({
        code: PRESSAY_SCHEMA_INCOMPATIBLE_CODE,
      });

      const unchanged = await database.pool.query<{ checksum: string }>(
        'SELECT checksum FROM schema_migrations WHERE id = $1',
        [migrationId],
      );

      expect(unchanged.rows).toEqual([{ checksum: incompatibleChecksum }]);
    } finally {
      await database.stop();
    }
  });
});

describe('行为不变量', () => {
  it('[user.email-lowercase] users 拒绝未经小写归一化的邮箱', async () => {
    await expect(
      pool.query(
        `INSERT INTO users (id, email, plan, created_at)
         VALUES ($1, 'MixedCase@Pressay.ai', 'free', now())`,
        [randomUUID()],
      ),
    ).rejects.toThrow();
  });

  it('[user-preferences.updated-at-owned] 偏好更新只推进偏好更新时间', async () => {
    const userId = await createUser('preference-clock@pressay.ai');
    const baseline = new Date('2020-01-02T03:04:05.000Z');
    await pool.query('UPDATE user_preferences SET updated_at = $2 WHERE user_id = $1', [
      userId,
      baseline,
    ]);

    await userRepository.update(userId, { locale: 'zh-TW' }, null);

    const clocks = await pool.query<{ preference_updated_at: Date }>(
      `SELECT updated_at AS preference_updated_at
       FROM user_preferences WHERE user_id = $1`,
      [userId],
    );

    expect(clocks.rows[0]?.preference_updated_at.getTime()).toBeGreaterThan(baseline.getTime());
  });

  it('[usage-record.records-once] 同一语音 run 的用量只记录一次', async () => {
    const userId = await createUser('voice-run-idempotency@pressay.ai');
    const usage = {
      userId,
      feature: 'dictate' as const,
      rawWordCount: 7,
      wordCount: 7,
      asrDurationMs: 1_000,
      detectedLanguage: 'zh',
      requestId: 'speech:run-1',
    };
    await usageRecordRepository.record(usage);
    await usageRecordRepository.record({ ...usage, wordCount: 99, asrDurationMs: 9_999 });
    const rows = await pool.query<{ count: string }>(
      'SELECT COUNT(*)::text AS count FROM usage_records WHERE user_id = $1 AND request_id = $2',
      [userId, usage.requestId],
    );

    expect(rows.rows[0]?.count).toBe('1');
  });

  it('[command-request.digest-bound] 指令请求 id 持久绑定非内容摘要', async () => {
    const userId = await createUser('text-request-idempotency@pressay.ai');

    expect(await commandRequestRepository.claim(userId, 'text-1', 'digest-a')).toEqual({
      kind: 'known',
      completed: false,
    });
    expect(await commandRequestRepository.lookup(userId, 'text-1', 'digest-b')).toEqual({
      kind: 'mismatch',
    });

    const acquire = () => commandRequestRepository.acquire(userId, 'text-1', 'digest-a', 50000);
    const owners = (await Promise.all([acquire(), acquire()])).filter(Boolean);
    expect(owners).toHaveLength(1);
    await commandRequestRepository.release(userId, 'text-1', owners[0]!);
    const expired = await acquire();
    expect(expired).toBeTruthy();
    await pool.query(
      "UPDATE command_requests SET lease_until=now()-interval '1 second' WHERE user_id=$1",
      [userId],
    );
    const current = await acquire();
    expect(current).toBeTruthy();
    await commandRequestRepository.release(userId, 'text-1', expired!);
    await expect(
      commandRequestRepository.complete(userId, 'text-1', 'digest-a', expired!),
    ).rejects.toThrow('lease lost');
    expect(await acquire()).toBeNull();
    await commandRequestRepository.complete(userId, 'text-1', 'digest-a', current!);
    expect(await acquire()).toBeNull();

    expect(await commandRequestRepository.lookup(userId, 'text-1', 'digest-a')).toEqual({
      kind: 'known',
      completed: true,
    });
  });
});

describe('事务语义', () => {
  it('withTransaction 内任一失败整体回滚', async () => {
    const email = 'rollback@pressay.ai';

    await expect(
      withTransaction(async (client) => {
        await client.query(
          `INSERT INTO users (id, email, plan, created_at)
           VALUES ($1, $2, 'free', $3)`,
          [randomUUID(), email, new Date()],
        );
        throw new Error('人为失败');
      }),
    ).rejects.toThrow('人为失败');

    expect(await userRepository.findByEmail(email)).toBeNull();
  });
});

it('[events.duration-column-removed] 旧事件移除时长列后身份、终态及原因保持不变', async () => {
  const userId = await createUser('duration-migration@pressay.ai');
  const id = randomUUID();
  await pool.query('ALTER TABLE client_events RENAME TO product_events');
  await pool.query('ALTER TABLE product_events ADD COLUMN duration_ms integer');
  await pool.query(
    `INSERT INTO product_events (id, user_id, name, mode, reason, duration_ms, created_at)
    VALUES ($1, $2, 'run_editable_failed', 'command', 'history_write_failed', 840, now())`,
    [id, userId],
  );
  const migration = POSTGRES_MIGRATIONS.find(
    (item) => item.id === '0042_remove_product_event_duration',
  );

  expect(migration).toBeDefined();
  for (const statement of migration!.statements) await pool.query(statement);
  await pool.query('ALTER TABLE product_events RENAME TO client_events');

  expect(
    (await pool.query('SELECT id, name, mode, reason FROM client_events WHERE id = $1', [id])).rows,
  ).toEqual([{ id, name: 'run_editable_failed', mode: 'command', reason: 'history_write_failed' }]);
  expect(
    (
      await pool.query(`SELECT column_name FROM information_schema.columns
    WHERE table_name = 'client_events' AND column_name = 'duration_ms'`)
    ).rows,
  ).toEqual([]);
});
