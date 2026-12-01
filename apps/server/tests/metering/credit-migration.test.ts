import { createHash, randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { POSTGRES_MIGRATIONS, runPostgresMigrations } from '../../src/platform/db/migrations.js';
import { startEmbeddedPostgres } from '../helpers/embedded-postgres.js';

it('[credit.retired-audits-removed] 真实 PostgreSQL 从有余额旧库升级：移除 credit，保留账户、字数、美元成本和其他审计', async () => {
  const database = await startEmbeddedPostgres({ migrate: false });
  const pool = database.pool;
  try {
    await pool.query(
      'CREATE TABLE schema_migrations (id text PRIMARY KEY, checksum text NOT NULL)',
    );
    const boundary = POSTGRES_MIGRATIONS.findIndex(
      (migration) => migration.id === '0018_remove_credits',
    );

    expect(boundary).toBeGreaterThan(0);
    for (const migration of POSTGRES_MIGRATIONS.slice(0, boundary)) {
      for (const statement of migration.statements) await pool.query(statement);
      await pool.query('INSERT INTO schema_migrations (id, checksum) VALUES ($1, $2)', [
        migration.id,
        createHash('sha256').update(JSON.stringify(migration.statements)).digest('hex'),
      ]);
    }
    const userId = randomUUID();
    await pool.query(
      "INSERT INTO users (id, email, created_at, updated_at) VALUES ($1, 'upgrade@pressay.ai', now(), now())",
      [userId],
    );
    await pool.query(
      `INSERT INTO credit_entries (id, user_id, kind, amount, source, request_id, created_at)
      VALUES ($1, $2, 'grant', 100, 'ops_grant', 'ops-grant:old', now())`,
      [randomUUID(), userId],
    );
    await pool.query(
      `INSERT INTO usage_settlements (id, user_id, feature, word_count, request_id, funding, created_at)
      VALUES ($1, $2, 'dictate', 42, 'speech:old', 'credits', now())`,
      [randomUUID(), userId],
    );
    await pool.query(
      `INSERT INTO usage_events (id, user_id, request_id, feature, capability, model, usd_micros, credits, occurred_at)
      VALUES ($1, $2, 'speech:old', 'dictate', 'llm', 'historical', 12345, 13, now())`,
      [randomUUID(), userId],
    );
    for (const action of ['credit_granted', 'quota_override_set']) {
      await pool.query(
        `INSERT INTO admin_audit_logs
        (id, actor_user_id, actor_email, target_user_id, target_email, action, reason, created_at)
        VALUES ($1, $2, 'upgrade@pressay.ai', $2, 'upgrade@pressay.ai', $3, 'upgrade fixture', now())`,
        [randomUUID(), userId, action],
      );
    }
    await runPostgresMigrations(pool);
    await runPostgresMigrations(pool);

    expect((await pool.query("SELECT to_regclass('credit_entries') AS name")).rows).toEqual([
      { name: null },
    ]);
    expect(
      (
        await pool.query(
          "SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND ((table_name = 'cost_records' AND column_name = 'credits') OR (table_name = 'usage_records' AND column_name = 'funding'))",
        )
      ).rows,
    ).toEqual([]);
    expect((await pool.query('SELECT word_count FROM usage_records')).rows).toEqual([
      { word_count: 42 },
    ]);
    expect((await pool.query('SELECT usd_micros FROM cost_records')).rows).toEqual([
      { usd_micros: '12345' },
    ]);
    expect((await pool.query('SELECT action FROM admin_audit_logs')).rows).toEqual([
      { action: 'quota_override_set' },
    ]);
    expect((await pool.query('SELECT id FROM users')).rows).toEqual([{ id: userId }]);

    await pool.query(
      `INSERT INTO usage_records (id, user_id, feature, word_count, request_id, created_at)
      VALUES ($1, $2, 'command', 7, 'command:new', now())`,
      [randomUUID(), userId],
    );

    expect(
      (await pool.query('SELECT SUM(word_count)::int AS words FROM usage_records')).rows,
    ).toEqual([{ words: 49 }]);
  } finally {
    await database.stop();
  }
}, 60_000);
