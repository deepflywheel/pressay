import { randomUUID } from 'node:crypto';
import { vi } from 'vitest';
import type { StripeInvoiceSnapshot } from '@deepflywheel/billing/stripe';
import { userRepository } from '../../src/data-access/user.repository.js';
import { resetServerEnvForTests } from '../../src/config/env.js';
import { configureBilling, billingProvider } from '../../src/modules/billing/runtime.js';
import {
  OFFERS,
  TERMS_VERSION,
  type BillingConfig,
  type BillingCommandRequest,
} from '../../src/modules/billing/model.js';
import {
  prepareOrder,
  saveCustomer,
  saveSubscription,
  accountForUser,
  attemptForOrder,
  createCommand,
  commandView,
} from '../../src/modules/billing/repository.js';
import type {
  BillingProvider,
  ProviderPayment,
  ProviderSubscription,
  ProviderCheckout,
} from '../../src/modules/billing/provider.js';
export const billingTestConfig: BillingConfig = {
  enabled: true,
  realm: 'global',
  environment: 'sandbox',
  accountId: 'acct_pressaytest',
  secretKey: 'sk_test_localfixture',
  webhookSecret: 'whsec_localfixture',
  paymentMethodConfigurationId: 'pmc_pressaytest',
  monthlyPaymentMethodConfigurationId: 'pmc_pressaymonthlytest',
  portalConfigurationId: 'bpc_pressaytest',
  alipayRecurringEnabled: false,
  automaticTaxEnabled: true,
  websiteOrigin: 'http://127.0.0.1:10041',
};
export const acceptance = {
  termsVersion: TERMS_VERSION,
  refundPolicyVersion: TERMS_VERSION,
  locale: 'en-US' as const,
};
export const metadata = {
  userId: null,
  orderId: null,
  orderNumber: null,
  productId: null,
  offerId: null,
};
export function configureBillingFixture(provider?: BillingProvider): void {
  vi.stubEnv('NODE_ENV', 'test');
  vi.stubEnv('DF_REALM', 'global');
  vi.stubEnv('PRESSAY_BILLING_ENABLED', 'true');
  vi.stubEnv('PRESSAY_BETA_PRO_ENABLED', 'false');
  vi.stubEnv('PRESSAY_STRIPE_ENVIRONMENT', 'sandbox');
  vi.stubEnv('PRESSAY_STRIPE_ACCOUNT_ID', billingTestConfig.accountId);
  vi.stubEnv('PRESSAY_STRIPE_SECRET_KEY', billingTestConfig.secretKey);
  vi.stubEnv('PRESSAY_STRIPE_WEBHOOK_SECRET', billingTestConfig.webhookSecret);
  vi.stubEnv(
    'PRESSAY_STRIPE_PAYMENT_METHOD_CONFIGURATION_ID',
    billingTestConfig.paymentMethodConfigurationId,
  );
  vi.stubEnv('PRESSAY_STRIPE_PORTAL_CONFIGURATION_ID', billingTestConfig.portalConfigurationId);
  resetServerEnvForTests();
  configureBilling(billingTestConfig, provider);
}
export async function billingUser(): Promise<string> {
  return (await userRepository.findOrCreateByEmail(`${randomUUID()}@example.com`)).id;
}
export async function prepareMonthlyStripeOrder(userId?: string) {
  const user = userId ?? (await billingUser());
  const body = { requestId: randomUUID(), offerId: OFFERS[0]!.id, acceptance };
  const order = await prepareOrder(user, body, {
    productId: 'prod_pressay',
    priceId: 'price_monthly',
    taxCode: 'txcd_10103000',
  });
  const customer = `cus_${randomUUID()}`;
  await saveCustomer(order.billing_account_id, customer);
  const account = (await accountForUser(user))!;
  const attempt = (await attemptForOrder(order.id))!;
  return { user, body, order, account, attempt, customer };
}
// Create local pending orders and subscriptions, and return the receipt from Stripe. The caller triggers the settlement process.
export async function prepareMonthlyStripePayment() {
  const base = await prepareMonthlyStripeOrder();
  const now = Math.floor(Date.now() / 1000);
  const start = now - 3600;
  const end = now + 30 * 86400;
  const remote: ProviderSubscription = {
    id: `sub_${randomUUID()}`,
    customerId: base.customer,
    status: 'active',
    itemId: 'si_pressay',
    priceId: 'price_monthly',
    periodStart: new Date(start * 1000),
    periodEnd: new Date(end * 1000),
    cancelAtPeriodEnd: false,
    scheduleId: null,
    accountId: base.account.id,
    initialOrderId: base.order.id,
  };
  const subscription = await saveSubscription(remote);
  const invoice: StripeInvoiceSnapshot = {
    id: `in_${randomUUID()}`,
    livemode: false,
    customerId: base.customer,
    subscriptionId: remote.id,
    amountDue: 1500,
    amountPaid: 1500,
    currency: 'usd',
    billingReason: 'subscription_create',
    collectionMethod: 'charge_automatically',
    status: 'paid',
    statementDescriptor: 'PRESSAY',
    attempted: true,
    paidAt: now,
    periodStart: start,
    periodEnd: end,
    paymentIntentIds: ['pi_fixture'],
    chargeIds: ['ch_fixture'],
    payments: [
      {
        id: 'inpay_fixture',
        livemode: false,
        status: 'paid',
        amountPaid: 1500,
        currency: 'usd',
        paidAt: now,
        paymentIntentId: 'pi_fixture',
        chargeId: 'ch_fixture',
      },
    ],
    paymentMethodTypes: ['card'],
    automaticTaxEnabled: true,
    automaticTaxStatus: 'complete',
    providerTaxAmount: 0,
    buyerTaxCountry: 'US',
    buyerTaxSubdivision: 'CA',
    buyerTaxPostalCode: null,
    hostedInvoiceUrl: null,
    lines: [
      {
        id: 'il_fixture',
        amount: 1500,
        currency: 'usd',
        priceId: 'price_monthly',
        productId: 'prod_pressay',
        quantity: 1,
        periodStart: start,
        periodEnd: end,
        subscriptionId: remote.id,
        proration: false,
      },
    ],
    metadata,
  };
  const payment: ProviderPayment = {
    invoice,
    intent: {
      id: `pi_${randomUUID()}`,
      livemode: false,
      amount: 1500,
      amountReceived: 1500,
      currency: 'usd',
      customerId: base.customer,
      status: 'succeeded',
      paymentMethodTypes: ['card'],
      paymentMethodType: 'card',
      latestChargeId: null,
      statementDescriptor: 'PRESSAY',
      metadata,
    },
    charge: {
      id: `ch_${randomUUID()}`,
      livemode: false,
      amount: 1500,
      amountRefunded: 0,
      currency: 'usd',
      customerId: base.customer,
      paymentIntentId: null,
      balanceTransactionId: null,
      paymentMethodType: 'card',
      paid: true,
      refunded: false,
      receiptUrl: null,
      buyerBillingCountry: 'US',
      metadata,
    },
    balance: null,
  };
  const result: ProviderPayment = {
    ...payment,
    intent: { ...payment.intent, latestChargeId: payment.charge.id },
    charge: { ...payment.charge, paymentIntentId: payment.intent.id },
    invoice: {
      ...invoice,
      paymentIntentIds: [payment.intent.id],
      chargeIds: [payment.charge.id],
      payments: [
        {
          ...invoice.payments[0]!,
          paymentIntentId: payment.intent.id,
          chargeId: payment.charge.id,
        },
      ],
    },
  };
  return { ...base, remote, subscription, payment: result, start, end };
}
export function fakeProvider(
  input: {
    remote?: ProviderSubscription;
    payment?: ProviderPayment;
    checkout?: ProviderCheckout;
  } = {},
): BillingProvider {
  const missing = async (): Promise<never> => {
    throw new Error('Unexpected fixture provider operation');
  };
  return {
    assertAccount: vi.fn(async () => undefined),
    catalog: vi.fn(async (offer) => ({
      productId: 'prod_pressay',
      priceId: offer.interval === 'month' ? 'price_monthly' : 'price_yearly',
      taxCode: 'txcd_10103000',
    })),
    customer: vi.fn(async (account) => account.provider_customer_id ?? 'cus_recovered'),
    checkout: vi.fn(input.checkout ? async () => input.checkout! : missing),
    lookupCheckout: vi.fn(async () => input.checkout ?? null),
    readCheckout: vi.fn(input.checkout ? async () => input.checkout! : missing),
    expireCheckout: vi.fn(
      input.checkout ? async () => ({ ...input.checkout!, status: 'expired' }) : missing,
    ),
    subscription: vi.fn(input.remote ? async () => input.remote! : missing),
    configureSubscriptionPayments: vi.fn(async () => undefined),
    invoice: vi.fn(input.payment ? async () => input.payment!.invoice : missing),
    payment: vi.fn(async () => input.payment ?? null),
    invoices: vi.fn(async () => (input.payment ? [input.payment.invoice] : [])),
    change: vi.fn(missing),
    cancel: vi.fn(
      input.remote
        ? async () => ({
            ...input.remote!,
            status: 'cancelled',
            scheduleId: null,
          })
        : missing,
    ),
    portal: vi.fn(async () => 'https://billing.stripe.com/p/session_fixture'),
    event: vi.fn(() => ({
      id: 'evt_fixture',
      type: 'customer.subscription.updated',
      objectType: 'subscription' as const,
      objectId: input.remote?.id ?? null,
      createdAt: new Date(),
    })),
    refund: vi.fn(missing),
    dispute: vi.fn(missing),
    scan: vi.fn(async () => ({ events: [], cursor: null })),
  };
}

/** Construct a history of accepted retired API commands, continue to verify backend recovery and financial compatibility. */
export async function legacyChangeFixture(userId: string, body: BillingCommandRequest) {
  const binding =
    body.action === 'switch_interval'
      ? await billingProvider().catalog(OFFERS.find((offer) => offer.id === body.offerId)!)
      : undefined;
  return commandView((await createCommand(userId, body, binding)).id, userId);
}
