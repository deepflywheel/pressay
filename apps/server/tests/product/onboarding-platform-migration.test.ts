import { createHash, randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { POSTGRES_MIGRATIONS, runPostgresMigrations } from '../../src/platform/db/migrations.js';
import { startEmbeddedPostgres } from '../helpers/embedded-postgres.js';

it('[user-preferences.onboarding-desktop-backfill] 分平台迁移只给已完成账户回填两个桌面平台', async () => {
  const database = await startEmbeddedPostgres({ migrate: false });
  const { pool } = database;
  try {
    await pool.query(
      'CREATE TABLE schema_migrations (id text PRIMARY KEY, checksum text NOT NULL)',
    );
    const boundary = POSTGRES_MIGRATIONS.findIndex(
      (item) => item.id === '0049_onboarding_per_platform',
    );

    expect(boundary).toBeGreaterThan(0);
    for (const migration of POSTGRES_MIGRATIONS.slice(0, boundary)) {
      for (const statement of migration.statements) await pool.query(statement);
      await pool.query('INSERT INTO schema_migrations (id, checksum) VALUES ($1, $2)', [
        migration.id,
        createHash('sha256').update(JSON.stringify(migration.statements)).digest('hex'),
      ]);
    }
    const done = randomUUID();
    const fresh = randomUUID();
    for (const [id, email, completed] of [
      [done, 'done@pressay.ai', true],
      [fresh, 'fresh@pressay.ai', false],
    ] as const) {
      await pool.query('INSERT INTO users (id,email,created_at) VALUES ($1,$2,now())', [id, email]);
      await pool.query(
        'INSERT INTO user_preferences (user_id,onboarding_completed,updated_at) VALUES ($1,$2,now())',
        [id, completed],
      );
    }
    await runPostgresMigrations(pool);
    await runPostgresMigrations(pool);

    const rows = (
      await pool.query(`SELECT user_id, onboarding_completed, onboarding_completed_macos,
      onboarding_completed_windows, onboarding_completed_ios, onboarding_completed_android
      FROM user_preferences ORDER BY onboarding_completed DESC`)
    ).rows;
    // Pre-upgrade, only desktop version available: Completed accounts will not be rerun on the desktop, while mobile versions will continue to appear as usual.
    expect(rows).toEqual([
      {
        user_id: done,
        onboarding_completed: true,
        onboarding_completed_macos: true,
        onboarding_completed_windows: true,
        onboarding_completed_ios: false,
        onboarding_completed_android: false,
      },
      {
        user_id: fresh,
        onboarding_completed: false,
        onboarding_completed_macos: false,
        onboarding_completed_windows: false,
        onboarding_completed_ios: false,
        onboarding_completed_android: false,
      },
    ]);
  } finally {
    await database.stop();
  }
}, 60_000);
