import { createHash, randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { POSTGRES_MIGRATIONS, runPostgresMigrations } from '../../src/platform/db/migrations.js';
import { startEmbeddedPostgres } from '../helpers/embedded-postgres.js';

it('[events.client-table-rename] 从主分支旧库升级保留事件、去重和级联约束', async () => {
  const database = await startEmbeddedPostgres({ migrate: false });
  const { pool } = database;
  try {
    await pool.query(
      'CREATE TABLE schema_migrations (id text PRIMARY KEY, checksum text NOT NULL)',
    );
    const boundary = POSTGRES_MIGRATIONS.findIndex((item) => item.id === '0045_client_events');

    expect(boundary).toBeGreaterThan(0);
    expect(POSTGRES_MIGRATIONS[boundary - 1]?.id).toMatch(/^0044_/u);
    for (const migration of POSTGRES_MIGRATIONS.slice(0, boundary)) {
      for (const statement of migration.statements) await pool.query(statement);
      await pool.query('INSERT INTO schema_migrations (id, checksum) VALUES ($1, $2)', [
        migration.id,
        createHash('sha256').update(JSON.stringify(migration.statements)).digest('hex'),
      ]);
    }
    const userId = randomUUID();
    const id = randomUUID();
    await pool.query(
      "INSERT INTO users (id,email,created_at) VALUES ($1,'client-migration@pressay.ai',now())",
      [userId],
    );
    await pool.query(
      `INSERT INTO product_events (id,user_id,name,created_at)
      VALUES ($1,$2,'first_run',now())`,
      [id, userId],
    );
    const original = (await pool.query('SELECT * FROM product_events')).rows[0];
    await runPostgresMigrations(pool);
    await runPostgresMigrations(pool);

    expect((await pool.query("SELECT to_regclass('product_events') AS name")).rows).toEqual([
      { name: null },
    ]);
    expect((await pool.query('SELECT * FROM client_events')).rows).toEqual([
      {
        realtime_asr_result: null,
        realtime_asr_failure_step: null,
        realtime_grant_wait_ms: null,
        realtime_grant_attempts: null,
        speech_trace: null,
        run_diagnostics: null,
        asr_finish_wait_ms: null,
        asr_finish_result: null,
        file_asr_wait_ms: null,
        file_asr_failure_step: null,
        file_asr_result: null,
        ...original,
        product_mode: null,
        delivery_intent: null,
        audio_duration_ms: null,
        file_asr_enabled: null,
        start_key_pressed_at: null,
        dictation_observation: null,
        stop_key_to_delivery_ms: null,
        stop_sent_to_final_received_ms: null,
        server_run_id: null,
        stop_key_to_stop_sent_ms: null,
        final_received_to_delivery_ms: null,
        stop_key_to_asr_finished_ms: null,
        asr_finished_to_stop_sent_ms: null,
      },
    ]);
    await expect(
      pool.query(
        `INSERT INTO client_events (id,user_id,name,created_at)
      VALUES ($1,$2,'first_run',now())`,
        [randomUUID(), userId],
      ),
    ).rejects.toThrow();
    for (const column of [
      'asr_finish_wait_ms',
      'file_asr_wait_ms',
      'audio_duration_ms',
      'stop_key_to_delivery_ms',
      'stop_sent_to_final_received_ms',
      'stop_key_to_stop_sent_ms',
      'final_received_to_delivery_ms',
      'stop_key_to_asr_finished_ms',
      'asr_finished_to_stop_sent_ms',
    ]) {
      await expect(
        pool.query(`UPDATE client_events SET ${column} = -1 WHERE id = $1`, [id]),
      ).rejects.toThrow();
    }
    for (const column of [
      'realtime_asr_result',
      'realtime_asr_failure_step',
      'asr_finish_result',
      'file_asr_failure_step',
      'file_asr_result',
    ]) {
      await expect(
        pool.query(`UPDATE client_events SET ${column} = $1 WHERE id = $2`, ['invalid_result', id]),
      ).rejects.toThrow();
    }

    expect(
      (
        await pool.query(`SELECT indexname FROM pg_indexes
      WHERE tablename = 'client_events' ORDER BY indexname`)
      ).rows,
    ).toHaveLength(5);

    await pool.query('DELETE FROM users WHERE id = $1', [userId]);

    expect((await pool.query('SELECT * FROM client_events')).rows).toEqual([]);
  } finally {
    await database.stop();
  }
}, 60_000);
