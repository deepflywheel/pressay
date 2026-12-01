import assert from 'node:assert/strict';
import Fastify from 'fastify';
import Stripe from 'stripe';
import { STRIPE_API_VERSION } from '@deepflywheel/billing/stripe';
import { OFFERS } from '../src/modules/billing/model.js';
import { PressayStripeProvider } from '../src/modules/billing/provider.js';
import { sandboxOptions } from './billing-sandbox.mjs';
import { runBillingProductProbe } from './billing-product-probe.mjs';

/** The local browser operates the real Portal, while the original product probe is responsible for actual fulfillment, notifications, refunds, and cleanup. */
async function run(): Promise<void> {
  const { config } = sandboxOptions(process.env, ['--verify']);
  const sdk = new Stripe(config.secretKey, {
    apiVersion: STRIPE_API_VERSION,
    timeout: 20_000,
    maxNetworkRetries: 2,
  });
  assert.equal((await sdk.accounts.retrieveCurrent()).id, config.accountId);
  assert.equal((await sdk.balance.retrieve()).livemode, false);
  process.env.NODE_ENV = 'development';
  process.env.PRESSAY_BETA_PRO_ENABLED = 'false';
  const provider = new PressayStripeProvider(config);
  const bindings = await Promise.all(OFFERS.map((offer) => provider.catalog(offer)));
  await runBillingProductProbe(
    sdk,
    config,
    provider,
    bindings.map((row) => row.priceId),
    async (context) => {
      const portal = await provider.portal(context.customerId, 'en-US');
      const server = Fastify({ logger: false });
      server.get('/portal', async (_request, reply) => reply.redirect(portal));
      const origin = await server.listen({ host: '127.0.0.1', port: 0 });
      const paidThrough = (await context.account()).entitlement.paidThrough;
      let sawCancellation = false;
      try {
        process.stdout.write(
          `${JSON.stringify({ result: 'awaiting-browser', caseId: 'ST-03', browserEntry: `${origin}/portal`, subscriptionId: context.subscriptionId })}\n`,
        );
        const deadline = Date.now() + 180_000;
        while (Date.now() < deadline) {
          const remote = await provider.subscription(context.subscriptionId);
          if (remote.cancelAtPeriodEnd && !sawCancellation) {
            await context.reconcile();
            assert.equal((await context.account()).subscription?.renews, false);
            const me = await context.me();
            assert.equal(me.entitlement.source, 'pro');
            assert.equal((await context.account()).entitlement.paidThrough, paidThrough);
            sawCancellation = true;
            process.stdout.write(
              `${JSON.stringify({ result: 'passed', caseId: 'ST-03-cancel', entitlement: 'pro', paidThrough })}\n`,
            );
          } else if (!remote.cancelAtPeriodEnd && sawCancellation) {
            await context.reconcile();
            assert.equal((await context.account()).subscription?.renews, true);
            const me = await context.me();
            assert.equal(me.entitlement.source, 'pro');
            assert.equal((await context.account()).entitlement.paidThrough, paidThrough);
            process.stdout.write(
              `${JSON.stringify({ result: 'passed', caseId: 'ST-03-restore', entitlement: 'pro', paidThrough })}\n`,
            );
            return;
          }
          await new Promise((done) => setTimeout(done, 1000));
        }
        throw new Error('Portal 在截止前未完成取消及恢复续订');
      } finally {
        await server.close();
      }
    },
  );
}

run().catch((error) => {
  process.stderr.write(
    `${JSON.stringify({ result: 'failed', caseId: 'ST-03', error: error instanceof assert.AssertionError ? error.message : 'portal-probe-incomplete-or-supplier-error' })}\n`,
  );
  process.exitCode = 1;
});
