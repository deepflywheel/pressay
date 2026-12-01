import { createHash, randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { DEFAULT_HISTORY_RETENTION } from '@pressay/contracts';
import { POSTGRES_MIGRATIONS, runPostgresMigrations } from '../../src/platform/db/migrations.js';
import { startEmbeddedPostgres } from '../helpers/embedded-postgres.js';

it('[user-preferences.history-retention-default] 新账户默认永远保留，已有账户保存的取值不变', async () => {
  const database = await startEmbeddedPostgres({ migrate: false });
  const { pool } = database;
  try {
    await pool.query(
      'CREATE TABLE schema_migrations (id text PRIMARY KEY, checksum text NOT NULL)',
    );
    const boundary = POSTGRES_MIGRATIONS.findIndex(
      (item) => item.id === '0056_history_retention_forever',
    );

    expect(boundary).toBeGreaterThan(0);
    for (const migration of POSTGRES_MIGRATIONS.slice(0, boundary)) {
      for (const statement of migration.statements) await pool.query(statement);
      await pool.query('INSERT INTO schema_migrations (id, checksum) VALUES ($1, $2)', [
        migration.id,
        createHash('sha256').update(JSON.stringify(migration.statements)).digest('hex'),
      ]);
    }
    const existing = randomUUID();
    await pool.query('INSERT INTO users (id,email,created_at) VALUES ($1,$2,now())', [
      existing,
      'existing@pressay.ai',
    ]);
    await pool.query('INSERT INTO user_preferences (user_id,updated_at) VALUES ($1,now())', [
      existing,
    ]);

    await runPostgresMigrations(pool);
    await runPostgresMigrations(pool);

    const fresh = randomUUID();
    await pool.query('INSERT INTO users (id,email,created_at) VALUES ($1,$2,now())', [
      fresh,
      'fresh@pressay.ai',
    ]);
    // Create an account with the same structure as userRepository: only write user_id and updated_at, and use the default values for the retention period.
    await pool.query('INSERT INTO user_preferences (user_id,updated_at) VALUES ($1,now())', [
      fresh,
    ]);

    const rows = (await pool.query('SELECT user_id, history_retention FROM user_preferences')).rows;

    expect(rows).toEqual(
      expect.arrayContaining([
        { user_id: existing, history_retention: '30d' },
        { user_id: fresh, history_retention: 'forever' },
      ]),
    );
    // The column default value is the same as the contract default value.
    expect(DEFAULT_HISTORY_RETENTION).toBe('forever');
  } finally {
    await database.stop();
  }
}, 60_000);
