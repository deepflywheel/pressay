import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { startEmbeddedPostgres } from '../../helpers/embedded-postgres.js';
import { POSTGRES_MIGRATIONS, runPostgresMigrations } from '../../../src/platform/db/migrations.js';

it('preserves stop and tail timestamps and accepts the previous registry after contraction', async () => {
  const db = await startEmbeddedPostgres({ migrate: 'preContraction' });
  const { pool } = db;
  try {
    const user = randomUUID();
    const run = randomUUID();
    await pool.query('INSERT INTO users(id,email,created_at) VALUES ($1,$2,now())', [
      user,
      user + '@example.com',
    ]);
    const saved = await pool.query(
      `INSERT INTO segmented_speech_runs
      (user_id,run_id,stopped_at,tail_started_at,command_started_at)
      VALUES ($1,$2,now(),now()+interval '1 second',now()+interval '2 seconds')
      RETURNING user_id,run_id,stopped_at,tail_started_at`,
      [user, run],
    );
    await runPostgresMigrations(pool);
    const previous = POSTGRES_MIGRATIONS.filter((m) => m.id < '0112');
    expect(await runPostgresMigrations(pool, previous)).toEqual([]);
    expect((await pool.query('SELECT * FROM segmented_speech_runs')).rows).toEqual(saved.rows);
    expect(await runPostgresMigrations(pool)).toEqual([]);
  } finally {
    await db.stop();
  }
});

it('refuses to drop unexpected quota data and leaves the failed migration unapplied', async () => {
  const db = await startEmbeddedPostgres({ migrate: 'preContraction' });
  const { pool } = db;
  try {
    const id = randomUUID();
    await pool.query('INSERT INTO users(id,email,created_at) VALUES ($1,$2,now())', [
      id,
      id + '@example.com',
    ]);
    await pool.query('ALTER TABLE quota_overrides DISABLE TRIGGER quota_overrides_retired');
    await pool.query(
      `INSERT INTO quota_overrides(user_id,words_limit_per_period,reason,created_at,updated_at)
      VALUES ($1,5000,'unexpected',now(),now())`,
      [id],
    );
    await pool.query('ALTER TABLE quota_overrides ENABLE TRIGGER quota_overrides_retired');
    await expect(runPostgresMigrations(pool)).rejects.toThrow(
      'Unexpected rows in retired quota_overrides',
    );
    expect((await pool.query('SELECT user_id FROM quota_overrides')).rows).toEqual([
      { user_id: id },
    ]);
    expect((await pool.query("SELECT id FROM schema_migrations WHERE id >= '0114'")).rows).toEqual(
      [],
    );
  } finally {
    await db.stop();
  }
});
