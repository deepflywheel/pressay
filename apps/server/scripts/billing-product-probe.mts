import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import type Stripe from 'stripe';
import type { GetMeResponse, CreateBillingOrderResponse } from '@pressay/contracts';

import { localDesktopHeaders } from './lib/probe-client.mjs';
import { startEmbeddedPostgres } from '../tests/helpers/embedded-postgres.js';
import { __setPoolForTests } from '../src/platform/db/database.js';
import { userRepository } from '../src/data-access/user.repository.js';
import { sessionRepository } from '../src/data-access/session.repository.js';
import { registerMeRoutes } from '../src/modules/me/route.js';
import { installHttpSemantics } from '../src/platform/http/http-semantics.js';
import { configureBilling } from '../src/modules/billing/runtime.js';
import { registerBillingRoutes, registerBillingWebhook } from '../src/modules/billing/routes.js';
import { OFFERS, TERMS_VERSION, type BillingConfig } from '../src/modules/billing/model.js';
import type { PressayStripeProvider } from '../src/modules/billing/provider.js';
import {
  accountById,
  accountView,
  findOrder,
  claimTasks,
  saveCustomer,
  readBillingMetrics,
} from '../src/modules/billing/repository.js';
import { processSubscription, processRefund } from '../src/modules/billing/service.js';
import { runBillingOnce } from '../src/modules/billing/worker.js';

const idOf = (value: string | { id: string } | null): string | null =>
  typeof value === 'string' ? value : (value?.id ?? null);
const report = (caseId: string, data: Record<string, unknown> = {}) => {
  process.stdout.write(
    `${JSON.stringify({ caseId, result: 'passed', layer: 'stripe-product-database-http', ...data })}\n`,
  );
};

/** Only cashier interactions are replaced: payment, proactive inquiry, fulfillment transactions, rights HTTP, Webhook, and refund processes are all implemented officially. */
export async function runBillingProductProbe(
  sdk: Stripe,
  config: BillingConfig,
  provider: PressayStripeProvider,
  priceIds: string[],
  onPaid?: (context: {
    customerId: string;
    subscriptionId: string;
    reconcile(): Promise<void>;
    me(): Promise<GetMeResponse>;
    account(): ReturnType<typeof accountView>;
  }) => Promise<void>,
): Promise<void> {
  const database = await startEmbeddedPostgres();
  __setPoolForTests(database.pool);
  configureBilling({ ...config, enabled: true }, provider);
  const app = Fastify({ logger: false });
  let customerId: string | null = null;
  let subscriptionId: string | null = null;
  try {
    installHttpSemantics(app);
    await registerBillingWebhook(app);
    await app.register(
      async (child) => {
        registerMeRoutes(child);
        registerBillingRoutes(child);
      },
      { prefix: '/api' },
    );
    await app.ready();
    const user = await userRepository.findOrCreateByEmail(
      `billing-probe-${randomUUID()}@example.test`,
    );
    const session = await sessionRepository.create(user.id, 3600);
    const headers = { ...localDesktopHeaders(), authorization: `Bearer ${session.token}` };
    async function me(): Promise<GetMeResponse> {
      const response = await app.inject({ method: 'GET', url: '/api/v1/me', headers });
      assert.equal(response.statusCode, 200, 'GET me 必须通过正式认证与权益解析');
      return response.json<GetMeResponse>();
    }
    assert.equal((await me()).entitlement.source, 'free');
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/billing/orders',
      headers,
      payload: {
        requestId: randomUUID(),
        offerId: OFFERS[0]!.id,
        acceptance: {
          termsVersion: TERMS_VERSION,
          refundPolicyVersion: TERMS_VERSION,
          locale: 'en-US',
        },
      },
    });
    assert.equal(response.statusCode, 202, '正式HTTP入口必须持久准备订单');
    const view = response.json<CreateBillingOrderResponse>();
    assert.equal(view.status, 'pending');
    const order = await findOrder(view.id, user.id);
    const account = await accountById(order.billing_account_id);
    // Browser acceptance can outlive the ordinary five-minute fixture lease.
    const fixtureLeaseMs = onPaid ? 30 * 60_000 : 300_000;
    const claims = await claimTasks(
      20,
      randomUUID(),
      new Date(),
      new Date(Date.now() + fixtureLeaseMs),
    );
    const task = claims.find((value) => value.target_id === order.id);
    assert(task, '订单任务必须可以持久领取');
    customerId = await provider.customer(account, user.email);
    await saveCustomer(account.id, customerId, task);
    const card = await sdk.paymentMethods.attach('pm_card_mastercard', { customer: customerId });
    const remote = await sdk.subscriptions.create({
      customer: customerId,
      items: [{ price: priceIds[0]!, quantity: 1 }],
      default_payment_method: card.id,
      payment_behavior: 'error_if_incomplete',
      payment_settings: { payment_method_types: ['card'] },
      metadata: {
        product: 'pressay',
        realm: 'global',
        environment: 'sandbox',
        billing_account_id: account.id,
        initial_order_id: order.id,
        offer_id: order.offer_id,
      },
    });
    subscriptionId = remote.id;
    assert.equal(remote.status, 'active');
    await processSubscription(remote.id, task);
    const paid = await me();
    assert.equal(paid.entitlement.source, 'pro');
    assert.equal(paid.quota.wordsLimitPerPeriod, null);
    assert.equal((await findOrder(order.id)).status, 'paid');
    assert.equal((await readBillingMetrics()).monthlyProUsersTotal, 1);
    const transaction = await database.pool.query(
      'SELECT id FROM billing_transactions WHERE order_id=$1',
      [order.id],
    );
    assert.equal(transaction.rowCount, 1);
    const transactionId = transaction.rows[0].id;
    const grants = await database.pool.query(
      'SELECT id FROM billing_grants WHERE transaction_id=$1',
      [transactionId],
    );
    assert.equal(grants.rowCount, 1);
    report('product-real-payment-fulfillment', {
      orderId: order.id,
      subscriptionId: remote.id,
      amountMinor: 1500,
      grantCount: 1,
      entitlement: 'pro',
      monthlyProUsersTotal: 1,
    });

    await processSubscription(remote.id, task);
    assert.equal(
      (
        await database.pool.query('SELECT id FROM billing_grants WHERE transaction_id=$1', [
          transactionId,
        ])
      ).rowCount,
      1,
    );
    assert.equal((await readBillingMetrics()).monthlyProUsersTotal, 1);
    report('product-real-invoice-reconciliation-idempotent');

    const invoiceId = idOf(remote.latest_invoice)!;
    let event: Stripe.Event | undefined;
    for (let attempt = 0; attempt < 10 && !event; attempt++) {
      const events = await sdk.events.list({ type: 'invoice.paid', limit: 100 });
      event = events.data.find(
        (value) => 'id' in value.data.object && value.data.object.id === invoiceId,
      );
      if (!event) await new Promise((done) => setTimeout(done, 1000));
    }
    assert(event, '必须取到Stripe实际生成的invoice.paid事件');
    const payload = JSON.stringify(event);
    const signature = sdk.webhooks.generateTestHeaderString({
      payload,
      secret: config.webhookSecret,
    });
    for (let replay = 0; replay < 2; replay++) {
      const result = await app.inject({
        method: 'POST',
        url: '/api/billing/stripe-webhook',
        headers: { 'content-type': 'application/json', 'stripe-signature': signature },
        payload,
      });
      assert.equal(result.statusCode, 204, '真实事件内容的本地签名回放须被持久接收');
      await runBillingOnce();
    }
    assert.equal(
      (
        await database.pool.query('SELECT id FROM billing_grants WHERE transaction_id=$1', [
          transactionId,
        ])
      ).rowCount,
      1,
    );
    assert.equal((await readBillingMetrics()).monthlyProUsersTotal, 1);
    const eventRow = await database.pool.query(
      'SELECT status FROM billing_events WHERE provider_event_id=$1',
      [event.id],
    );
    assert.deepEqual(eventRow.rows, [{ status: 'processed' }]);
    report('product-recorded-event-replay-idempotent', {
      eventId: event.id,
      delivery: 'stripe-event-content-locally-signed-replay',
      grantCount: 1,
    });

    await onPaid?.({
      customerId,
      subscriptionId,
      me,
      account: () => accountView(user.id, 'pro'),
      reconcile: async () => {
        await processSubscription(remote.id, task);
      },
    });

    const invoice = await provider.invoice(invoiceId);
    const payment = await provider.payment(invoice);
    assert(payment);
    const refund = await sdk.refunds.create({ charge: payment.charge.id, amount: 1500 });
    assert.equal(refund.status, 'succeeded');
    await processRefund(refund.id, task);
    const free = await me();
    assert.equal(free.entitlement.source, 'free');
    assert.equal(free.quota.wordsLimitPerPeriod, 50000);
    assert.equal((await findOrder(order.id)).status, 'refunded');
    assert.equal((await readBillingMetrics()).monthlyProUsersTotal, 1);
    assert.equal((await sdk.subscriptions.retrieve(remote.id)).status, 'canceled');
    assert.equal(
      (
        await database.pool.query('SELECT id FROM billing_grants WHERE transaction_id=$1', [
          transactionId,
        ])
      ).rowCount,
      1,
    );
    report('product-real-refund-revocation', {
      refundId: refund.id,
      amountMinor: 1500,
      entitlement: 'free',
      weeklyWordLimit: 50000,
      monthlyProUsersTotal: 1,
      grantCount: 1,
    });
    process.stdout.write(
      `${JSON.stringify({ result: 'passed', layer: 'stripe-product-database-http', pending: ['hosted-checkout-browser', 'stripe-webhook-network-delivery', '3ds-human-challenge', 'alipay-recurring'] })}\n`,
    );
  } finally {
    try {
      if (subscriptionId) {
        const current = await sdk.subscriptions.retrieve(subscriptionId);
        if (current.status !== 'canceled') await sdk.subscriptions.cancel(subscriptionId);
      }
      if (customerId) await sdk.customers.del(customerId);
    } finally {
      try {
        await app.close();
      } finally {
        configureBilling({ ...config, enabled: false });
        __setPoolForTests(null);
        await database.stop();
      }
    }
  }
}
