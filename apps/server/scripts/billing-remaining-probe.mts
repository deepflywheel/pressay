import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import Fastify from 'fastify';
import Stripe from 'stripe';
import { STRIPE_API_VERSION } from '@deepflywheel/billing/stripe';
import { sandboxOptions } from './billing-sandbox.mjs';
import { runBillingProductProbe } from './billing-product-probe.mjs';
import { OFFERS } from '../src/modules/billing/model.js';
import { PressayStripeProvider } from '../src/modules/billing/provider.js';
import { configureBilling } from '../src/modules/billing/runtime.js';
import { registerBillingWebhook } from '../src/modules/billing/routes.js';
import { installHttpSemantics } from '../src/platform/http/http-semantics.js';
import { getPool } from '../src/platform/db/database.js';
import { runBillingOnce } from '../src/modules/billing/worker.js';

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const report = (value: Record<string, unknown>) =>
  process.stdout.write(JSON.stringify(value) + '\n');
const idOf = (value: string | { id: string } | null | undefined) =>
  typeof value === 'string' ? value : (value?.id ?? null);

async function run(): Promise<void> {
  const { config } = sandboxOptions(process.env, ['--verify']);
  process.env.NODE_ENV = 'development';
  process.env.PRESSAY_BETA_PRO_ENABLED = 'false';
  const sdk = new Stripe(config.secretKey, {
    apiVersion: STRIPE_API_VERSION,
    timeout: 20_000,
    maxNetworkRetries: 2,
  });
  assert.equal((await sdk.accounts.retrieveCurrent()).id, config.accountId);
  assert.equal((await sdk.balance.retrieve()).livemode, false);
  if (process.argv[2] === '--prepare-card') {
    const subscription = await sdk.subscriptions.retrieve(process.argv[3]!);
    const customer = await sdk.customers.retrieve(idOf(subscription.customer)!);
    assert(!customer.deleted && /^billing-probe-.*@example\.test$/.test(customer.email ?? ''));
    await sdk.paymentMethods.attach('pm_card_visa', { customer: customer.id });
    report({ result: 'fixture-ready', brand: 'visa', last4: '4242', changesDefaultMethod: false });
    return;
  }
  const provider = new PressayStripeProvider(config);
  const prices = await Promise.all(OFFERS.map((offer) => provider.catalog(offer)));
  await runBillingProductProbe(
    sdk,
    config,
    provider,
    prices.map((row) => row.priceId),
    async (context) => {
      const control = Fastify({ logger: false });
      const receiver = Fastify({ logger: false });
      let finish = false;
      let invoiceObserved = false;
      let endpointId: string | undefined;
      let tunnel: ReturnType<typeof spawn> | undefined;
      const subscription = await sdk.subscriptions.retrieve(context.subscriptionId);
      const previousMethod = idOf(subscription.default_payment_method);
      const initialInvoice = idOf(subscription.latest_invoice)!;
      // The acceptance target is Portal's default-method update, not Stripe's card-entry widget.
      await sdk.paymentMethods.attach('pm_card_visa', { customer: context.customerId });
      const portal = await provider.portal(context.customerId, 'en-US');
      control.get('/portal', async (_request, reply) => reply.redirect(portal));
      control.get('/status', async () => ({
        finish,
        invoiceObserved,
        subscriptionId: context.subscriptionId,
        invoiceId: initialInvoice,
      }));
      control.post('/invoice-observed', async () => {
        invoiceObserved = true;
        return { recorded: true };
      });
      control.post('/finish', async () => {
        finish = true;
        return { recorded: true };
      });
      const local = await control.listen({ host: '127.0.0.1', port: 0 });
      try {
        installHttpSemantics(receiver);
        await registerBillingWebhook(receiver);
        const receiverOrigin = await receiver.listen({ host: '127.0.0.1', port: 0 });
        const marker = randomUUID();
        try {
          // Only the real webhook handler is exposed; login and control routes remain loopback-only.
          tunnel = spawn('cloudflared', ['tunnel', '--url', receiverOrigin, '--no-autoupdate'], {
            stdio: ['ignore', 'ignore', 'pipe'],
          });
          let tunnelOutput = '';
          tunnel.stderr?.on('data', (data) => {
            tunnelOutput = (tunnelOutput + String(data)).slice(-16000);
          });
          let publicOrigin: string | undefined;
          const tunnelDeadline = Date.now() + 45_000;
          while (Date.now() < tunnelDeadline && !publicOrigin) {
            publicOrigin = tunnelOutput.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/)?.[0];
            if (!publicOrigin) await delay(500);
          }
          assert(publicOrigin, '临时通知隧道未就绪');
          const endpoint = await sdk.webhookEndpoints.create({
            url: `${publicOrigin}/api/billing/stripe-webhook`,
            enabled_events: ['customer.subscription.updated'],
            description: 'Pressay isolated Sandbox billing acceptance probe',
            metadata: { product: 'pressay', purpose: 'billing-first-round', probe: marker },
          });
          endpointId = endpoint.id;
          assert(!endpoint.livemode && endpoint.secret);
          configureBilling({ ...config, enabled: true, webhookSecret: endpoint.secret });
          await sdk.subscriptions.update(context.subscriptionId, {
            metadata: { billing_probe: marker },
          });
          const deliveryDeadline = Date.now() + 60_000;
          let accepted: { status: string; eventId: string } | undefined;
          while (Date.now() < deliveryDeadline && !accepted) {
            const events = await sdk.events.list({
              type: 'customer.subscription.updated',
              limit: 20,
            });
            const event = events.data.find(
              (value) =>
                value.type === 'customer.subscription.updated' &&
                value.data.object.id === context.subscriptionId &&
                value.data.object.metadata.billing_probe === marker,
            );
            if (event) {
              await runBillingOnce();
              const row = (
                await getPool().query<{ status: string }>(
                  'SELECT status FROM billing_events WHERE provider_event_id=$1',
                  [event.id],
                )
              ).rows[0];
              if (row?.status === 'processed') accepted = { status: row.status, eventId: event.id };
            }
            if (!accepted) await delay(1000);
          }
          assert(accepted, 'Stripe实际事件未在截止前经公网验签并处理');
          const grants = await getPool().query('SELECT id FROM billing_grants');
          assert.equal(grants.rowCount, 1);
          assert.equal((await context.me()).entitlement.source, 'pro');
          report({
            caseId: 'OPEN-03',
            result: 'passed',
            delivery: 'stripe-originated-public-webhook',
            eventId: accepted.eventId,
            eventStatus: accepted.status,
            grantCount: 1,
            temporaryEndpointId: endpointId,
          });
        } catch (error) {
          report({
            caseId: 'OPEN-03',
            result: 'failed',
            reason:
              error instanceof assert.AssertionError
                ? error.message
                : 'real-webhook-prerequisite-or-delivery-failed',
          });
        } finally {
          configureBilling({ ...config, enabled: true }, provider);
          if (endpointId) await sdk.webhookEndpoints.del(endpointId);
          tunnel?.kill('SIGTERM');
          await receiver.close();
        }
        report({
          result: 'awaiting-browser',
          browserEntry: `${local}/portal`,
          controlOrigin: local,
          subscriptionId: context.subscriptionId,
          invoiceId: initialInvoice,
          previousCard: 'Mastercard ending 4444',
        });
        const deadline = Date.now() + 1_200_000;
        while (!finish && Date.now() < deadline) await delay(500);
        assert(finish, '浏览器观察未在截止前完成');
        const customer = await sdk.customers.retrieve(context.customerId);
        assert(!customer.deleted);
        const currentSubscription = await sdk.subscriptions.retrieve(context.subscriptionId);
        const currentMethod =
          idOf(currentSubscription.default_payment_method) ??
          idOf(customer.invoice_settings.default_payment_method);
        const customerMethod = idOf(customer.invoice_settings.default_payment_method);
        const changed = [currentMethod, customerMethod].find((id) => id && id !== previousMethod);
        if (changed) {
          const method = await sdk.paymentMethods.retrieve(changed);
          assert.equal(method.customer, context.customerId);
          report({
            caseId: 'OPEN-01',
            result: 'passed',
            methodChanged: true,
            brand: method.card?.brand,
            last4: method.card?.last4,
          });
        } else
          report({
            caseId: 'OPEN-01',
            result: 'failed',
            reason: 'Portal操作后未观察到默认付款方式变化',
          });
        report({
          caseId: 'OPEN-02',
          result: invoiceObserved ? 'passed' : 'failed',
          invoiceId: initialInvoice,
          amountMinor: 1500,
          currency: 'usd',
          browserObserved: invoiceObserved,
        });
      } finally {
        await control.close();
        await receiver.close();
        tunnel?.kill('SIGTERM');
      }
    },
  );
}

run().catch(() => {
  report({
    result: 'failed',
    reason: 'remaining-probe-setup-or-cleanup-failed',
    businessCodeChanged: false,
  });
  process.exitCode = 1;
});
