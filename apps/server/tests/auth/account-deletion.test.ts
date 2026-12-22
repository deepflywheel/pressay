import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

process.env['NODE_ENV'] = 'development';

import type { Pool } from 'pg';

import { productRepository } from '../../src/data-access/product.repository.js';
import { sessionRepository } from '../../src/data-access/session.repository.js';
import { usageRecordRepository } from '../../src/data-access/usage-record.repository.js';
import { userRepository } from '../../src/data-access/user.repository.js';
import { __setPoolForTests } from '../../src/platform/db/database.js';
import {
  startEmbeddedPostgres,
  type EmbeddedPostgresDatabase,
} from '../helpers/embedded-postgres.js';
import { createAuthService } from '../../src/modules/auth/service.js';
import { issueDeliveredChallengeToken } from '../helpers/issue-otp.js';

let pool: Pool;
let database: EmbeddedPostgresDatabase;

const USER_ACCOUNT_CASCADE_FOREIGN_KEYS = [
  { table: 'auth_identities', column: 'user_id' },
  { table: 'billing_http_rate_limits', column: 'user_id' },
  { table: 'beta_pro_grants', column: 'user_id' },
  { table: 'handoff_tickets', column: 'user_id' },
  { table: 'speech_run_tickets', column: 'user_id' },
  { table: 'onboarding_surveys', column: 'user_id' },
  { table: 'feedback', column: 'user_id' },
  { table: 'legal_acceptances', column: 'user_id' },
  { table: 'privacy_notice_deliveries', column: 'user_id' },
  { table: 'user_preferences', column: 'user_id' },
  { table: 'dictionary_sync_states', column: 'user_id' },
  { table: 'dictionary_entries', column: 'user_id' },
  { table: 'speech_run_timings', column: 'user_id' },
  { table: 'client_events', column: 'user_id' },
  { table: 'product_active_days', column: 'user_id' },
  { table: 'command_requests', column: 'user_id' },
  { table: 'segmented_speech_runs', column: 'user_id' },
  { table: 'sessions', column: 'user_id' },
  { table: 'pending_usage_settlements', column: 'user_id' },
  { table: 'cost_records', column: 'user_id' },
  { table: 'usage_records', column: 'user_id' },
] as const;

beforeAll(async () => {
  database = await startEmbeddedPostgres();
  pool = database.pool;
  __setPoolForTests(pool);
}, 60_000);

afterAll(async () => {
  __setPoolForTests(null);
  await database.stop();
}, 60_000);

async function count(sql: string, params: readonly unknown[]): Promise<number> {
  const result = await pool.query<{ count: string }>(sql, params as unknown[]);
  return Number(result.rows[0]?.count ?? -1);
}

describe('账户删除', () => {
  it('[user.delete-cascade-fks-exhaustive] 真实 PostgreSQL 中账户从属 cascade 表与 fixture registry 恰好相等', async () => {
    const foreignKeys = await pool.query<{
      table_name: string;
      column_name: string;
      delete_rule: string;
    }>(
      `SELECT tc.table_name, kcu.column_name, rc.delete_rule
       FROM information_schema.table_constraints tc
       JOIN information_schema.key_column_usage kcu
         ON kcu.constraint_schema = tc.constraint_schema
        AND kcu.constraint_name = tc.constraint_name
       JOIN information_schema.referential_constraints rc
         ON rc.constraint_schema = tc.constraint_schema
        AND rc.constraint_name = tc.constraint_name
       JOIN information_schema.constraint_column_usage ccu
         ON ccu.constraint_schema = rc.unique_constraint_schema
        AND ccu.constraint_name = rc.unique_constraint_name
       WHERE tc.constraint_type = 'FOREIGN KEY'
         AND ccu.table_name = 'users'
         AND ccu.column_name = 'id'`,
    );
    const discoveredCascadeForeignKeys = foreignKeys.rows
      .filter((row) => row.delete_rule === 'CASCADE')
      .map((row) => `${row.table_name}.${row.column_name}`)
      .sort();

    expect(discoveredCascadeForeignKeys).toEqual(
      USER_ACCOUNT_CASCADE_FOREIGN_KEYS.map(({ table, column }) => `${table}.${column}`).sort(),
    );
  });

  it('[me.delete-cascades] 消费验证码并原子删除账户、session、OTP、用量和产品事件', async () => {
    const email = 'delete-me@pressay.ai';
    const user = await userRepository.findOrCreateByEmail(email);
    const session = await sessionRepository.create(user.id, 3_600);
    // Account closure and reuse login challenge: When canceling the account, this item will be exchanged. The challenge related to the same email will be cleared along with the account.
    const deletion = await issueDeliveredChallengeToken(email);
    await usageRecordRepository.record({
      userId: user.id,
      feature: 'dictate',
      rawWordCount: 8,
      wordCount: 8,
      asrDurationMs: 1_000,
      detectedLanguage: 'zh',
      requestId: 'speech:delete-me',
    });
    await productRepository.recordEvent(user.id, {
      eventId: '5b2e7f00-0000-4000-8000-000000000001',
      name: 'app_active',
      platform: 'macos',
      clientVersion: '0.4.0',
    });
    const now = new Date();
    await pool.query(
      `INSERT INTO speech_run_timings
      (run_id,user_id,mode,tail_ms,settlement_ms,calls,created_at)
      VALUES ($1,$2,'dictation',0,0,'[]',$3)`,
      [randomUUID(), user.id, now],
    );
    await pool.query(
      'INSERT INTO auth_identities (provider, subject, user_id, created_at) VALUES ($1,$2,$3,$4)',
      ['google', 'delete-subject', user.id, now],
    );
    await pool.query(
      "INSERT INTO billing_http_rate_limits (user_id, minute, used) VALUES ($1, date_trunc('minute', now()), 1)",
      [user.id],
    );
    await pool.query('INSERT INTO beta_pro_grants (user_id, granted_at) VALUES ($1,$2)', [
      user.id,
      now,
    ]);
    await pool.query(
      'INSERT INTO onboarding_surveys (user_id, source, source_other, platform, locale, updated_at) VALUES ($1,$2,$3,$4,$5,$6)',
      [user.id, 'other', '即刻', 'macos', 'zh-CN', now],
    );
    await pool.query(
      'INSERT INTO handoff_tickets (ticket_hash, user_id, expires_at, created_at) VALUES ($1,$2,$3,$3)',
      ['delete-ticket-hash', user.id, now],
    );
    await pool.query(
      `INSERT INTO feedback (id, user_id, message, entry_json, environment_json, platform, client_version, audio_state, status, created_at)
       VALUES ($1, $2, '反馈', '{}', '{}', 'macos', '1.4.0', 'none', 'open', $3)`,
      [randomUUID(), user.id, now],
    );
    await pool.query(
      `INSERT INTO speech_run_tickets (ticket_hash, user_id, credential_single_use, expires_at, created_at)
       VALUES ('delete-run-ticket-hash', $1, true, $2, $2)`,
      [user.id, now],
    );
    await pool.query(
      'INSERT INTO legal_acceptances (id, user_id, terms_version, privacy_version, locale, accepted_at) VALUES ($1,$2,$3,$3,$4,$5)',
      [randomUUID(), user.id, '2026-09-17', 'en-US', now],
    );
    await pool.query(
      "INSERT INTO privacy_notice_deliveries(user_id, policy_version, locale) VALUES ($1, '2026-12-22', 'en-US')",
      [user.id],
    );
    await pool.query(
      `INSERT INTO command_requests (user_id, request_id, request_digest, created_at)
       VALUES ($1, 'rewrite:delete-me', 'digest', $2)`,
      [user.id, now],
    );
    await pool.query(
      'INSERT INTO segmented_speech_runs (user_id, run_id, stopped_at) VALUES ($1, $2, $3)',
      [user.id, randomUUID(), now],
    );
    await pool.query(
      `INSERT INTO pending_usage_settlements (user_id, request_id, usage_json)
       VALUES ($1, 'speech:pending-delete', '{}')`,
      [user.id],
    );
    await pool.query(
      `INSERT INTO cost_records
         (id, user_id, request_id, feature, capability, model, occurred_at)
       VALUES ($1, $2, 'speech:delete-me', 'dictate', 'llm', 'qwen3.5-flash', $3)`,
      [randomUUID(), user.id, now],
    );
    await pool.query(
      `INSERT INTO dictionary_sync_states (user_id, revision, pruned_revision)
       VALUES ($1, 1, 0)`,
      [user.id],
    );
    await pool.query(
      `INSERT INTO dictionary_entries
         (user_id, id, word, source, heard_as, frequency_used, pinned, created_at, modified_at, revision)
       VALUES ($1, 'delete-entry', 'Pressay', 'manual', '[]', 0, false, $2, $2, 1)`,
      [user.id, now],
    );
    await pool.query(
      `INSERT INTO admin_audit_logs
         (id, actor_user_id, actor_email, target_user_id, target_email, action, reason, created_at)
       VALUES ($1, $2, $3, $2, $3, 'quota_override_set', '删除测试', $4)`,
      [randomUUID(), user.id, email, new Date()],
    );
    // Provider-level operations can only record email addresses instead of account IDs; such lines are also not allowed to leave plaintext addresses after account deletion.
    await pool.query(
      `INSERT INTO admin_audit_logs
         (id, actor_user_id, actor_email, target_user_id, target_email, action, reason, created_at)
       VALUES ($1, NULL, 'ops@pressay.ai', NULL, $2, 'quota_override_set', '删除测试', $3)`,
      [randomUUID(), email, new Date()],
    );

    for (const { table, column } of USER_ACCOUNT_CASCADE_FOREIGN_KEYS) {
      expect(
        await count(`SELECT COUNT(*) AS count FROM ${table} WHERE ${column} = $1`, [user.id]),
        `${table} 没有插入删除前 fixture`,
      ).toBeGreaterThan(0);
    }

    const confirmed = await createAuthService().confirmAccountDeletion({
      account: { id: user.id, email },
      challengeToken: deletion.challengeToken,
      emailOtpCode: deletion.code,
    });

    expect(confirmed).toEqual({ ok: true, body: null });

    expect(await userRepository.findById(user.id)).toBeNull();
    expect(await sessionRepository.resolve(session.token)).toBeNull();
    // Explicit cleanup of email ownership table; all user_id entries are verified at the foreign key level, not sampled from two tables.
    expect(
      await count('SELECT COUNT(*) AS count FROM email_otp_challenges WHERE email = $1', [email]),
    ).toBe(0);
    for (const { table, column } of USER_ACCOUNT_CASCADE_FOREIGN_KEYS) {
      expect(
        await count(`SELECT COUNT(*) AS count FROM ${table} WHERE ${column} = $1`, [user.id]),
        table,
      ).toBe(0);
    }
    const audit = await pool.query<{ actor_email: string; target_email: string }>(
      'SELECT actor_email, target_email FROM admin_audit_logs WHERE target_user_id = $1',
      [user.id],
    );

    expect(audit.rows).toEqual([
      {
        actor_email: 'deleted@pressay.invalid',
        target_email: 'deleted@pressay.invalid',
      },
    ]);

    const emailOnlyAudit = await pool.query<{ target_email: string }>(
      'SELECT target_email FROM admin_audit_logs WHERE target_user_id IS NULL',
    );

    expect(emailOnlyAudit.rows).toEqual([{ target_email: 'deleted@pressay.invalid' }]);
  });
});
