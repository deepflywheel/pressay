import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { POSTGRES_MIGRATIONS } from '../../src/platform/db/migrations.js';
import {
  startEmbeddedPostgres,
  type EmbeddedPostgresDatabase,
} from '../helpers/embedded-postgres.js';

let database: EmbeddedPostgresDatabase;
const migration = POSTGRES_MIGRATIONS.find((item) => item.id === '0063_file_direct_state')!;
beforeAll(async () => {
  database = await startEmbeddedPostgres({ migrate: false });
  for (const item of POSTGRES_MIGRATIONS) {
    if (item.id === migration.id) break;
    for (const statement of item.statements) await database.pool.query(statement);
  }
}, 60_000);
afterAll(async () => {
  await database?.stop();
});
it('移除旧文件资源字段前拒绝未清理任务，迁移保留历史预留与牌价', async () => {
  const client = await database.pool.connect();
  const id = randomUUID();
  try {
    await client.query(
      `INSERT INTO speech_file_tasks
      (id,request_id,request_digest,provider,model,byte_length,duration_ms,sha256,status,
       upload_key,sealed_key,upload_expires_at,expires_at,next_poll_at,reserved_seconds,created_at,updated_at,mode)
      VALUES($1,'old','digest','aws-transcribe','amazon-transcribe-batch',32044,1000,'hash','acknowledged',
       'incoming/old','sealed/old',now(),now(),now(),28800,now(),now(),'dictation')`,
      [id],
    );
    await client.query('BEGIN');

    await expect(client.query(migration.statements[0]!)).rejects.toThrow();
    await client.query('ROLLBACK');
    await client.query(
      'UPDATE speech_file_tasks SET cleanup_complete=true,cost_recorded=true WHERE id=$1',
      [id],
    );
    await client.query('BEGIN');
    for (const statement of migration.statements) await client.query(statement);
    await client.query('COMMIT');
    const row = (await client.query('SELECT * FROM speech_file_tasks WHERE id=$1', [id])).rows[0];

    expect(row).toMatchObject({ id, reserved_seconds: 28800, cost_recorded: true, settled: true });
    for (const key of [
      'upload_key',
      'sealed_key',
      'provider_job_id',
      'actual_duration_ms',
      'upload_expires_at',
      'submit_started_at',
      'cleanup_complete',
    ]) {
      expect(row).not.toHaveProperty(key);
    }

    expect(
      (await client.query("SELECT id FROM model_prices WHERE model='amazon-transcribe-batch'"))
        .rows,
    ).toHaveLength(1);
  } finally {
    client.release();
  }
});

describe('文件次数额度迁移', () => {
  let current: EmbeddedPostgresDatabase;
  const quotaMigration = POSTGRES_MIGRATIONS.find(
    (item) => item.id === '0065_speech_file_attempt_quota',
  )!;
  beforeAll(async () => {
    current = await startEmbeddedPostgres({ migrate: false });
    for (const item of POSTGRES_MIGRATIONS) {
      if (item.id === quotaMigration.id) break;
      for (const statement of item.statements) await current.pool.query(statement);
    }
  }, 60_000);
  afterAll(async () => {
    await current?.stop();
  });
  it('删除秒数预留字段但保留任务身份、结算状态与牌价，并建立账户时间索引', async () => {
    const id = randomUUID();
    await current.pool.query(
      `INSERT INTO speech_file_tasks
      (id,request_id,request_digest,provider,model,mode,byte_length,duration_ms,sha256,status,
       deadline_at,expires_at,next_poll_at,reserved_seconds,cost_recorded,settled,created_at,updated_at)
      VALUES($1,'existing','digest','elevenlabs','scribe_v2','dictation',32044,1000,'hash','succeeded',
       now(),now(),now(),36000,true,true,now(),now())`,
      [id],
    );
    for (const statement of quotaMigration.statements) await current.pool.query(statement);
    const row = (await current.pool.query('SELECT * FROM speech_file_tasks WHERE id=$1', [id]))
      .rows[0];

    expect(row).toMatchObject({
      id,
      provider: 'elevenlabs',
      model: 'scribe_v2',
      status: 'succeeded',
      cost_recorded: true,
      settled: true,
    });
    expect(row).not.toHaveProperty('reserved_seconds');
    expect(
      (
        await current.pool.query(
          "SELECT indexdef FROM pg_indexes WHERE indexname='idx_speech_files_user_created'",
        )
      ).rows[0].indexdef,
    ).toContain('(user_id, created_at)');
    expect(
      (
        await current.pool.query(
          "SELECT model FROM model_prices WHERE model IN ('scribe_v2','qwen-audio-3.0-asr-flash')",
        )
      ).rows,
    ).toHaveLength(2);
  });
});

describe('文件任务字节数移除迁移', () => {
  let current: EmbeddedPostgresDatabase;
  const removeBytes = POSTGRES_MIGRATIONS.find(
    (item) => item.id === '0066_speech_file_remove_byte_length',
  )!;
  beforeAll(async () => {
    current = await startEmbeddedPostgres({ migrate: false });
    for (const item of POSTGRES_MIGRATIONS) {
      if (item.id === removeBytes.id) break;
      for (const statement of item.statements) await current.pool.query(statement);
    }
  }, 60_000);
  afterAll(async () => {
    await current?.stop();
  });
  it('[pressay-rf-2026-10-26] 删除字节数与音频哈希但保留原任务身份、时长与结算状态', async () => {
    const id = randomUUID();
    await current.pool.query(
      `INSERT INTO speech_file_tasks
      (id,request_id,request_digest,provider,model,mode,byte_length,duration_ms,sha256,status,
       deadline_at,expires_at,next_poll_at,cost_recorded,settled,created_at,updated_at)
      VALUES($1,'existing','digest','elevenlabs','scribe_v2','dictation',32044,1000,'hash','succeeded',
       now(),now(),now(),true,true,now(),now())`,
      [id],
    );
    for (const statement of removeBytes.statements) await current.pool.query(statement);
    const row = (await current.pool.query('SELECT * FROM speech_file_tasks WHERE id=$1', [id]))
      .rows[0];

    expect(row).toMatchObject({
      id,
      request_id: 'existing',
      request_digest: 'digest',
      duration_ms: 1000,
      provider: 'elevenlabs',
      model: 'scribe_v2',
      status: 'succeeded',
      cost_recorded: true,
      settled: true,
    });
    expect(row).not.toHaveProperty('byte_length');
    expect(row.sha256).toBe('hash');
    const removeHash = POSTGRES_MIGRATIONS.find(
      (item) => item.id === '0067_speech_file_remove_audio_hash',
    )!;
    for (const statement of removeHash.statements) await current.pool.query(statement);
    const withoutHash = (
      await current.pool.query('SELECT * FROM speech_file_tasks WHERE id=$1', [id])
    ).rows[0];

    expect(withoutHash).toMatchObject({
      id,
      request_id: 'existing',
      request_digest: 'digest',
      duration_ms: 1000,
      provider: 'elevenlabs',
      model: 'scribe_v2',
      status: 'succeeded',
      cost_recorded: true,
      settled: true,
    });
    expect(withoutHash).not.toHaveProperty('sha256');
    const pendingId = randomUUID();
    await current.pool.query(
      `INSERT INTO speech_file_tasks
      (id,request_id,request_digest,provider,model,mode,duration_ms,status,
       deadline_at,expires_at,next_poll_at,created_at,updated_at)
      VALUES($1,'pending','digest','elevenlabs','scribe_v2','command',1000,'running',now(),now(),now(),now(),now())`,
      [pendingId],
    );
    const completeMetering = POSTGRES_MIGRATIONS.find(
      (item) => item.id === '0068_speech_file_complete_metering',
    )!;
    for (const statement of completeMetering.statements) await current.pool.query(statement);
    const completed = (
      await current.pool.query('SELECT * FROM speech_file_tasks WHERE id=$1', [id])
    ).rows[0];

    expect(completed).toMatchObject({
      id,
      mode: 'dictation',
      duration_ms: 1000,
      cost_recorded: true,
      settled: true,
    });
    expect(completed).not.toHaveProperty('request_digest');
    expect(completed).not.toHaveProperty('language_hints');
    const pending = (
      await current.pool.query('SELECT * FROM speech_file_tasks WHERE id=$1', [pendingId])
    ).rows[0];

    expect(pending).toMatchObject({ mode: null, duration_ms: null, cost_recorded: false });
  });
});
