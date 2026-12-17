import { createHash, randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { POSTGRES_MIGRATIONS, runPostgresMigrations } from '../../src/platform/db/migrations.js';
import { __setPoolForTests } from '../../src/platform/db/database.js';
import { resetServerEnvForTests } from '../../src/config/env.js';
import { usageRecordRepository } from '../../src/data-access/usage-record.repository.js';
import { adminRepository } from '../../src/data-access/admin.repository.js';
import { startEmbeddedPostgres } from '../helpers/embedded-postgres.js';

it('[quota.retired-overrides-preserve-audits] 从真实旧库升级清除全部覆盖，恢复 Free、保留 Pro、周期用量与历史操作快照，重复迁移幂等', async () => {
  const database = await startEmbeddedPostgres({ migrate: false });
  const pool = database.pool;
  __setPoolForTests(pool);
  const previousLimit = process.env['PRESSAY_FREE_WEEKLY_WORD_LIMIT'];
  const previousBeta = process.env['PRESSAY_BETA_PRO_ENABLED'];
  process.env['PRESSAY_FREE_WEEKLY_WORD_LIMIT'] = '50000';
  process.env['PRESSAY_BETA_PRO_ENABLED'] = 'true';
  resetServerEnvForTests();
  try {
    const boundary = POSTGRES_MIGRATIONS.findIndex(
      (migration) => migration.id === '0083_retire_quota_overrides',
    );

    expect(boundary).toBeGreaterThan(0);
    await pool.query(
      'CREATE TABLE schema_migrations (id text PRIMARY KEY, checksum text NOT NULL)',
    );
    for (const migration of POSTGRES_MIGRATIONS.slice(0, boundary)) {
      for (const statement of migration.statements) await pool.query(statement);
      await pool.query('INSERT INTO schema_migrations (id, checksum) VALUES ($1, $2)', [
        migration.id,
        createHash('sha256').update(JSON.stringify(migration.statements)).digest('hex'),
      ]);
    }
    const targets = [randomUUID(), randomUUID(), randomUUID()];
    for (const [index, userId] of targets.entries()) {
      await pool.query('INSERT INTO users (id,email,created_at) VALUES ($1,$2,now())', [
        userId,
        `retired-${index}@pressay.ai`,
      ]);
      await pool.query(
        `INSERT INTO quota_overrides (user_id,words_limit_per_period,expires_at,reason,created_at,updated_at)
        VALUES ($1,80000,$2,'历史覆盖',now(),now())`,
        [userId, index === 1 ? new Date('2020-01-01') : null],
      );
      await pool.query(
        `INSERT INTO usage_records (id,user_id,feature,word_count,request_id,created_at)
        VALUES ($1,$2,'dictate',123,'speech:retirement',now())`,
        [randomUUID(), userId],
      );
    }
    await pool.query('INSERT INTO beta_pro_grants (user_id,granted_at) VALUES ($1,now())', [
      targets[2],
    ]);
    const snapshot = {
      wordsLimitPerPeriod: 80000,
      expiresAt: null,
      reason: '历史覆盖',
      updatedAt: new Date().toISOString(),
    };
    for (const action of ['quota_override_set', 'quota_override_revoked']) {
      await pool.query(
        `INSERT INTO admin_audit_logs (id,actor_email,target_email,action,before_json,after_json,reason,created_at)
        VALUES ($1,'ops@pressay.ai','retired-0@pressay.ai',$2,$3,$4,'历史覆盖',now())`,
        [
          randomUUID(),
          action,
          action === 'quota_override_revoked' ? JSON.stringify(snapshot) : null,
          action === 'quota_override_set' ? JSON.stringify(snapshot) : null,
        ],
      );
    }
    const before = (await pool.query('SELECT * FROM admin_audit_logs ORDER BY id')).rows;
    await runPostgresMigrations(
      pool,
      POSTGRES_MIGRATIONS.filter((m) => m.id < '0114'),
    );

    expect((await pool.query('SELECT * FROM quota_overrides')).rows).toEqual([]);
    await expect(
      pool.query(
        `INSERT INTO quota_overrides (user_id, words_limit_per_period, reason, created_at, updated_at)
      VALUES ($1,90000,'退役后写入',now(),now())`,
        [targets[0]],
      ),
    ).rejects.toMatchObject({ code: '55000' });
    expect(
      (await pool.query('UPDATE quota_overrides SET words_limit_per_period=90000')).rowCount,
    ).toBe(0);
    await runPostgresMigrations(pool);
    expect(await runPostgresMigrations(pool)).toEqual([]);
    expect(
      (
        await pool.query(
          "SELECT to_regclass('quota_overrides') AS legacy, to_regprocedure('reject_retired_quota_override()') AS guard",
        )
      ).rows,
    ).toEqual([{ legacy: null, guard: null }]);
    expect((await pool.query('SELECT * FROM admin_audit_logs ORDER BY id')).rows).toEqual(before);
    for (const userId of targets.slice(0, 2)) {
      expect(await usageRecordRepository.quotaPolicy(userId!, 'free')).toEqual({
        source: 'free',
        limit: 50000,
      });
      expect(await usageRecordRepository.quota(userId!, 'free')).toMatchObject({
        wordsUsedThisPeriod: 123,
        wordsLimitPerPeriod: 50000,
      });
    }

    expect(await usageRecordRepository.quotaPolicy(targets[2]!, 'free')).toEqual({
      source: 'pro',
      limit: null,
    });

    const logs = await adminRepository.listAuditLogs();

    expect(logs).toHaveLength(2);
    expect(logs.find((log) => log.action === 'quota_override_set')?.after).toEqual(snapshot);
    expect(logs.find((log) => log.action === 'quota_override_revoked')?.before).toEqual(snapshot);
    // The SET NULL of the retired empty table should not trigger write rejection, and account deletion can still be completed.
    await pool.query('DELETE FROM users WHERE id=$1', [targets[0]]);

    expect((await pool.query('SELECT id FROM users WHERE id=$1', [targets[0]])).rows).toEqual([]);
  } finally {
    if (previousLimit === undefined) delete process.env['PRESSAY_FREE_WEEKLY_WORD_LIMIT'];
    else process.env['PRESSAY_FREE_WEEKLY_WORD_LIMIT'] = previousLimit;
    if (previousBeta === undefined) delete process.env['PRESSAY_BETA_PRO_ENABLED'];
    else process.env['PRESSAY_BETA_PRO_ENABLED'] = previousBeta;
    resetServerEnvForTests();
    __setPoolForTests(null);
    await database.stop();
  }
}, 60000);
