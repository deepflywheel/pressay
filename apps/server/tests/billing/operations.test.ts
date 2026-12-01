import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import {
  startEmbeddedPostgres,
  type EmbeddedPostgresDatabase,
} from '../helpers/embedded-postgres.js';
import { withTransaction, __setPoolForTests } from '../../src/platform/db/database.js';
import { userRepository } from '../../src/data-access/user.repository.js';
import { sessionRepository } from '../../src/data-access/session.repository.js';
import { resetServerEnvForTests } from '../../src/config/env.js';
import { executeBillingOperation } from '../../src/modules/billing/operations.js';
import { settlePayment, settleRefund } from '../../src/modules/billing/settlement.js';
import { readPaidEntitlement } from '../../src/data-access/paid-entitlement.repository.js';
import { one } from '../../src/modules/billing/repository.js';
import { processRefund } from '../../src/modules/billing/service.js';
import { claimTasks } from '../../src/modules/billing/repository.js';
import { randomUUID } from 'node:crypto';
import {
  configureBillingFixture,
  prepareMonthlyStripePayment,
  prepareMonthlyStripeOrder,
  fakeProvider,
  metadata,
} from './fixture.js';
let db: EmbeddedPostgresDatabase;
let token: string;
beforeAll(async () => {
  db = await startEmbeddedPostgres();
  __setPoolForTests(db.pool);
}, 30000);
afterAll(async () => {
  __setPoolForTests(null);
  await db.stop();
});
beforeEach(async () => {
  await db.pool.query('TRUNCATE users,billing_accounts,billing_tasks,billing_events CASCADE');
  configureBillingFixture();
  vi.stubEnv('AUTH_ADMIN_EMAIL_ALLOWLIST', 'finance@example.com');
  resetServerEnvForTests();
  const actor = await userRepository.findOrCreateByEmail('finance@example.com');
  token = (await withTransaction((client) => sessionRepository.createAdmin(actor.id, 3600, client)))
    .token;
});
afterEach(() => vi.unstubAllEnvs());
const base = { environment: 'sandbox' as const, reason: '财务测试核验' };
it('拒绝错误部署，伪造演员和任意字段前的变异', async () => {
  await expect(
    executeBillingOperation({ ...base, operation: 'attention' }, 'bad'),
  ).rejects.toThrow();
  await expect(
    executeBillingOperation({ ...base, environment: 'live', operation: 'attention' }, token),
  ).rejects.toThrow();
  await expect(
    executeBillingOperation({ ...base, operation: 'attention', actor: 'forged' }, token),
  ).rejects.toThrow();
  expect((await db.pool.query('SELECT count(*) n FROM admin_audit_logs')).rows[0].n).toBe('0');
});
it('关注项与明确重试已认证并审计，无窃取运行租约', async () => {
  const pendingCheckout = await prepareMonthlyStripeOrder();
  const task = await one<{ id: string }>('SELECT id FROM billing_tasks WHERE target_id=$1', [
    pendingCheckout.order.id,
  ]);
  await db.pool.query(
    "UPDATE billing_tasks SET state='attention',last_error='provider_unavailable' WHERE id=$1",
    [task!.id],
  );
  const attention = await executeBillingOperation({ ...base, operation: 'attention' }, token);
  expect(attention).toHaveLength(1);
  expect(
    await executeBillingOperation({ ...base, operation: 'retry', taskId: task!.id }, token),
  ).toEqual({ state: 'pending' });

  await claimTasks(1, randomUUID(), new Date(Date.now() + 1), new Date(Date.now() + 300000));
  await expect(
    executeBillingOperation({ ...base, operation: 'retry', taskId: task!.id }, token),
  ).rejects.toThrow();
  expect(
    (
      await db.pool.query(
        "SELECT count(*) n FROM admin_audit_logs WHERE action='billing_operation'",
      )
    ).rows[0].n,
  ).toBe('2');
});
it('批准的不完全退款处理会激活现有财务对象并仅截断其授权', async () => {
  const purchase = await prepareMonthlyStripePayment();
  await settlePayment(purchase.subscription, purchase.payment);
  const refund = {
    id: 're_approved',
    livemode: false,
    amount: 500,
    currency: 'usd',
    status: 'succeeded',
    chargeId: purchase.payment.charge.id,
    paymentIntentId: purchase.payment.intent.id,
    createdAt: purchase.start,
    reason: null,
    failureReason: null,
    metadata,
  };
  const provider = fakeProvider({ remote: purchase.remote });
  provider.refund = vi.fn(async () => refund);
  configureBillingFixture(provider);
  resetServerEnvForTests();
  const payment = await one<{ id: string }>(
    'SELECT id FROM billing_transactions WHERE order_id=$1',
    [purchase.order.id],
  );
  const command = {
    ...base,
    operation: 'refund_decision',
    paymentId: payment!.id,
    providerRefundId: refund.id,
    decision: 'truncate',
    effectiveAt: new Date((purchase.start + 100) * 1000).toISOString(),
    reference: 'legal:case2026',
    refundReason: 'legal',
    cancelSubscription: false,
  };
  await executeBillingOperation(command, token);
  const task = (
    await claimTasks(10, randomUUID(), new Date(Date.now() + 1), new Date(Date.now() + 300000))
  ).find((value) => value.kind === 'refund')!;

  await processRefund(refund.id, task);
  expect((await readPaidEntitlement(purchase.user)).active).toBe(false);
  await expect(executeBillingOperation(command, token)).rejects.toThrow();
  expect(
    (
      await db.pool.query(
        "SELECT after_json FROM admin_audit_logs WHERE action='billing_operation'",
      )
    ).rows[0].after_json,
  ).toMatchObject({
    operation: 'refund_decision',
    state: 'truncate',
    reference: 'legal:case2026',
  });
});
it('[billing.tax-correction] 未知的税务更正保留原销售和用品，以后进行退税计算', async () => {
  const purchase = await prepareMonthlyStripePayment();
  await settlePayment(purchase.subscription, {
    ...purchase.payment,
    invoice: {
      ...purchase.payment.invoice,
      providerTaxAmount: null,
      automaticTaxStatus: 'failed',
    },
  });
  const payment = await one<{ id: string }>(
    'SELECT id FROM billing_transactions WHERE order_id=$1',
    [purchase.order.id],
  );
  const command = {
    ...base,
    operation: 'tax_correction',
    paymentId: payment!.id,
    collectedMinor: 100,
    dueMinor: 120,
    taxSourceVersion: 'authority:2026-11',
    reference: 'tax:review1',
  };

  expect(await executeBillingOperation(command, token)).toEqual({
    state: 'corrected',
  });
  expect(
    (await db.pool.query("SELECT collected_minor FROM billing_tax_entries WHERE kind='sale'"))
      .rows[0].collected_minor,
  ).toBe(null);
  await expect(executeBillingOperation(command, token)).rejects.toThrow();

  await settleRefund(
    {
      id: 're_tax',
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
    },
    null,
  );
  const sum = (
    await db.pool.query('SELECT sum(collected_minor) c,sum(due_minor) d FROM billing_tax_entries')
  ).rows[0];

  expect(sum).toEqual({ c: '0', d: '0' });
});
it('[billing.metrics-retention]保留区不能被清除静默地推翻，匿名计数器可以维持授权的过期状态', async () => {
  const pendingCheckout = await prepareMonthlyStripeOrder();
  await db.pool.query(
    "UPDATE billing_accounts SET user_id=NULL,detached_at=now()-interval '8 years' WHERE id=$1",
    [pendingCheckout.account.id],
  );
  await db.pool.query(
    "UPDATE billing_orders SET status='expired',created_at=now()-interval '8 years' WHERE id=$1",
    [pendingCheckout.order.id],
  );
  await db.pool.query("UPDATE billing_tasks SET state='complete' WHERE target_id=$1", [
    pendingCheckout.order.id,
  ]);
  await db.pool.query(
    "INSERT INTO billing_metrics (environment,monthly_pro_users_total,updated_at) VALUES ('sandbox',4,now()) ON CONFLICT(environment) DO UPDATE SET monthly_pro_users_total=4",
  );
  const hold = {
    ...base,
    operation: 'retention_hold',
    accountId: pendingCheckout.account.id,
    reference: 'legal:hold1',
    reviewAt: new Date(Date.now() + 86400000).toISOString(),
  };

  await executeBillingOperation(hold, token);
  await expect(
    executeBillingOperation(
      { ...base, operation: 'retention_purge', accountId: pendingCheckout.account.id },
      token,
    ),
  ).rejects.toThrow();

  await executeBillingOperation({ ...hold, reference: null, reviewAt: null }, token);
  expect(
    await executeBillingOperation(
      { ...base, operation: 'retention_purge', accountId: pendingCheckout.account.id },
      token,
    ),
  ).toEqual({ state: 'purged' });
  expect(
    (
      await db.pool.query('SELECT id FROM billing_accounts WHERE id=$1', [
        pendingCheckout.account.id,
      ])
    ).rowCount,
  ).toBe(0);
  expect(
    (
      await db.pool.query(
        "SELECT monthly_pro_users_total FROM billing_metrics WHERE environment='sandbox'",
      )
    ).rows[0].monthly_pro_users_total,
  ).toBe('4');
});
it('保留无效用户或年幼金融组', async () => {
  const pendingCheckout = await prepareMonthlyStripeOrder();
  await expect(
    executeBillingOperation(
      { ...base, operation: 'retention_purge', accountId: pendingCheckout.account.id },
      token,
    ),
  ).rejects.toThrow();

  await db.pool.query('UPDATE billing_accounts SET user_id=NULL,detached_at=now() WHERE id=$1', [
    pendingCheckout.account.id,
  ]);
  await expect(
    executeBillingOperation(
      { ...base, operation: 'retention_purge', accountId: pendingCheckout.account.id },
      token,
    ),
  ).rejects.toThrow();
});

it('[admin.billing-cli-boundary] 账务 CLI 拒绝普通会话、资格撤销、过期与吊销管理会话且不写业务状态', async () => {
  const actor = await userRepository.findOrCreateByEmail('finance@example.com');
  const ordinary = await sessionRepository.create(actor.id, 3600);
  const before = await db.pool.query(
    'SELECT id,action,before_json,after_json FROM admin_audit_logs ORDER BY id',
  );
  await expect(
    executeBillingOperation({ ...base, operation: 'attention' }, ordinary.token),
  ).rejects.toMatchObject({ code: 'forbidden' });
  expect(await sessionRepository.resolve(ordinary.token)).not.toBeNull();

  vi.stubEnv('AUTH_ADMIN_EMAIL_ALLOWLIST', '');
  resetServerEnvForTests();

  await expect(
    executeBillingOperation({ ...base, operation: 'attention' }, token),
  ).rejects.toMatchObject({ code: 'forbidden' });

  vi.stubEnv('AUTH_ADMIN_EMAIL_ALLOWLIST', actor.email);
  resetServerEnvForTests();

  await db.pool.query(
    "UPDATE sessions SET expires_at=clock_timestamp()-interval '1 second' WHERE admin_scope=true",
  );
  await expect(
    executeBillingOperation({ ...base, operation: 'attention' }, token),
  ).rejects.toMatchObject({ code: 'forbidden' });

  const revoked = await withTransaction((client) =>
    sessionRepository.createAdmin(actor.id, 3600, client),
  );
  await sessionRepository.revoke(revoked.token);
  await expect(
    executeBillingOperation({ ...base, operation: 'attention' }, revoked.token),
  ).rejects.toMatchObject({ code: 'forbidden' });
  expect(
    (
      await db.pool.query(
        'SELECT id,action,before_json,after_json FROM admin_audit_logs ORDER BY id',
      )
    ).rows,
  ).toEqual(before.rows);
});
