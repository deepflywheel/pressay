import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFile, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import type Stripe from 'stripe';
import type { GetMeResponse } from '@pressay/contracts';

import { localDesktopHeaders } from './lib/probe-client.mjs';
import { startEmbeddedPostgres } from '../tests/helpers/embedded-postgres.js';
import { __setPoolForTests } from '../src/platform/db/database.js';
import { userRepository } from '../src/data-access/user.repository.js';
import { sessionRepository } from '../src/data-access/session.repository.js';
import { registerMeRoutes } from '../src/modules/me/route.js';
import { installHttpSemantics } from '../src/platform/http/http-semantics.js';
import { configureBilling } from '../src/modules/billing/runtime.js';
import { OFFERS, TERMS_VERSION, type BillingConfig } from '../src/modules/billing/model.js';
import { PressayStripeProvider } from '../src/modules/billing/provider.js';
import { createOrder, processOrder } from '../src/modules/billing/service.js';
import {
  claimTasks,
  findOrder,
  orderView,
  finishTask,
  accountById,
  readBillingMetrics,
} from '../src/modules/billing/repository.js';
import { runBillingOnce } from '../src/modules/billing/worker.js';

/** In-House managed cashier counter detection; temporary local redirection page is not the product website interface. */
export async function runBillingCheckoutProbe(sdk: Stripe, base: BillingConfig): Promise<void> {
  const database = await startEmbeddedPostgres();
  __setPoolForTests(database.pool);
  const app = Fastify({ logger: false });
  const descriptor = join(tmpdir(), `pressay-checkout-probe-${randomUUID()}.json`);
  let customerId: string | null = null;
  let checkoutId: string | null = null;
  let billingAccountId: string | null = null;
  try {
    installHttpSemantics(app);
    await app.register(async (child) => registerMeRoutes(child), { prefix: '/api' });
    app.get('/:locale/billing/return/', async () => ({
      probe: 'Stripe Checkout returned; local fulfillment is being verified.',
      surface: 'test-harness-return-page',
    }));
    app.get('/:locale/billing-subscription/', async () => ({
      probe: 'Stripe Checkout cancelled.',
      surface: 'test-harness-return-page',
    }));
    const origin = await app.listen({ host: '127.0.0.1', port: 0 });
    const config = { ...base, enabled: true, websiteOrigin: origin };
    configureBilling(config, new PressayStripeProvider(config));
    const user = await userRepository.findOrCreateByEmail(
      `checkout-probe-${randomUUID()}@example.test`,
    );
    const session = await sessionRepository.create(user.id, 3600);
    const view = await createOrder(user.id, {
      requestId: randomUUID(),
      offerId: OFFERS[0]!.id,
      acceptance: {
        termsVersion: TERMS_VERSION,
        refundPolicyVersion: TERMS_VERSION,
        locale: 'en-US',
      },
    });
    billingAccountId = (await findOrder(view.id)).billing_account_id;
    const claims = await claimTasks(20, randomUUID(), new Date(), new Date(Date.now() + 300_000));
    const task = claims.find((value) => value.target_id === view.id);
    assert(task);
    assert.equal(await processOrder(view.id, task), false);
    await finishTask(task, true);
    const prepared = await orderView(view.id);
    assert(prepared.checkoutUrl);
    const row = await database.pool.query<{ provider_checkout_id: string }>(
      'SELECT provider_checkout_id FROM billing_checkout_attempts WHERE order_id=$1',
      [view.id],
    );
    checkoutId = row.rows[0]!.provider_checkout_id;
    customerId = (await accountById((await findOrder(view.id)).billing_account_id))
      .provider_customer_id;
    await writeFile(
      descriptor,
      JSON.stringify({
        checkoutUrl: prepared.checkoutUrl,
        orderId: view.id,
        expiresAt: prepared.checkoutExpiresAt,
      }),
      { mode: 0o600 },
    );
    process.stdout.write(
      `${JSON.stringify({ result: 'awaiting-browser', descriptorPath: descriptor, orderId: view.id, checkoutId, amountMinor: 1500, layer: 'stripe-hosted-checkout' })}\n`,
    );
    const deadline = Date.now() + 15 * 60_000;
    while (Date.now() < deadline) {
      await runBillingOnce();
      const current = await findOrder(view.id);
      if (current.status === 'paid') {
        const response = await app.inject({
          method: 'GET',
          url: '/api/v1/me',
          headers: { ...localDesktopHeaders(), authorization: `Bearer ${session.token}` },
        });
        assert.equal(response.statusCode, 200);
        const me = response.json<GetMeResponse>();
        assert.equal(me.entitlement.source, 'pro');
        assert.equal(me.quota.wordsLimitPerPeriod, null);
        assert.equal((await readBillingMetrics()).monthlyProUsersTotal, 1);
        const payment = await database.pool.query<{ provider_charge_id: string }>(
          'SELECT provider_charge_id FROM billing_transactions WHERE order_id=$1',
          [view.id],
        );
        const charge = await sdk.charges.retrieve(payment.rows[0]!.provider_charge_id);
        process.stdout.write(
          `${JSON.stringify({ result: 'passed', layer: 'stripe-hosted-checkout-product-http', orderId: view.id, amountMinor: 1500, paymentMethod: charge.payment_method_details?.type, entitlement: 'pro', monthlyProUsersTotal: 1, returnSurface: 'temporary-probe-page-not-product-ui' })}\n`,
        );
        return;
      }
      if (current.status === 'expired') throw new Error('Hosted Checkout expired');
      await new Promise((done) => setTimeout(done, 3000));
    }
    throw new Error('Hosted Checkout browser step did not complete in 15 minutes');
  } finally {
    try {
      if (!customerId && billingAccountId)
        customerId = (await accountById(billingAccountId)).provider_customer_id;
      if (checkoutId) {
        const checkout = await sdk.checkout.sessions.retrieve(checkoutId);
        if (checkout.status === 'open') await sdk.checkout.sessions.expire(checkoutId);
      }
      if (customerId) {
        for await (const checkout of sdk.checkout.sessions.list({ customer: customerId })) {
          if (checkout.status === 'open') await sdk.checkout.sessions.expire(checkout.id);
        }
        for await (const subscription of sdk.subscriptions.list({
          customer: customerId,
          status: 'all',
        })) {
          if (!['canceled', 'incomplete_expired'].includes(subscription.status))
            await sdk.subscriptions.cancel(subscription.id);
        }
        await sdk.customers.del(customerId);
      }
    } finally {
      await unlink(descriptor).catch(() => undefined);
      try {
        await app.close();
      } finally {
        configureBilling({ ...base, enabled: false });
        __setPoolForTests(null);
        await database.stop();
      }
    }
  }
}
