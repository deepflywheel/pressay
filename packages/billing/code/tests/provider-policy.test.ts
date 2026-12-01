import { createHmac } from 'node:crypto';
import Stripe from 'stripe';

import { describe, expect, it, vi } from 'vitest';

import {
  RevenueCatWebhookAdapter,
  RevenueCatWebhookVerificationError,
} from '../src/adapters/revenuecat-webhook.js';
import {
  RevenueCatProvider,
  type RevenueCatIntegrationPolicy,
} from '../src/adapters/revenuecat.js';
import {
  StripeBillingAdapter,
  StripeProviderConfigurationError,
  type StripeBillingIntegrationPolicy,
} from '../src/adapters/stripe.js';

type TestPaymentKind = 'immediate_payment';

const stripePolicy: StripeBillingIntegrationPolicy<TestPaymentKind> = {
  developmentMetadata: {
    marker: 'fixture',
    binding: 'fixture_portal_v1',
  },
  idempotencyNamespace: 'fixture',
  checkout: {
    paymentKind: 'immediate_payment',
    billingAddressCollection: 'auto',
    automaticTaxEnabled: { test: false, live: true },
    adaptivePricingEnabled: true,
    allowPromotionCodes: true,
    subscription: {
      paymentMethodTypes: ['mock_subscription_pay'],
      paymentMethodOptions: null,
    },
    payment: {
      paymentMethodTypes: ['mock_immediate_pay'],
      paymentMethodOptions: null,
      invoiceCreationEnabled: false,
    },
  },
  developmentCatalog: {
    billingScheme: 'per_unit',
    taxBehavior: 'exclusive',
    subscriptionRecurring: {
      interval: 'year',
      intervalCount: 2,
      usageType: 'metered',
    },
  },
  developmentPortal: {
    displayName: 'Fixture Portal',
    capabilities: {
      customerUpdate: { enabled: true, allowedUpdates: ['email'] },
      invoiceHistoryEnabled: false,
      paymentMethodUpdateEnabled: false,
      subscriptionCancel: {
        enabled: false,
        mode: 'immediately',
        prorationBehavior: 'create_prorations',
      },
      subscriptionUpdate: {
        enabled: true,
        allowedUpdates: ['quantity'],
      },
    },
  },
};

function createStripe(integration: unknown): StripeBillingAdapter<string> {
  return new StripeBillingAdapter({
    secretKey: 'sk_test_provider_policy_fixture',
    webhookSecret: 'whsec_provider_policy_fixture',
    mode: 'test',
    integration: integration as StripeBillingIntegrationPolicy<string>,
  });
}

describe('Stripe integration policy boundary', () => {
  it.each(['/c/pay/', '/g/pay/', '/pay/'])(
    'SDK 接受 Stripe 托管 Checkout 路径 %s',
    async (prefix) => {
      const url = `https://checkout.stripe.com${prefix}cs_test_fixture`;
      const adapter = new StripeBillingAdapter(
        {
          secretKey: 'rk_test_fixture',
          mode: 'test',
          webhookSecret: 'whsec_fixture',
          integration: stripePolicy,
        },
        {
          httpClient: Stripe.createFetchHttpClient(
            async () =>
              new Response(
                JSON.stringify({
                  id: 'cs_test_fixture',
                  url,
                  livemode: false,
                  mode: 'subscription',
                  status: 'open',
                  payment_status: 'unpaid',
                  amount_total: 1500,
                  currency: 'usd',
                  customer: 'cus_fixture',
                  payment_intent: null,
                  subscription: null,
                  invoice: null,
                  expires_at: 1800000000,
                  automatic_tax: { enabled: true, status: 'requires_location_inputs' },
                  metadata: {},
                }),
                { status: 200 },
              ),
          ),
        },
      );
      await expect(adapter.getCheckoutSession('cs_test_fixture')).resolves.toMatchObject({ url });
    },
  );

  it.each([
    ['test', 'sk_test_fixture'],
    ['test', 'rk_test_fixture'],
    ['live', 'sk_live_fixture'],
    ['live', 'rk_live_fixture'],
  ] as const)('将 %s 环境的服务端凭据原样交给 SDK：%s', async (mode, secretKey) => {
    let authorization: string | null = null;
    const adapter = new StripeBillingAdapter(
      {
        secretKey,
        mode,
        webhookSecret: 'whsec_fixture',
        integration: stripePolicy,
      },
      {
        httpClient: Stripe.createFetchHttpClient(async (_url, init) => {
          authorization = new Headers(init?.headers).get('Authorization');
          return new Response(JSON.stringify({ error: { message: 'fixture request captured' } }), {
            status: 400,
          });
        }),
      },
    );
    await expect(adapter.getAccount()).rejects.toThrow('fixture request captured');
    expect(authorization).toBe(`Bearer ${secretKey}`);
  });

  it.each([
    ['test', 'rk_live_fixture'],
    ['live', 'rk_test_fixture'],
    ['test', 'sk_live_fixture'],
    ['live', 'sk_test_fixture'],
    ['test', 'pk_test_fixture'],
    ['live', 'pk_live_fixture'],
    ['test', 'unknown_fixture'],
  ] as const)('拒绝 %s 环境的非服务端或跨环境凭据：%s', (mode, secretKey) => {
    expect(
      () =>
        new StripeBillingAdapter({
          secretKey,
          mode,
          webhookSecret: 'whsec_fixture',
          integration: stripePolicy,
        }),
    ).toThrow(StripeProviderConfigurationError);
  });

  it('keeps retry expiry and idempotency key bound to the persisted attempt', async () => {
    const createdAt = new Date('2026-09-09T00:00:00Z');
    const expiresAt = new Date(createdAt.getTime() + 30 * 60_000);
    let now = new Date(createdAt.getTime() + 1_000);
    const adapter = new StripeBillingAdapter(
      {
        secretKey: 'sk_test_provider_policy_fixture',
        webhookSecret: 'whsec_fixture',
        mode: 'test',
        integration: stripePolicy,
      },
      { now: () => now },
    );
    const create = vi
      .spyOn(adapter, 'createCheckoutSession')
      .mockRejectedValue(new Error('fixture timeout'));
    const input = {
      context: {
        order: {
          id: 'order-1',
          requestId: 'request-1',
          userId: 'user-1',
          orderNumber: 'ORDER-1',
          productId: 'product-1',
          priceId: 'price-1',
          amountMinor: 300,
          currency: 'USD',
          purchaseTerms: { kind: 'one_time', servicePeriod: 'one_month' } as const,
          status: 'pending' as const,
          termsVersion: 'v1',
          refundPolicyVersion: 'v1',
          createdAt,
          expiresAt,
        },
        attempt: {
          id: 'attempt-1',
          orderId: 'order-1',
          provider: 'stripe' as const,
          status: 'preparing' as const,
          providerCustomerId: 'cus_fixture',
          providerCheckoutId: null,
          checkoutUrl: null,
          createdAt,
          expiresAt,
        },
        binding: {
          priceId: 'price-1',
          provider: 'stripe' as const,
          providerProductId: 'prod_fixture',
          providerPriceId: 'price_fixture',
          providerLookupKey: 'lookup_fixture',
          environment: 'sandbox' as const,
          verifiedAt: createdAt,
        },
      },
      successUrl: 'https://example.com/success',
      cancelUrl: 'https://example.com/cancel',
      statementDescriptor: 'FIXTURE',
    };
    await expect(adapter.createCheckoutSurface(input)).rejects.toThrow('fixture timeout');
    now = new Date(now.getTime() + 10_000);
    await expect(adapter.createCheckoutSurface(input)).rejects.toThrow('fixture timeout');
    expect(create.mock.calls[0]?.[0]).toEqual(create.mock.calls[1]?.[0]);
    expect(create.mock.calls[0]?.[0].expiresAt).toEqual(
      new Date(createdAt.getTime() + 31 * 60_000),
    );
  });

  it.each([
    [['card', 'alipay'], 'statement_descriptor_suffix'],
    [['alipay'], 'statement_descriptor'],
  ] as const)('uses the supported descriptor parameter for %j', async (methods, field) => {
    let body = new URLSearchParams();
    const adapter = new StripeBillingAdapter(
      {
        secretKey: 'sk_test_provider_policy_fixture',
        webhookSecret: 'whsec_provider_policy_fixture',
        mode: 'test',
        integration: {
          ...stripePolicy,
          checkout: {
            ...stripePolicy.checkout,
            payment: { ...stripePolicy.checkout.payment, paymentMethodTypes: methods },
          },
        },
      },
      {
        now: () => new Date('2026-09-09T00:00:00Z'),
        httpClient: Stripe.createFetchHttpClient(async (_url, init) => {
          body = new URLSearchParams(String(init?.body));
          return new Response(JSON.stringify({ error: { message: 'fixture request captured' } }), {
            status: 400,
          });
        }),
      },
    );
    await expect(
      adapter.createCheckoutSession({
        kind: 'immediate_payment',
        priceId: 'price_fixture',
        customerId: 'cus_fixture',
        successUrl: 'https://example.com/success',
        cancelUrl: 'https://example.com/cancel',
        expiresAt: new Date('2026-09-09T01:00:00Z'),
        idempotencyKey: 'fixture-checkout',
        statementDescriptor: 'FIXTURE',
        metadata: {
          userId: 'user-1',
          orderId: 'order-1',
          orderNumber: 'ORDER-1',
          productId: 'product-1',
          offerId: 'offer-1',
        },
      }),
    ).rejects.toThrow('fixture request captured');
    expect(body.get(`payment_intent_data[${field}]`)).toBe('FIXTURE');
    const other =
      field === 'statement_descriptor' ? 'statement_descriptor_suffix' : 'statement_descriptor';
    expect(body.has(`payment_intent_data[${other}]`)).toBe(false);
    expect(methods.map((_, i) => body.get(`payment_method_types[${i}]`))).toEqual(methods);
  });

  it('accepts a complete provider-neutral policy', () => {
    expect(() => createStripe(stripePolicy)).not.toThrow();
  });

  it.each([
    ['missing policy', undefined],
    [
      'reserved payment kind',
      {
        ...stripePolicy,
        checkout: { ...stripePolicy.checkout, paymentKind: 'subscription' },
      },
    ],
    [
      'missing environment tax decision',
      {
        ...stripePolicy,
        checkout: {
          ...stripePolicy.checkout,
          automaticTaxEnabled: { test: false },
        },
      },
    ],
    [
      'empty payment methods',
      {
        ...stripePolicy,
        checkout: {
          ...stripePolicy.checkout,
          payment: {
            ...stripePolicy.checkout.payment,
            paymentMethodTypes: [],
          },
        },
      },
    ],
    [
      'invalid catalog recurrence',
      {
        ...stripePolicy,
        developmentCatalog: {
          ...stripePolicy.developmentCatalog,
          subscriptionRecurring: {
            ...stripePolicy.developmentCatalog.subscriptionRecurring,
            intervalCount: 0,
          },
        },
      },
    ],
    [
      'invalid Portal capability',
      {
        ...stripePolicy,
        developmentPortal: {
          ...stripePolicy.developmentPortal,
          capabilities: {
            ...stripePolicy.developmentPortal.capabilities,
            subscriptionCancel: {
              ...stripePolicy.developmentPortal.capabilities.subscriptionCancel,
              prorationBehavior: 'silently_discard',
            },
          },
        },
      },
    ],
  ])('fails closed for %s', (_name, policy) => {
    expect(() => createStripe(policy)).toThrow(StripeProviderConfigurationError);
  });
});

const revenueCatPolicy: RevenueCatIntegrationPolicy = {
  isValidPublicApiKey: (value) => /^public_fixture_/u.test(value),
  isValidCanonicalAppUserId: (value) => /^account:[a-z]+$/u.test(value),
  receiptPlatform: 'fixture_store',
};

describe('RevenueCat integration policy boundary', () => {
  it('uses injected key, identity, and receipt-platform decisions', async () => {
    const request = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            request_date: '2026-08-24T12:00:00Z',
            subscriber: {
              original_app_user_id: 'account:alpha',
              entitlements: {},
              subscriptions: {},
              non_subscriptions: {},
            },
          }),
          { status: 200 },
        ),
    );
    const provider = new RevenueCatProvider({
      publicApiKey: 'public_fixture_key',
      integration: revenueCatPolicy,
      fetch: request,
    });

    await provider.importReceipt({
      appUserId: 'account:alpha',
      fetchToken: 'receipt_fixture',
      presentedOfferingIdentifier: 'offering_fixture',
    });
    await expect(provider.getCustomerSnapshot('lookup/identity')).resolves.toMatchObject({
      originalAppUserId: 'account:alpha',
    });

    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[0]?.[1]?.headers).toMatchObject({
      'X-Platform': 'fixture_store',
    });
  });

  it.each([
    ['missing policy', undefined],
    [
      'missing key validator',
      {
        ...revenueCatPolicy,
        isValidPublicApiKey: undefined,
      },
    ],
    [
      'illegal receipt platform',
      {
        ...revenueCatPolicy,
        receiptPlatform: 'fixture/store',
      },
    ],
  ])('fails closed for %s', (_name, policy) => {
    expect(
      () =>
        new RevenueCatProvider({
          publicApiKey: 'public_fixture_key',
          integration: policy as RevenueCatIntegrationPolicy,
        }),
    ).toThrow(TypeError);
  });

  it('rejects values when injected validators deny or throw', async () => {
    expect(
      () =>
        new RevenueCatProvider({
          publicApiKey: 'denied_key',
          integration: revenueCatPolicy,
        }),
    ).toThrow('invalid format');
    const provider = new RevenueCatProvider({
      publicApiKey: 'public_fixture_key',
      integration: {
        ...revenueCatPolicy,
        isValidCanonicalAppUserId: () => {
          throw new Error('validator failure');
        },
      },
    });
    await expect(
      provider.importReceipt({
        appUserId: 'account:alpha',
        fetchToken: 'receipt_fixture',
        presentedOfferingIdentifier: 'offering_fixture',
      }),
    ).rejects.toThrow('input is invalid');
  });
});

describe('RevenueCat Webhook identity policy boundary', () => {
  const now = new Date('2026-08-24T12:00:00Z');
  const timestamp = Math.floor(now.getTime() / 1_000);
  const signingSecret = 'webhook_policy_fixture_secret';

  function webhookBody(aliases: readonly string[]): Buffer {
    return Buffer.from(
      JSON.stringify({
        api_version: '1.0',
        event: {
          id: 'event_fixture',
          type: 'INITIAL_PURCHASE',
          event_timestamp_ms: now.getTime(),
          app_id: 'app_fixture',
          app_user_id: 'account:alpha',
          original_app_user_id: '$anonymous:fixture',
          aliases,
          environment: 'SANDBOX',
          store: 'FIXTURE_STORE',
        },
      }),
      'utf8',
    );
  }

  function signature(rawBody: Uint8Array): string {
    const digest = createHmac('sha256', signingSecret)
      .update(String(timestamp), 'ascii')
      .update('.', 'ascii')
      .update(rawBody)
      .digest('hex');
    return `t=${timestamp},v1=${digest}`;
  }

  function webhookAdapter(integration: unknown): RevenueCatWebhookAdapter {
    return new RevenueCatWebhookAdapter({
      authorization: 'Bearer webhook-policy-fixture',
      signingSecret,
      appId: 'app_fixture',
      environment: 'SANDBOX',
      expectedStore: 'FIXTURE_STORE',
      integration: integration as RevenueCatIntegrationPolicy,
      now: () => now,
    });
  }

  it('uses the injected identity classifier for subjects and aliases', () => {
    const adapter = webhookAdapter(revenueCatPolicy);
    const accepted = webhookBody(['account:alpha', '$anonymous:fixture']);
    expect(
      adapter.verify({
        rawBody: accepted,
        authorization: 'Bearer webhook-policy-fixture',
        signature: signature(accepted),
      }).event.subjectUserId,
    ).toBe('account:alpha');

    const ambiguous = webhookBody(['account:alpha', 'account:beta']);
    expect(() =>
      adapter.verify({
        rawBody: ambiguous,
        authorization: 'Bearer webhook-policy-fixture',
        signature: signature(ambiguous),
      }),
    ).toThrow(RevenueCatWebhookVerificationError);
  });

  it.each([
    ['missing policy', undefined],
    ['missing identity classifier', {}],
  ])('fails closed for %s', (_name, policy) => {
    expect(() => webhookAdapter(policy)).toThrow(TypeError);
  });
});
