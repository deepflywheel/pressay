import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import Stripe from 'stripe';
import { STRIPE_API_VERSION } from '@deepflywheel/billing/stripe';
import { sandboxOptions } from './billing-sandbox.mjs';
import { OFFERS } from '../src/modules/billing/model.js';
import { PressayStripeProvider } from '../src/modules/billing/provider.js';

/** Independent execution of failed branches, ensuring that the failure of another lifecycle probe does not overshadow the results of this group. */
export async function runNegativeProbe(input: NodeJS.ProcessEnv): Promise<void> {
  const { config } = sandboxOptions(input, ['--verify']);
  const sdk = new Stripe(config.secretKey, {
    apiVersion: STRIPE_API_VERSION,
    timeout: 20_000,
    maxNetworkRetries: 2,
  });
  assert.equal((await sdk.accounts.retrieveCurrent()).id, config.accountId);
  assert.equal((await sdk.balance.retrieve()).livemode, false);
  const provider = new PressayStripeProvider(config);
  const binding = await provider.catalog(OFFERS[0]!);
  let failures = 0;
  for (const [method, expected] of [
    ['pm_card_chargeCustomerFail', 'requires_payment_method'],
    ['pm_card_authenticationRequired', 'requires_action'],
  ] as const) {
    let customerId: string | null = null;
    let subscriptionId: string | null = null;
    const caseId = `LC-03-stripe-${expected}`;
    try {
      const customer = await sdk.customers.create({
        metadata: {
          product: 'pressay',
          environment: 'sandbox',
          purpose: 'billing-minimum-negative',
          run_id: randomUUID(),
        },
      });
      customerId = customer.id;
      const card = await sdk.paymentMethods.attach(method, { customer: customer.id });
      const subscription = await sdk.subscriptions.create({
        customer: customer.id,
        items: [{ price: binding.priceId, quantity: 1 }],
        default_payment_method: card.id,
        payment_behavior: 'allow_incomplete',
        payment_settings: { payment_method_types: ['card'] },
        metadata: {
          product: 'pressay',
          environment: 'sandbox',
          purpose: 'billing-minimum-negative',
        },
      });
      subscriptionId = subscription.id;
      assert.equal(subscription.status, 'incomplete');
      const invoiceId =
        typeof subscription.latest_invoice === 'string'
          ? subscription.latest_invoice
          : subscription.latest_invoice?.id;
      assert(invoiceId);
      const invoice = await provider.invoice(invoiceId);
      assert.equal(invoice.amountPaid, 0);
      assert.equal(await provider.payment(invoice), null);
      const intentId = invoice.payments.find((row) => row.paymentIntentId)?.paymentIntentId;
      assert(intentId);
      assert.equal((await sdk.paymentIntents.retrieve(intentId)).status, expected);
      process.stdout.write(
        `${JSON.stringify({
          caseId,
          result: 'passed',
          layer: 'stripe-provider-api',
          subscriptionId,
          invoiceId,
          amountPaid: 0,
          verifiedPayment: false,
          paymentStatus: expected,
        })}\n`,
      );
    } catch (error) {
      failures++;
      process.stdout.write(
        `${JSON.stringify({
          caseId,
          result: 'failed',
          layer: 'stripe-provider-api',
          customerId,
          subscriptionId,
          error: error instanceof assert.AssertionError ? error.message : 'supplier-request-failed',
        })}\n`,
      );
    } finally {
      try {
        if (subscriptionId) await sdk.subscriptions.cancel(subscriptionId);
        if (customerId) await sdk.customers.del(customerId);
      } catch {
        failures++;
        process.stdout.write(
          `${JSON.stringify({ caseId, result: 'failed', phase: 'cleanup', customerId, subscriptionId })}\n`,
        );
      }
    }
  }
  if (failures) throw new Error(`${failures} 个失败结果已记录`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  runNegativeProbe(process.env).catch(() => {
    process.stderr.write('Stripe Sandbox 失败分支探针未全部通过；只记录，不修复业务实现。\n');
    process.exitCode = 1;
  });
}
