import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { GET_ME_ENDPOINT } from '@pressay/contracts';
import { sessionRepository } from '../../src/data-access/session.repository.js';
import { registerMeRoutes } from '../../src/modules/me/route.js';
import { beforeAll, beforeEach, afterAll, afterEach, expect, it, vi } from 'vitest';
import {
  startEmbeddedPostgres,
  type EmbeddedPostgresDatabase,
} from '../helpers/embedded-postgres.js';
import { __setPoolForTests, getPool } from '../../src/platform/db/database.js';
import { resetServerEnvForTests } from '../../src/config/env.js';
import { readPaidEntitlement } from '../../src/data-access/paid-entitlement.repository.js';
import { userRepository } from '../../src/data-access/user.repository.js';
import { configureBilling } from '../../src/modules/billing/runtime.js';
import {
  settlePayment,
  settleRefund,
  settleDispute,
} from '../../src/modules/billing/settlement.js';
import {
  accountView,
  orderView,
  accountForUser,
  recoverOrder,
  saveCustomer,
  saveCheckout,
  readBillingMetrics,
  prepareOrder,
  createCommand,
  commandView,
  enqueue,
  claimTasks,
  finishTask,
  ingestEvent,
  one,
} from '../../src/modules/billing/repository.js';
import {
  billingTestConfig,
  configureBillingFixture,
  billingUser,
  prepareMonthlyStripeOrder,
  prepareMonthlyStripePayment,
  fakeProvider,
  acceptance,
  metadata,
} from './fixture.js';
let db: EmbeddedPostgresDatabase;
beforeAll(async () => {
  db = await startEmbeddedPostgres();
  __setPoolForTests(db.pool);
}, 60000);
beforeEach(async () => {
  configureBillingFixture();
  await getPool().query(
    'TRUNCATE users,billing_accounts,billing_metrics,billing_events,billing_tasks CASCADE',
  );
});
afterEach(() => {
  vi.unstubAllEnvs();
  resetServerEnvForTests();
});
afterAll(async () => {
  __setPoolForTests(null);
  await db.stop();
}, 60000);

it('[billing.account-read-only] 新账户读取账单不建财务身份，不调用供应商', async () => {
  const provider = fakeProvider();
  configureBillingFixture(provider);

  const user = await billingUser();
  expect(await accountView(user, 'free')).toMatchObject({
    subscription: null,
    availability: 'available',
  });
  expect(await accountForUser(user)).toBeNull();

  for (const method of Object.values(provider)) expect(method).not.toHaveBeenCalled();
});
it.each([
  { storedStatus: 'incomplete', clientStatus: 'processing' },
  { storedStatus: 'trialing', clientStatus: 'processing' },
  { storedStatus: 'paused', clientStatus: 'processing' },
  { storedStatus: 'past_due', clientStatus: 'payment_due' },
  { storedStatus: 'unpaid', clientStatus: 'payment_due' },
  { storedStatus: 'cancelled', clientStatus: 'ended' },
  { storedStatus: 'incomplete_expired', clientStatus: 'ended' },
  { storedStatus: 'active', clientStatus: 'active' },
])(
  '[billing.normalized-status] 订阅为 $storedStatus 时客户端显示 $clientStatus，未实收时无 Pro 权益',
  async ({ storedStatus, clientStatus }) => {
    const { user, subscription } = await prepareMonthlyStripePayment();
    await getPool().query('UPDATE billing_subscriptions SET status = $2 WHERE id = $1', [
      subscription.id,
      storedStatus,
    ]);

    const account = await accountView(user, 'free');

    expect(account.subscription?.state).toBe(clientStatus);
    expect((await readPaidEntitlement(user)).active).toBe(false);
  },
);
it('[billing.renews-verified] 未知订阅安排不宣称续费，处理中命令互斥且可读取原命令', async () => {
  const purchase = await prepareMonthlyStripePayment();
  const command = await createCommand(purchase.user, {
    requestId: randomUUID(),
    subscriptionId: purchase.subscription.id,
    expectedRevision: 0,
    action: 'cancel_at_period_end',
  });
  const view = await accountView(purchase.user, 'free');
  expect(view.subscription).toMatchObject({
    renews: false,
    state: 'processing',
    processingChangeId: command.id,
  });
  expect(view.actions).toEqual(['open_portal']);
  expect((await commandView(command.id, purchase.user)).state).toBe('processing');
});
it('[billing.paused-actions] 暂停新购保留取消与Portal，禁止新购与周期切换', async () => {
  const purchase = await prepareMonthlyStripePayment();
  configureBilling({ ...billingTestConfig, enabled: false }, fakeProvider());

  const view = await accountView(purchase.user, 'free');
  expect(view.actions).toEqual(['open_portal']);
  expect(view.purchasableOfferIds).toEqual([]);
  expect(view.switchableOfferIds).toEqual([]);
});
it('[billing.account-scope] 不同账户、Realm、环境和Provider隔离，旧移动权益接口返回实收Pro', async () => {
  const purchase = await prepareMonthlyStripePayment();
  const other = await billingUser();
  await expect(orderView(purchase.order.id, other)).rejects.toThrow();
  expect((await accountView(other, 'free')).subscription).toBeNull();

  for (const patch of [
    { accountId: 'acct_other' },
    { environment: 'live' as const },
    { realm: 'cn' as const },
  ]) {
    configureBilling({ ...billingTestConfig, ...patch }, fakeProvider());
    expect(await accountView(purchase.user, 'free')).toMatchObject({
      subscription: null,
      actions: [],
    });
    await expect(orderView(purchase.order.id, purchase.user)).rejects.toThrow();
    expect(await recoverOrder(purchase.user, purchase.body)).toBeNull();
    await expect(
      prepareOrder(purchase.user, purchase.body, {
        productId: 'prod_other',
        priceId: 'price_other',
        taxCode: 'txcd_fixture',
      }),
    ).rejects.toThrow();
  }
  configureBillingFixture(fakeProvider());

  expect(
    (
      await getPool().query(
        'SELECT realm,environment,provider_account_id FROM billing_accounts WHERE id=$1',
        [purchase.account.id],
      )
    ).rows[0],
  ).toEqual({
    realm: 'global',
    environment: 'sandbox',
    provider_account_id: billingTestConfig.accountId,
  });

  await settlePayment(purchase.subscription, purchase.payment);
  const app = Fastify();
  registerMeRoutes(app);
  try {
    const token = (await sessionRepository.create(purchase.user, 3600)).token;

    const response = await app.inject({
      url: GET_ME_ENDPOINT.path,
      headers: { authorization: 'Bearer ' + token },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().entitlement).toEqual({ source: 'pro' });
    expect(response.json()).not.toHaveProperty('billing');
    expect(response.json().quota.wordsLimitPerPeriod).toBeNull();
  } finally {
    await app.close();
  }
});
it('[billing.entitlement-local] 本地已付权益独立于Provider可用性，并按账户及部署绑定隔离', async () => {
  const purchase = await prepareMonthlyStripePayment();
  await settlePayment(purchase.subscription, purchase.payment);
  configureBillingFixture(fakeProvider());

  expect((await readPaidEntitlement(purchase.user)).active).toBe(true);
  expect((await readPaidEntitlement(await billingUser())).active).toBe(false);

  vi.stubEnv('PRESSAY_STRIPE_ACCOUNT_ID', 'acct_other');
  resetServerEnvForTests();

  expect((await readPaidEntitlement(purchase.user)).active).toBe(false);
});
it('[billing.customer-immutable] 财务身份绑定后拒绝更换Customer或部署归属', async () => {
  const pendingCheckout = await prepareMonthlyStripeOrder();
  await saveCustomer(pendingCheckout.account.id, pendingCheckout.customer);
  await expect(saveCustomer(pendingCheckout.account.id, 'cus_other')).rejects.toThrow();

  for (const patch of [
    { accountId: 'acct_other' },
    { environment: 'live' as const },
    { realm: 'cn' as const },
  ]) {
    configureBilling({ ...billingTestConfig, ...patch }, fakeProvider());
    await expect(
      saveCustomer(pendingCheckout.account.id, pendingCheckout.customer),
    ).rejects.toThrow();
  }
  configureBillingFixture(fakeProvider());

  expect(await accountForUser(pendingCheckout.user)).toMatchObject({
    provider_customer_id: pendingCheckout.customer,
    realm: 'global',
    environment: 'sandbox',
    provider_account_id: billingTestConfig.accountId,
  });
});
it('[billing.checkout-url-lifetime] Checkout仅open有效期内下发URL，complete尚无实收不能授权', async () => {
  const pendingCheckout = await prepareMonthlyStripeOrder();
  const checkout = {
    id: 'cs_visibility',
    url: 'https://checkout.stripe.com/c/pay/test',
    status: 'open',
    customerId: pendingCheckout.customer,
    subscriptionId: null,
    expiresAt: pendingCheckout.attempt.expires_at,
    accountId: pendingCheckout.account.id,
    orderId: pendingCheckout.order.id,
  };

  await saveCheckout(pendingCheckout.order, pendingCheckout.attempt, checkout);
  expect((await orderView(pendingCheckout.order.id)).checkoutUrl).toBe(checkout.url);

  await saveCheckout(pendingCheckout.order, pendingCheckout.attempt, {
    ...checkout,
    status: 'complete',
  });
  expect((await orderView(pendingCheckout.order.id)).checkoutUrl).toBeNull();
  expect((await readPaidEntitlement(pendingCheckout.user)).active).toBe(false);

  await getPool().query(
    "UPDATE billing_checkout_attempts SET status='open',expires_at=now()-interval '1 second' WHERE id=$1",
    [pendingCheckout.attempt.id],
  );
  expect((await orderView(pendingCheckout.order.id)).checkoutUrl).toBeNull();
});
it('[billing.refund-idempotent-observation] 相同Refund事实重读保持revision和追加账务数量不变', async () => {
  const purchase = await prepareMonthlyStripePayment();
  await settlePayment(purchase.subscription, purchase.payment);
  const refund = {
    id: 're_repeat',
    livemode: false,
    amount: 1500,
    currency: 'usd',
    status: 'succeeded',
    chargeId: purchase.payment.charge.id,
    paymentIntentId: purchase.payment.intent.id,
    createdAt: purchase.start,
    reason: null,
    failureReason: null,
    metadata,
  };
  await settleRefund(refund, null);
  await settleRefund(refund, 0);
  expect((await getPool().query('SELECT revision FROM billing_refunds')).rows[0].revision).toBe(
    '0',
  );
  expect((await getPool().query('SELECT id FROM billing_adjustments')).rows).toHaveLength(1);
  expect((await getPool().query('SELECT id FROM billing_tax_entries')).rows).toHaveLength(2);
});
it('[billing.dispute-idempotent-observation] 相同Dispute事实重读保持revision和撤权调整数量不变', async () => {
  const purchase = await prepareMonthlyStripePayment();
  await settlePayment(purchase.subscription, purchase.payment);
  const dispute = {
    id: 'dp_repeat',
    livemode: false,
    amount: 1500,
    currency: 'usd',
    status: 'lost',
    chargeId: purchase.payment.charge.id,
    paymentIntentId: purchase.payment.intent.id,
    createdAt: purchase.start,
    evidenceDueAt: null,
    metadata,
  };
  await settleDispute(dispute, null);
  await settleDispute(dispute, 0);
  expect((await getPool().query('SELECT revision FROM billing_disputes')).rows[0].revision).toBe(
    '0',
  );
  expect((await getPool().query('SELECT id FROM billing_adjustments')).rows).toHaveLength(1);
});
it('[billing.payment-settlement] 余额交易迟到补全结算明细，不重复授权或改变原成交', async () => {
  const purchase = await prepareMonthlyStripePayment();
  await settlePayment(purchase.subscription, purchase.payment);
  expect(
    (await getPool().query('SELECT settlement_net_minor FROM billing_transactions')).rows[0]
      .settlement_net_minor,
  ).toBeNull();

  await settlePayment(purchase.subscription, {
    ...purchase.payment,
    balance: {
      id: 'txn_late',
      sourceId: purchase.payment.charge.id,
      amount: 1500,
      fee: 50,
      net: 1450,
      currency: 'usd',
      status: 'available',
      type: 'charge',
      reportingCategory: 'charge',
    },
  });
  expect(
    (await getPool().query('SELECT settlement_net_minor FROM billing_transactions')).rows[0]
      .settlement_net_minor,
  ).toBe('1450');
  expect((await getPool().query('SELECT id FROM billing_grants')).rows).toHaveLength(1);
});
it('[billing.account-public-dto] 账单DTO只包含本地身份及归一状态，未泄露供应商标识或凭据', async () => {
  const purchase = await prepareMonthlyStripePayment();
  const serialized = JSON.stringify({
    account: await accountView(purchase.user, 'free'),
    order: await orderView(purchase.order.id),
  });
  for (const forbidden of [
    purchase.customer,
    purchase.remote.id,
    purchase.payment.charge.id,
    purchase.payment.intent.id,
    billingTestConfig.secretKey,
    billingTestConfig.webhookSecret,
    'provider_account_id',
  ])
    expect(serialized).not.toContain(forbidden);

  const view = await accountView(purchase.user, 'free');
  expect(view.actions).toEqual(['open_portal']);
  expect(view.switchableOfferIds).toEqual([]);

  await getPool().query("UPDATE billing_subscriptions SET status='past_due' WHERE id=$1", [
    purchase.subscription.id,
  ]);
  await expect(
    createCommand(
      purchase.user,
      {
        requestId: randomUUID(),
        subscriptionId: purchase.subscription.id,
        expectedRevision: view.subscription!.revision,
        action: 'switch_interval',
        offerId: 'pressay_pro_yearly_usd_v2',
        acceptance,
      },
      { productId: 'prod_pressay', priceId: 'price_yearly', taxCode: 'txcd_fixture' },
    ),
  ).rejects.toThrow();
  expect((await getPool().query('SELECT id FROM billing_commands')).rows).toHaveLength(0);
});
it('[billing.refund-environment] 退款跨环境或超出原实收被拒绝，既有权益与金额保持不变', async () => {
  const purchase = await prepareMonthlyStripePayment();
  await settlePayment(purchase.subscription, purchase.payment);
  const refund = {
    id: 're_invalid',
    livemode: false,
    amount: 1500,
    currency: 'usd',
    status: 'succeeded',
    chargeId: purchase.payment.charge.id,
    paymentIntentId: purchase.payment.intent.id,
    createdAt: purchase.start,
    reason: null,
    failureReason: null,
    metadata,
  };
  for (const patch of [
    { livemode: true },
    { amount: 1501 },
    { currency: 'eur' },
    { chargeId: 'ch_foreign' },
    { paymentIntentId: 'pi_foreign' },
  ]) {
    await expect(settleRefund({ ...refund, ...patch }, null)).rejects.toThrow();
  }

  expect((await getPool().query('SELECT id FROM billing_refunds')).rows).toHaveLength(0);
  expect((await readPaidEntitlement(purchase.user)).active).toBe(true);
});
it('[billing.order-settlement-snapshot] 待付订单可以缺服务期，实收后原成交快照完整且金额不变', async () => {
  const purchase = await prepareMonthlyStripePayment();
  const before = await orderView(purchase.order.id);
  expect(before).toMatchObject({
    status: 'pending',
    paidAt: null,
    serviceStartsAt: null,
    serviceEndsAt: null,
  });

  await settlePayment(purchase.subscription, purchase.payment);
  expect(await orderView(purchase.order.id)).toMatchObject({
    status: 'paid',
    paidAt: new Date(purchase.payment.invoice.paidAt! * 1000).toISOString(),
    serviceStartsAt: new Date(purchase.start * 1000).toISOString(),
    serviceEndsAt: new Date(purchase.end * 1000).toISOString(),
    offer: before.offer,
  });
});
it('[billing.command-idempotency] 命令同键重放忽略已推进revision，同键改意图拒绝', async () => {
  const purchase = await prepareMonthlyStripePayment();
  const body = {
    requestId: randomUUID(),
    subscriptionId: purchase.subscription.id,
    expectedRevision: 0,
    action: 'switch_interval' as const,
    offerId: 'pressay_pro_yearly_usd_v2',
    acceptance,
  };
  const binding = { productId: 'prod_pressay', priceId: 'price_yearly', taxCode: 'txcd_fixture' };

  const first = await createCommand(purchase.user, body, binding);
  expect((await createCommand(purchase.user, body, binding)).id).toBe(first.id);
  await expect(
    createCommand(purchase.user, { ...body, offerId: 'pressay_pro_monthly_usd_v2' }, binding),
  ).rejects.toThrow();
  expect((await commandView(first.id, purchase.user)).state).toBe('processing');
});
it('[admin.billing-environment] 累计指标按环境隔离且不存在时明确为零', async () => {
  expect(await readBillingMetrics()).toEqual({ monthlyProUsersTotal: 0, yearlyProUsersTotal: 0 });

  await getPool().query(
    "INSERT INTO billing_metrics(environment,monthly_pro_users_total,yearly_pro_users_total,updated_at) VALUES ('sandbox',2,1,now()),('live',7,3,now())",
  );
  expect(await readBillingMetrics()).toEqual({ monthlyProUsersTotal: 2, yearlyProUsersTotal: 1 });

  configureBilling({ ...billingTestConfig, environment: 'live' }, fakeProvider());

  expect(await readBillingMetrics()).toEqual({ monthlyProUsersTotal: 7, yearlyProUsersTotal: 3 });
});
it('[billing.task-coalescing] 完成任务重新唤醒复用业务键，运行中唤醒不抢租约', async () => {
  const pendingCheckout = await prepareMonthlyStripeOrder();
  const task = (
    await claimTasks(1, randomUUID(), new Date(Date.now() + 1), new Date(Date.now() + 60000))
  )[0]!;

  await enqueue('order', pendingCheckout.order.id);
  expect(
    (
      await one<{ lease_token: string }>('SELECT lease_token FROM billing_tasks WHERE id=$1', [
        task.id,
      ])
    )?.lease_token,
  ).toBe(task.lease_token);

  await finishTask(task, false);
  await enqueue('order', pendingCheckout.order.id);
  expect(
    (
      await getPool().query('SELECT id,state FROM billing_tasks WHERE target_id=$1', [
        pendingCheckout.order.id,
      ])
    ).rows,
  ).toEqual([{ id: task.id, state: 'pending' }]);
});
it('[billing.event-minimal-storage] 可信未知事件保留最小引用而不持久化原报文或创建工作', async () => {
  await ingestEvent(
    {
      id: 'evt_unknown',
      type: 'future.event',
      objectType: 'unknown',
      objectId: null,
      createdAt: new Date(),
    },
    Buffer.from('{"card_number":"sensitive-test-marker","signature":"secret-marker"}'),
  );
  const rows = (await getPool().query('SELECT * FROM billing_events')).rows;

  expect(rows).toHaveLength(1);
  expect(rows[0].status).toBe('ignored');
  expect(JSON.stringify(rows)).not.toContain('sensitive-test-marker');
  expect(JSON.stringify(rows)).not.toContain('secret-marker');
  expect((await getPool().query('SELECT * FROM billing_tasks')).rows).toHaveLength(0);
});
it('[billing.grant-detachment] 销户后匿名累计继续保留而同邮箱重建不重绑财务身份', async () => {
  const purchase = await prepareMonthlyStripePayment();
  await settlePayment(purchase.subscription, purchase.payment);
  const user = (await userRepository.findById(purchase.user))!;
  await userRepository.deleteAccount(purchase.user);
  const recreated = await userRepository.findOrCreateByEmail(user.email);
  expect(await accountForUser(recreated.id)).toBeNull();
  expect((await readPaidEntitlement(recreated.id)).active).toBe(false);
  expect((await readBillingMetrics()).monthlyProUsersTotal).toBe(1);
});
