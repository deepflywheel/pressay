import { beforeAll, beforeEach, afterAll, afterEach, describe, it, expect, vi } from 'vitest';
import {
  startEmbeddedPostgres,
  type EmbeddedPostgresDatabase,
} from '../helpers/embedded-postgres.js';
import { __setPoolForTests, getPool } from '../../src/platform/db/database.js';
import { resetServerEnvForTests } from '../../src/config/env.js';
import { userRepository } from '../../src/data-access/user.repository.js';
import { sessionRepository } from '../../src/data-access/session.repository.js';
import { readPaidEntitlement } from '../../src/data-access/paid-entitlement.repository.js';
import { createAuthService } from '../../src/modules/auth/service.js';
import { randomUUID } from 'node:crypto';
import { processBillingTask } from '../../src/modules/billing/worker.js';
import { claimTasks, hasBillingDeletionIntent } from '../../src/modules/billing/repository.js';
import { settlePayment } from '../../src/modules/billing/settlement.js';
import { configureBillingFixture, fakeProvider, prepareMonthlyStripePayment } from './fixture.js';
import { issueDeliveredChallengeToken } from '../helpers/issue-otp.js';

let database: EmbeddedPostgresDatabase;
beforeAll(async () => {
  database = await startEmbeddedPostgres();
  __setPoolForTests(database.pool);
}, 60000);
beforeEach(() => configureBillingFixture());
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  resetServerEnvForTests();
});
afterAll(async () => {
  __setPoolForTests(null);
  await database.stop();
}, 60000);

describe('付费账户确认销户', () => {
  it('提供方超时后发起设备离线，后台恢复停订并完成销户，旧会话可确认删除', async () => {
    const purchase = await prepareMonthlyStripePayment();
    await settlePayment(purchase.subscription, purchase.payment);
    const user = (await userRepository.findById(purchase.user))!;
    const session = await sessionRepository.create(user.id, 3600);
    const otp = await issueDeliveredChallengeToken(user.email);
    const provider = fakeProvider({ remote: purchase.remote });
    provider.cancel = vi.fn(async () => {
      throw new Error('timeout');
    });
    configureBillingFixture(provider);
    expect(
      await createAuthService().confirmAccountDeletion({
        account: user,
        challengeToken: otp.challengeToken,
        emailOtpCode: otp.code,
      }),
    ).toMatchObject({ ok: false });
    expect(await sessionRepository.deletedWithAccount(session.token)).toBe(false);
    provider.cancel = vi.fn(async () => ({ ...purchase.remote, status: 'cancelled' }));
    const task = (
      await claimTasks(100, randomUUID(), new Date(Date.now() + 1000), new Date(Date.now() + 60000))
    ).find((t) => t.kind === 'delete_account' && t.target_id === purchase.account.id);
    expect(task).toBeDefined();
    expect(await processBillingTask(task!)).toBe(true);
    expect(await userRepository.findById(user.id)).toBeNull();
    expect(await sessionRepository.deletedWithAccount(session.token)).toBe(true);
  });
  it('[me.delete-billing-intent-recovery] 持久验证意图先于Provider请求，超时保持账户和会话，原请求可恢复删除', async () => {
    const purchase = await prepareMonthlyStripePayment();
    await settlePayment(purchase.subscription, purchase.payment);
    const user = (await userRepository.findById(purchase.user))!;
    const session = await sessionRepository.create(user.id, 3600);
    const otp = await issueDeliveredChallengeToken(user.email);
    const provider = fakeProvider({ remote: purchase.remote, payment: purchase.payment });
    const cancel = vi.fn(async () => {
      expect(await hasBillingDeletionIntent(user.id)).toBe(true);
      throw new Error('Provider timeout');
    });
    provider.cancel = cancel;
    configureBillingFixture(provider);
    const input = {
      account: user,
      challengeToken: otp.challengeToken,
      emailOtpCode: otp.code,
    };

    const first = await createAuthService().confirmAccountDeletion(input);
    expect(first).toMatchObject({
      ok: false,
      body: { code: 'upstream_unavailable' },
    });
    expect(await userRepository.findById(user.id)).not.toBeNull();
    expect(await sessionRepository.resolve(session.token)).not.toBeNull();
    expect((await readPaidEntitlement(user.id)).active).toBe(true);

    const intent = await getPool().query(
      `SELECT deletion_accepted_at,deletion_cleanup_confirmed_at FROM billing_accounts WHERE id=$1`,
      [purchase.account.id],
    );
    expect(intent.rows[0]?.deletion_accepted_at).toBeInstanceOf(Date);

    expect(
      (await getPool().query("SELECT to_regclass('billing_commands') AS legacy")).rows,
    ).toEqual([{ legacy: null }]);
    expect(intent.rows[0].deletion_cleanup_confirmed_at).toBeNull();

    provider.cancel = vi.fn(async () => ({ ...purchase.remote, status: 'cancelled' }));

    expect(await createAuthService().confirmAccountDeletion(input)).toEqual({
      ok: true,
      body: null,
    });
    expect(await userRepository.findById(user.id)).toBeNull();
    expect(await sessionRepository.resolve(session.token)).toBeNull();
    expect((await readPaidEntitlement(user.id)).active).toBe(false);

    const account = (
      await getPool().query('SELECT * FROM billing_accounts WHERE id=$1', [purchase.account.id])
    ).rows[0];

    expect(account.user_id).toBeNull();
    expect(account.deletion_accepted_at).toEqual(intent.rows[0].deletion_accepted_at);
    expect(account.deletion_cleanup_confirmed_at).toBeInstanceOf(Date);
    expect(account.detached_at).toBeInstanceOf(Date);
    expect(
      (
        await getPool().query('SELECT id FROM billing_grants WHERE billing_account_id=$1', [
          purchase.account.id,
        ])
      ).rows,
    ).toHaveLength(1);

    const recreated = await userRepository.findOrCreateByEmail(user.email);
    expect(recreated.id).not.toBe(user.id);
    expect((await readPaidEntitlement(recreated.id)).active).toBe(false);
  });
  it('[me.delete-billing-otp-rejected] 错误验证码不建立删除意图，也不停止订阅', async () => {
    const purchase = await prepareMonthlyStripePayment();
    const user = (await userRepository.findById(purchase.user))!;
    const otp = await issueDeliveredChallengeToken(user.email);
    const provider = fakeProvider({ remote: purchase.remote });
    configureBillingFixture(provider);

    const result = await createAuthService().confirmAccountDeletion({
      account: user,
      challengeToken: otp.challengeToken,
      emailOtpCode: otp.code === '000000' ? '111111' : '000000',
    });
    expect(result).toMatchObject({ ok: false, body: { code: 'otp_invalid' } });
    expect(await hasBillingDeletionIntent(user.id)).toBe(false);
    expect(provider.cancel).not.toHaveBeenCalled();
  });
  it('[me.delete-billing-intent-atomic] rolls back authorization and OTP consumption when persisting deletion intent fails', async () => {
    const purchase = await prepareMonthlyStripePayment();
    const user = (await userRepository.findById(purchase.user))!;
    const otp = await issueDeliveredChallengeToken(user.email);
    const provider = fakeProvider({ remote: purchase.remote });
    configureBillingFixture(provider);
    await getPool().query(
      `ALTER TABLE billing_accounts ADD CONSTRAINT deletion_test_reject CHECK (deletion_accepted_at IS NULL) NOT VALID`,
    );
    const input = {
      account: user,
      challengeToken: otp.challengeToken,
      emailOtpCode: otp.code,
    };
    try {
      expect(await createAuthService().confirmAccountDeletion(input)).toMatchObject({
        ok: false,
        body: { code: 'internal_error' },
      });
      expect(await hasBillingDeletionIntent(user.id)).toBe(false);
      expect(provider.cancel).not.toHaveBeenCalled();
    } finally {
      await getPool().query('ALTER TABLE billing_accounts DROP CONSTRAINT deletion_test_reject');
    }

    expect(await createAuthService().confirmAccountDeletion(input)).toEqual({
      ok: true,
      body: null,
    });
  });
});
