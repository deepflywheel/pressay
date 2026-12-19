import { beforeAll, beforeEach, afterAll, afterEach, it, expect, vi } from 'vitest';
import Fastify from 'fastify';
import { GET_ME_ENDPOINT, GET_WEBSITE_SESSION_ENDPOINT } from '@pressay/contracts';
import {
  startEmbeddedPostgres,
  type EmbeddedPostgresDatabase,
} from '../helpers/embedded-postgres.js';
import { __setPoolForTests, getPool } from '../../src/platform/db/database.js';
import { resetServerEnvForTests } from '../../src/config/env.js';
import { configureBillingFixture, prepareMonthlyStripePayment, metadata } from './fixture.js';
import { settlePayment, settleRefund } from '../../src/modules/billing/settlement.js';
import { sessionRepository } from '../../src/data-access/session.repository.js';
import {
  currentUsagePeriod,
  usageRecordRepository,
} from '../../src/data-access/usage-record.repository.js';
import { adminService } from '../../src/modules/admin/service.js';
import { registerMeRoutes } from '../../src/modules/me/route.js';
import { registerAuthRoutes } from '../../src/modules/auth/route.js';
let database: EmbeddedPostgresDatabase;
beforeAll(async () => {
  database = await startEmbeddedPostgres();
  __setPoolForTests(database.pool);
}, 60000);
beforeEach(async () => {
  configureBillingFixture();
  await getPool().query('TRUNCATE users, billing_accounts, billing_metrics CASCADE');
});
afterEach(() => {
  vi.unstubAllEnvs();
  resetServerEnvForTests();
});
afterAll(async () => {
  __setPoolForTests(null);
  await database.stop();
}, 60000);

it('[me.paid-grant-existing-wire] 实收Pro由既有Bearer/Cookie接口生效，服务期结束回Free且不改变User.plan', async () => {
  const purchase = await prepareMonthlyStripePayment();
  await settlePayment(purchase.subscription, purchase.payment);
  const token = (await sessionRepository.create(purchase.user, 3600)).token;
  const app = Fastify();
  registerMeRoutes(app);
  registerAuthRoutes(app);
  try {
    const me = await app.inject({
      method: 'GET',
      url: GET_ME_ENDPOINT.path,
      headers: { authorization: 'Bearer ' + token },
    });
    const web = await app.inject({
      method: 'GET',
      url: GET_WEBSITE_SESSION_ENDPOINT.path,
      headers: { cookie: 'pressay_session=' + token },
    });
    expect(me.statusCode).toBe(200);
    expect(web.statusCode).toBe(200);
    expect(me.json().entitlement).toEqual({ source: 'pro' });
    expect(web.json().entitlement).toEqual({ source: 'pro' });
    expect(me.json().quota.wordsLimitPerPeriod).toBeNull();
    expect(me.json().user).not.toHaveProperty('plan');
    expect(me.json()).not.toHaveProperty('billing');
    expect(
      (await getPool().query('SELECT plan FROM users WHERE id=$1', [purchase.user])).rows[0].plan,
    ).toBe('free');
    expect(
      await usageRecordRepository.quotaPolicy(purchase.user, 'pro', new Date(purchase.end * 1000)),
    ).toMatchObject({ source: 'free', limit: 50000 });
  } finally {
    await app.close();
  }
});
it('[admin.billing-metrics-unfiltered] 累计付费人数不受耗时日期/版本/平台/结果/用户筛选影响', async () => {
  const purchase = await prepareMonthlyStripePayment();
  await settlePayment(purchase.subscription, purchase.payment);
  const before = await adminService.overview();
  expect(before).toMatchObject({
    monthlyProUsersTotal: 1,
    yearlyProUsersTotal: 0,
  });

  const filtered = await adminService.overview(new Date('2026-01-01'), {
    timingDays: 1,
    timingVersion: 'nonexistent',
    timingPlatform: 'windows',
    timingOutcome: 'failed',
    timingUserId: purchase.user,
  });
  expect(filtered).toMatchObject({
    monthlyProUsersTotal: 1,
    yearlyProUsersTotal: 0,
  });
});
it('[admin.paid-pro-unlimited] 已付 Pro 的 Admin 视图不限量，期满恢复 Free 默认额度且不下发覆盖字段', async () => {
  const purchase = await prepareMonthlyStripePayment();
  await settlePayment(purchase.subscription, purchase.payment);
  const user = (await adminService.users()).users[0];

  expect(user).toMatchObject({
    entitlementSource: 'pro',
    wordsLimitPerPeriod: null,
    wordsRemainingThisPeriod: null,
  });
  expect(user).not.toHaveProperty('quotaOverride');
  expect(
    await usageRecordRepository.quotaPolicy(purchase.user, 'free', new Date(purchase.end * 1000)),
  ).toEqual({ source: 'free', limit: 50000 });
});
it('管理端批量权益与单账户退款、撤销退款及过期判定一致，调整记录不会重复累计用量', async () => {
  const { user, subscription, payment, start, end } = await prepareMonthlyStripePayment();
  await settlePayment(subscription, payment);
  const now = new Date();
  await getPool().query(
    `INSERT INTO usage_records
       (id,user_id,feature,word_count,created_at,request_id,realtime_period_start,realtime_run_id)
     VALUES (gen_random_uuid(),$1,'dictate',5000,$2,'speech:paid',$3,gen_random_uuid())`,
    [user, now, currentUsagePeriod(now).start],
  );
  const check = async (pro: boolean) => {
    const policy = await usageRecordRepository.quotaPolicy(user, 'free', now);
    expect(policy.source).toBe(pro ? 'pro' : 'free');
    expect((await adminService.users(now)).users).toEqual([
      expect.objectContaining({
        id: user,
        entitlementSource: policy.source,
        wordsUsedThisPeriod: 5000,
        wordsRemainingThisPeriod: pro ? null : 0,
        totalRuns: 1,
        totalWords: 5000,
      }),
    ]);
    expect(await adminService.overview(now)).toMatchObject({
      quotaExhaustedUsers: pro ? 0 : 1,
      wordsThisPeriod: 5000,
      runsThisPeriod: 1,
    });
  };
  await check(true);
  const refund = {
    id: 're_full',
    livemode: false,
    amount: 1500,
    currency: 'usd',
    status: 'succeeded',
    chargeId: payment.charge.id,
    paymentIntentId: payment.intent.id,
    createdAt: start + 1,
    reason: null,
    failureReason: null,
    metadata,
  };
  await settleRefund(refund, null);
  await check(false);
  await settleRefund({ ...refund, status: 'failed', failureReason: 'declined' }, 0);
  await check(true);
  expect((await adminService.users(new Date(end * 1000))).users[0]?.entitlementSource).toBe('free');
});
