import { createHash, createHmac } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

process.env['NODE_ENV'] = 'development';

import { dictionaryRepository } from '../../../src/data-access/dictionary.repository.js';
import {
  EMAIL_OTP_MAX_ATTEMPTS,
  EMAIL_OTP_RESEND_COOLDOWN_SECONDS,
  otpRepository,
} from '../../../src/data-access/otp.repository.js';
import { createAuthService } from '../../../src/modules/auth/service.js';
import { userRepository } from '../../../src/data-access/user.repository.js';
import { commandRequestRepository } from '../../../src/data-access/command-request.repository.js';
import { usageRecordRepository } from '../../../src/data-access/usage-record.repository.js';
import { __setPoolForTests } from '../../../src/platform/db/database.js';
import { getServerEnv } from '../../../src/config/env.js';
import { UserVisibleOutboundDeliveryError } from '../../../src/platform/user-visible-outbound.js';
import {
  startEmbeddedPostgres,
  type EmbeddedPostgresDatabase,
} from '../../helpers/embedded-postgres.js';
import { issueDeliveredChallenge } from '../../helpers/issue-otp.js';

let database: EmbeddedPostgresDatabase;

function codeDifferentFrom(code: string): string {
  return code === '000000' ? '111111' : '000000';
}

async function activeOtpState(email: string): Promise<'pending' | 'delivered' | null> {
  const result = await database.pool.query<{ delivery_state: 'pending' | 'delivered' }>(
    `SELECT delivery_state FROM email_otp_challenges
     WHERE email = $1 AND consumed_at IS NULL`,
    [email],
  );
  return result.rows[0]?.delivery_state ?? null;
}

beforeAll(async () => {
  database = await startEmbeddedPostgres();
  __setPoolForTests(database.pool);
}, 60_000);

afterAll(async () => {
  __setPoolForTests(null);
  await database.stop();
}, 60_000);

describe('真实 PostgreSQL 并发行为', () => {
  it('[auth.otp-issuance-serialized] 同邮箱并发申请只建一枚挑战、只投递一封邮件', async () => {
    const email = 'concurrent-issue-otp@pressay.ai';
    const delivered: Array<{ challengeId: string; code: string }> = [];
    let markDeliveryStarted!: () => void;
    let releaseDelivery!: () => void;
    const deliveryStarted = new Promise<void>((resolve) => {
      markDeliveryStarted = resolve;
    });
    const deliveryGate = new Promise<void>((resolve) => {
      releaseDelivery = resolve;
    });
    const service = createAuthService({
      deliverOtpEmail: async ({ challengeId, code }) => {
        delivered.push({ challengeId, code });
        markDeliveryStarted();
        await deliveryGate;
      },
    });

    const first = service.createEmailOtpChallenge({ email, locale: 'zh-CN' });
    await deliveryStarted;
    const second = service.createEmailOtpChallenge({ email, locale: 'zh-CN' });
    let waitError: unknown;
    try {
      await vi.waitFor(
        async () => {
          expect(await activeOtpState(email)).toBe('pending');
          expect(database.pool.waitingCount).toBe(0);
        },
        { timeout: 5_000, interval: 10 },
      );

      expect(delivered).toHaveLength(1);
    } catch (error) {
      waitError = error;
    } finally {
      releaseDelivery();
    }
    const results = await Promise.all([first, second]);
    if (waitError !== undefined) throw waitError;

    expect(results.every((result) => result.ok)).toBe(true);
    expect(results.map((result) => (result.ok ? result.body.resendAfterSeconds : null))).toEqual([
      EMAIL_OTP_RESEND_COOLDOWN_SECONDS,
      EMAIL_OTP_RESEND_COOLDOWN_SECONDS,
    ]);
    expect(delivered).toHaveLength(1);

    const active = await database.pool.query<{ count: string; delivery_state: string }>(
      `SELECT COUNT(*) AS count, MIN(delivery_state) AS delivery_state
       FROM email_otp_challenges WHERE email = $1 AND consumed_at IS NULL`,
      [email],
    );

    expect(Number(active.rows[0]?.count)).toBe(1);
    expect(active.rows[0]?.delivery_state).toBe('delivered');
    await expect(
      otpRepository.consume({
        challengeId: delivered[0]!.challengeId,
        email,
        code: delivered[0]!.code,
      }),
    ).resolves.toEqual({ ok: true });
  });

  it('并发等待者会在首封投递失败并清理后立即接管重试', async () => {
    const email = 'concurrent-delivery-retry@pressay.ai';
    const deliveryJobs: Array<{ challengeId: string; code: string }> = [];
    let markFirstDeliveryStarted!: () => void;
    let releaseFirstDelivery!: () => void;
    const firstDeliveryStarted = new Promise<void>((resolve) => {
      markFirstDeliveryStarted = resolve;
    });
    const firstDeliveryGate = new Promise<void>((resolve) => {
      releaseFirstDelivery = resolve;
    });
    const service = createAuthService({
      deliverOtpEmail: async ({ challengeId, code }) => {
        deliveryJobs.push({ challengeId, code });
        if (deliveryJobs.length !== 1) return;
        markFirstDeliveryStarted();
        await firstDeliveryGate;
        throw new UserVisibleOutboundDeliveryError(
          'retryable',
          new Error('provider confirmed not accepted'),
        );
      },
    });

    const first = service.createEmailOtpChallenge({ email });
    await firstDeliveryStarted;
    const second = service.createEmailOtpChallenge({ email });
    let waitError: unknown;
    try {
      await vi.waitFor(
        async () => {
          expect(await activeOtpState(email)).toBe('pending');
          expect(database.pool.waitingCount).toBe(0);
        },
        { timeout: 5_000, interval: 10 },
      );

      expect(deliveryJobs).toHaveLength(1);
    } catch (error) {
      waitError = error;
    } finally {
      releaseFirstDelivery();
    }
    const results = await Promise.all([first, second]);
    if (waitError !== undefined) throw waitError;

    expect(results.map((result) => result.ok)).toEqual([false, true]);
    expect(deliveryJobs).toHaveLength(2);
    expect(deliveryJobs[1]).toEqual(deliveryJobs[0]);
    expect(
      Number(
        (
          await database.pool.query<{ count: string }>(
            'SELECT COUNT(*) AS count FROM email_otp_challenges WHERE email = $1',
            [email],
          )
        ).rows[0]?.count,
      ),
    ).toBe(1);
    await expect(
      otpRepository.consume({
        challengeId: deliveryJobs[1]!.challengeId,
        email,
        code: deliveryJobs[1]!.code,
      }),
    ).resolves.toEqual({ ok: true });
  });

  it('慢邮件数超过业务池上限时不持有数据库连接，普通查询仍可立即取得连接', async () => {
    const requestCount = database.pool.options.max + 4;
    const started = new Set<string>();
    let releaseDeliveries!: () => void;
    const deliveryGate = new Promise<void>((resolve) => {
      releaseDeliveries = resolve;
    });
    const service = createAuthService({
      deliverOtpEmail: async ({ email }) => {
        started.add(email);
        await deliveryGate;
      },
    });
    const requests = Array.from({ length: requestCount }, (_, index) =>
      service.createEmailOtpChallenge({ email: `slow-delivery-${index}@pressay.ai` }),
    );
    let resourceError: unknown;
    try {
      await vi.waitFor(
        () => {
          expect(started.size).toBe(requestCount);
        },
        { timeout: 5_000, interval: 10 },
      );

      expect(database.pool.waitingCount).toBe(0);
      await expect(database.pool.query('SELECT 1 AS available')).resolves.toMatchObject({
        rows: [{ available: 1 }],
      });

      const databaseResources = await database.pool.query<{
        advisory_locks: string;
        transactions: string;
      }>(
        `SELECT
           (SELECT COUNT(*) FROM pg_locks WHERE locktype = 'advisory') AS advisory_locks,
           (SELECT COUNT(*) FROM pg_stat_activity
            WHERE datname = current_database() AND state = 'idle in transaction') AS transactions`,
      );

      expect(Number(databaseResources.rows[0]?.advisory_locks)).toBe(0);
      expect(Number(databaseResources.rows[0]?.transactions)).toBe(0);
    } catch (error) {
      resourceError = error;
    } finally {
      releaseDeliveries();
    }
    const results = await Promise.all(requests);
    if (resourceError !== undefined) throw resourceError;

    expect(results.every((result) => result.ok)).toBe(true);
  });

  it('投递 owner 崩溃留下的 pending job 在 lease 到期后以同 id、code、locale 接管', async () => {
    const email = 'expired-delivery-claim@pressay.ai';
    const first = await otpRepository.claimIssuance(email, 'zh-TW');

    expect(first.kind).toBe('send');
    const firstChallenge = first.kind === 'send' ? first.challenge : null;
    await database.pool.query(
      `UPDATE email_otp_challenges
       SET delivery_lease_expires_at = clock_timestamp() - INTERVAL '1 second'
       WHERE id = $1`,
      [firstChallenge?.id],
    );

    const takeover = await otpRepository.claimIssuance(email, 'en-US');

    expect(takeover.kind).toBe('send');
    const takeoverChallenge = takeover.kind === 'send' ? takeover.challenge : null;

    expect(takeoverChallenge).toEqual(firstChallenge);

    const rows = await database.pool.query<{
      id: string;
      consumed_at: Date | null;
      delivery_state: 'pending' | 'delivered';
    }>(
      `SELECT id, consumed_at, delivery_state FROM email_otp_challenges
       WHERE email = $1 ORDER BY created_at`,
      [email],
    );

    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0]).toMatchObject({
      id: firstChallenge?.id,
      consumed_at: null,
      delivery_state: 'pending',
    });
  });

  it('过期 pending job 会在同一数据库时钟事务中作废换新，不重投旧码', async () => {
    const email = 'expired-pending-job@pressay.ai';
    const first = await otpRepository.claimIssuance(email, 'zh-CN');

    expect(first.kind).toBe('send');
    if (first.kind !== 'send') return;
    await database.pool.query(
      `UPDATE email_otp_challenges
       SET expires_at = clock_timestamp() - INTERVAL '1 second',
           delivery_lease_expires_at = clock_timestamp() - INTERVAL '1 second'
       WHERE id = $1`,
      [first.challenge.id],
    );

    const replacement = await otpRepository.claimIssuance(email, 'zh-TW');

    expect(replacement.kind).toBe('send');
    if (replacement.kind !== 'send') return;

    expect(replacement.challenge.id).not.toBe(first.challenge.id);
    expect(replacement.challenge.locale).toBe('zh-TW');

    const rows = await database.pool.query<{
      id: string;
      consumed_at: Date | null;
      delivery_state: 'pending' | 'delivered';
    }>(
      `SELECT id, consumed_at, delivery_state
       FROM email_otp_challenges WHERE email = $1 ORDER BY created_at`,
      [email],
    );

    expect(rows.rows).toHaveLength(2);
    expect(rows.rows[0]).toMatchObject({
      id: first.challenge.id,
      delivery_state: 'pending',
    });
    expect(rows.rows[0]?.consumed_at).toBeInstanceOf(Date);
    expect(rows.rows[1]).toEqual({
      id: replacement.challenge.id,
      consumed_at: null,
      delivery_state: 'pending',
    });
  });

  it('[auth.otp-secret-verifier] 数据库只持久化域分离密钥化验证器', async () => {
    const email = 'keyed-verifier@pressay.ai';
    const challenge = await issueDeliveredChallenge(email);
    const stored = await database.pool.query<{ code_hash: string }>(
      'SELECT code_hash FROM email_otp_challenges WHERE id = $1',
      [challenge.id],
    );
    const expected = createHmac('sha256', getServerEnv().authSecret)
      .update('pressay-email-otp-verifier:v1\0')
      .update(email)
      .update('\0')
      .update(challenge.code)
      .digest('hex');
    const enumerableDigest = createHash('sha256')
      .update(`${email}:${challenge.code}`)
      .digest('hex');

    expect(stored.rows[0]?.code_hash).toBe(expected);
    expect(stored.rows[0]?.code_hash).not.toBe(enumerableDigest);
  });

  it('[auth.otp-delivery-finalize-idempotent] provider 接受后 finalize 崩溃仍以同 job 恢复', async () => {
    const email = 'accepted-before-finalize-crash@pressay.ai';
    const deliveries: Array<{ challengeId: string; code: string; locale: string }> = [];
    const service = createAuthService({
      deliverOtpEmail: async ({ challengeId, code, locale }) => {
        deliveries.push({ challengeId, code, locale });
      },
    });
    const finalize = vi.spyOn(otpRepository, 'markDelivered');
    finalize.mockRejectedValueOnce(new Error('database unavailable after provider accepted'));
    try {
      const first = await service.createEmailOtpChallenge({ email, locale: 'zh-CN' });

      expect(first.ok).toBe(false);
      if (!first.ok) expect(first.body.code).toBe('internal_error');

      expect(deliveries).toHaveLength(1);

      await database.pool.query(
        `UPDATE email_otp_challenges
         SET delivery_lease_expires_at = clock_timestamp() - INTERVAL '1 second'
         WHERE id = $1`,
        [deliveries[0]!.challengeId],
      );
      const recovered = await service.createEmailOtpChallenge({ email, locale: 'en-US' });

      expect(recovered.ok).toBe(true);
      expect(deliveries).toHaveLength(2);
      expect(deliveries[1]).toEqual(deliveries[0]);
      expect(await activeOtpState(email)).toBe('delivered');
      await expect(
        otpRepository.markDelivered(email, deliveries[0]!.challengeId),
      ).resolves.toBeUndefined();
      await expect(
        otpRepository.consume({
          challengeId: deliveries[0]!.challengeId,
          email,
          code: deliveries[0]!.code,
        }),
      ).resolves.toEqual({ ok: true });
      await expect(
        otpRepository.markDelivered(email, deliveries[0]!.challengeId),
      ).resolves.toBeUndefined();
    } finally {
      finalize.mockRestore();
    }
  });

  it('不确定结果按 at-most-once 视为已投递，旧 job 不重发且 60 秒后可新建', async () => {
    const deliveries = new Map<string, Array<{ challengeId: string; code: string }>>();
    const service = createAuthService({
      deliverOtpEmail: async ({ challengeId, email, code }) => {
        const entries = deliveries.get(email) ?? [];
        entries.push({ challengeId, code });
        deliveries.set(email, entries);
        if (entries.length === 1) {
          throw new UserVisibleOutboundDeliveryError(
            'uncertain',
            new Error('provider acceptance unknown'),
          );
        }
      },
    });

    const redeemableEmail = 'uncertain-delivery-redeemable@pressay.ai';
    const accepted = await service.createEmailOtpChallenge({ email: redeemableEmail });

    expect(accepted.ok).toBe(true);
    expect(deliveries.get(redeemableEmail)).toHaveLength(1);
    expect(await activeOtpState(redeemableEmail)).toBe('delivered');
    await expect(
      otpRepository.consume({
        challengeId: deliveries.get(redeemableEmail)![0]!.challengeId,
        email: redeemableEmail,
        code: deliveries.get(redeemableEmail)![0]!.code,
      }),
    ).resolves.toEqual({ ok: true });
    expect(deliveries.get(redeemableEmail)).toHaveLength(1);

    const cooldownEmail = 'uncertain-delivery-cooldown@pressay.ai';
    const first = await service.createEmailOtpChallenge({ email: cooldownEmail });

    expect(first.ok).toBe(true);
    expect(deliveries.get(cooldownEmail)).toHaveLength(1);
    expect(await activeOtpState(cooldownEmail)).toBe('delivered');

    const withinCooldown = await service.createEmailOtpChallenge({
      email: cooldownEmail,
      locale: 'zh-TW',
    });

    expect(withinCooldown.ok).toBe(true);
    if (withinCooldown.ok) {
      expect(withinCooldown.body.resendAfterSeconds).toBeGreaterThan(0);
      expect(withinCooldown.body.resendAfterSeconds).toBeLessThanOrEqual(
        EMAIL_OTP_RESEND_COOLDOWN_SECONDS,
      );
    }

    expect(deliveries.get(cooldownEmail)).toHaveLength(1);

    const firstJob = deliveries.get(cooldownEmail)![0]!;
    await database.pool.query(
      `UPDATE email_otp_challenges
       SET created_at = clock_timestamp() - INTERVAL '61 seconds'
       WHERE id = $1`,
      [firstJob.challengeId],
    );

    const afterCooldown = await service.createEmailOtpChallenge({
      email: cooldownEmail,
      locale: 'zh-TW',
    });

    expect(afterCooldown.ok).toBe(true);
    expect(deliveries.get(cooldownEmail)).toHaveLength(2);
    expect(deliveries.get(cooldownEmail)![1]!.challengeId).not.toBe(firstJob.challengeId);
    expect(
      deliveries
        .get(cooldownEmail)!
        .filter((delivery) => delivery.challengeId === firstJob.challengeId),
    ).toHaveLength(1);
    expect(await activeOtpState(cooldownEmail)).toBe('delivered');
  });

  it('成功消费或五次失败作废后可立即签发新 job，不谎报旧码仍可兑换', async () => {
    const deliveries = new Map<string, Array<{ challengeId: string; code: string }>>();
    const service = createAuthService({
      deliverOtpEmail: async ({ challengeId, email, code }) => {
        const entries = deliveries.get(email) ?? [];
        entries.push({ challengeId, code });
        deliveries.set(email, entries);
      },
    });

    const consumedEmail = 'cooldown-after-consume@pressay.ai';
    await service.createEmailOtpChallenge({ email: consumedEmail });
    const consumedFirst = deliveries.get(consumedEmail)![0]!;

    await expect(
      otpRepository.consume({
        challengeId: consumedFirst.challengeId,
        email: consumedEmail,
        code: consumedFirst.code,
      }),
    ).resolves.toEqual({ ok: true });
    expect(await otpRepository.secondsUntilResendAllowed(consumedEmail)).toBe(0);

    await service.createEmailOtpChallenge({ email: consumedEmail });

    expect(deliveries.get(consumedEmail)).toHaveLength(2);
    expect(deliveries.get(consumedEmail)![1]!.challengeId).not.toBe(consumedFirst.challengeId);

    const exhaustedEmail = 'cooldown-after-attempt-limit@pressay.ai';
    await service.createEmailOtpChallenge({ email: exhaustedEmail });
    const exhaustedFirst = deliveries.get(exhaustedEmail)![0]!;
    for (let attempt = 0; attempt < EMAIL_OTP_MAX_ATTEMPTS; attempt += 1) {
      await otpRepository.consume({
        challengeId: exhaustedFirst.challengeId,
        email: exhaustedEmail,
        code: codeDifferentFrom(exhaustedFirst.code),
      });
    }

    expect(await otpRepository.secondsUntilResendAllowed(exhaustedEmail)).toBe(0);

    await service.createEmailOtpChallenge({ email: exhaustedEmail });

    expect(deliveries.get(exhaustedEmail)).toHaveLength(2);
    expect(deliveries.get(exhaustedEmail)![1]!.challengeId).not.toBe(exhaustedFirst.challengeId);
  });

  it('[auth.otp-database-clock] 应用时钟前后偏差都不能提前接管或绕过数据库冷却', async () => {
    const email = 'database-clock-only@pressay.ai';
    const first = await otpRepository.claimIssuance(email, 'zh-CN');

    expect(first.kind).toBe('send');
    if (first.kind !== 'send') return;

    const applicationClock = vi.spyOn(Date, 'now');
    try {
      applicationClock.mockReturnValue(Date.UTC(2126, 0, 1));

      await expect(otpRepository.claimIssuance(email, 'en-US')).resolves.toEqual({
        kind: 'pending',
      });
      await otpRepository.markDelivered(email, first.challenge.id);

      applicationClock.mockReturnValue(0);
      const cooldown = await otpRepository.claimIssuance(email, 'en-US');

      expect(cooldown.kind).toBe('cooldown');
      if (cooldown.kind === 'cooldown') {
        expect(cooldown.locale).toBe('zh-CN');
        expect(cooldown.secondsUntilResendAllowed).toBeGreaterThan(0);
        expect(cooldown.secondsUntilResendAllowed).toBeLessThanOrEqual(60);
      }
    } finally {
      applicationClock.mockRestore();
    }
  });

  it('[auth.otp-attempt-limit] 并发错码共享五次尝试预算，不能靠丢失更新扩大爆破窗口', async () => {
    const email = 'concurrent-wrong-otp@pressay.ai';
    const challenge = await issueDeliveredChallenge(email);

    const results = await Promise.all(
      Array.from({ length: 20 }, () =>
        otpRepository.consume({
          challengeId: challenge.id,
          email,
          code: codeDifferentFrom(challenge.code),
        }),
      ),
    );

    expect(results.filter((result) => !result.ok && result.reason === 'invalid')).toHaveLength(
      EMAIL_OTP_MAX_ATTEMPTS - 1,
    );
    expect(results.filter((result) => !result.ok && result.reason === 'expired')).toHaveLength(
      20 - (EMAIL_OTP_MAX_ATTEMPTS - 1),
    );

    const stored = await database.pool.query<{ attempts: number; consumed_at: Date | null }>(
      'SELECT attempts, consumed_at FROM email_otp_challenges WHERE id = $1',
      [challenge.id],
    );

    expect(Number(stored.rows[0]?.attempts)).toBe(EMAIL_OTP_MAX_ATTEMPTS);
    expect(stored.rows[0]?.consumed_at).toBeInstanceOf(Date);
  });

  it('并发兑换同一正确验证码时只有一笔成功', async () => {
    const email = 'concurrent-correct-otp@pressay.ai';
    const challenge = await issueDeliveredChallenge(email);

    const results = await Promise.all(
      Array.from({ length: 12 }, () =>
        otpRepository.consume({ challengeId: challenge.id, email, code: challenge.code }),
      ),
    );

    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.filter((result) => !result.ok && result.reason === 'expired')).toHaveLength(11);
  });

  it('真实唯一约束下，并发用量结算只有一笔取得插入主权', async () => {
    const user = await userRepository.findOrCreateByEmail('concurrent-settlement@pressay.ai');
    const input = {
      userId: user.id,
      feature: 'dictate' as const,
      rawWordCount: 10,
      wordCount: 10,
      asrDurationMs: 1_000,
      detectedLanguage: 'zh',
      requestId: 'speech:real-pg-concurrent',
    };
    const inserted = await Promise.all(
      Array.from({ length: 20 }, () => usageRecordRepository.record(input)),
    );

    expect(inserted.filter(Boolean)).toHaveLength(1);
    expect(
      Number(
        (
          await database.pool.query<{ count: string }>(
            'SELECT COUNT(*) AS count FROM usage_records WHERE user_id = $1 AND request_id = $2',
            [user.id, input.requestId],
          )
        ).rows[0]?.count,
      ),
    ).toBe(1);
  });

  it('真实 ON CONFLICT 下，并发不同摘要只能认领一种，其余稳定返回 mismatch', async () => {
    const user = await userRepository.findOrCreateByEmail('concurrent-rewrite@pressay.ai');
    const outcomes = await Promise.all(
      Array.from({ length: 12 }, (_item, index) =>
        commandRequestRepository.claim(
          user.id,
          'same-request-id',
          index % 2 === 0 ? 'digest-a' : 'digest-b',
        ),
      ),
    );

    expect(outcomes.filter((outcome) => outcome.kind === 'known').length).toBeGreaterThan(0);
    expect(outcomes.filter((outcome) => outcome.kind === 'mismatch').length).toBeGreaterThan(0);

    const stored = await database.pool.query<{ request_digest: string }>(
      'SELECT request_digest FROM command_requests WHERE user_id = $1 AND request_id = $2',
      [user.id, 'same-request-id'],
    );

    expect(stored.rows).toHaveLength(1);
    expect(['digest-a', 'digest-b']).toContain(stored.rows[0]?.request_digest);
  });

  it('真实行锁下，两台设备并发合并同一词条不会让旧版本覆盖新版本', async () => {
    const user = await userRepository.findOrCreateByEmail('concurrent-dictionary@pressay.ai');
    const base = {
      id: 'shared-entry',
      source: 'manual' as const,
      createdAt: '2026-01-01T00:00:00.000Z',
      heardAs: [] as string[],
      frequencyUsed: 0,
      lastUsedAt: null,
      pinned: false,
      deletedAt: null,
      revision: 0,
    };
    await Promise.all([
      dictionaryRepository.merge(user.id, [
        { ...base, word: '旧版本', modifiedAt: '2026-01-02T00:00:00.000Z' },
      ]),
      dictionaryRepository.merge(user.id, [
        { ...base, word: '新版本', modifiedAt: '2026-01-03T00:00:00.000Z' },
      ]),
    ]);
    const pulled = await dictionaryRepository.pull(user.id, 0);

    expect(pulled.entries).toHaveLength(1);
    expect(pulled.entries[0]).toMatchObject({ id: 'shared-entry', word: '新版本' });
  });

  it('真实行锁下，两台设备并发写不同词条仍分配唯一且连续的 revision', async () => {
    const user = await userRepository.findOrCreateByEmail(
      'concurrent-dictionary-revisions@pressay.ai',
    );
    const entry = (id: string) => ({
      id,
      word: id,
      source: 'manual' as const,
      createdAt: '2026-01-01T00:00:00.000Z',
      modifiedAt: '2026-01-01T00:00:00.000Z',
      heardAs: [] as string[],
      frequencyUsed: 0,
      lastUsedAt: null,
      pinned: false,
      deletedAt: null,
      revision: 0,
    });
    const outcomes = await Promise.all([
      dictionaryRepository.merge(user.id, [entry('entry-a')]),
      dictionaryRepository.merge(user.id, [entry('entry-b')]),
    ]);

    expect(
      outcomes
        .flat()
        .map((row) => row.revision)
        .sort(),
    ).toEqual([1, 2]);

    const pulled = await dictionaryRepository.pull(user.id, 0);

    expect(pulled.revision).toBe(2);
    expect(pulled.entries.map((row) => row.revision).sort()).toEqual([1, 2]);
  });
});
