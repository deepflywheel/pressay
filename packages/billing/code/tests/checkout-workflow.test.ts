import { describe, expect, it, vi } from 'vitest';

import {
  CheckoutInvariantError,
  createCheckout,
  type CheckoutProvisioningContext,
  type ProviderCheckoutSurface,
} from '../src/index.js';

const NOW = new Date('2026-08-24T12:00:00.000Z');
const EXPIRES_AT = new Date(NOW.getTime() + 31 * 60_000);

function prepared(attemptStatus: CheckoutProvisioningContext['attempt']['status']) {
  const context: CheckoutProvisioningContext = {
    order: {
      id: 'order-1',
      requestId: 'request-1',
      userId: 'user-1',
      orderNumber: 'ORDER-1',
      productId: 'product-1',
      priceId: 'price-1',
      amountMinor: 2_000,
      currency: 'USD',
      purchaseTerms: { kind: 'one_time', servicePeriod: 'one_month' },
      status: 'pending',
      termsVersion: 'terms-v1',
      refundPolicyVersion: 'refund-v1',
      createdAt: NOW,
      expiresAt: EXPIRES_AT,
    },
    attempt: {
      id: 'attempt-1',
      orderId: 'order-1',
      provider: 'stripe',
      status: attemptStatus,
      providerCustomerId: 'cus_1',
      providerCheckoutId: attemptStatus === 'open' ? 'cs_1' : null,
      checkoutUrl: attemptStatus === 'open' ? 'https://checkout.stripe.com/c/pay/cs_1' : null,
      createdAt: NOW,
      expiresAt: EXPIRES_AT,
    },
    binding: {
      priceId: 'price-1',
      provider: 'stripe',
      providerProductId: 'prod_1',
      providerPriceId: 'price_provider_1',
      providerLookupKey: 'lookup_1',
      environment: 'sandbox',
      verifiedAt: NOW,
    },
  };
  return { context, productProjection: { estimatedEndsAt: EXPIRES_AT } };
}

const SURFACE: ProviderCheckoutSurface = {
  provider: 'stripe',
  environment: 'sandbox',
  orderId: 'order-1',
  providerCheckoutId: 'cs_1',
  providerCustomerId: 'cus_1',
  providerPriceId: 'price_provider_1',
  checkoutUrl: 'https://checkout.stripe.com/c/pay/cs_1',
  amountMinor: 2_000,
  currency: 'USD',
  purchaseTerms: { kind: 'one_time', servicePeriod: 'one_month' },
  expiresAt: EXPIRES_AT,
};

function fixture() {
  const prepare = vi.fn(async () => ({
    kind: 'created' as const,
    checkout: prepared('preparing'),
  }));
  const createSeed = vi.fn(() => ({
    orderId: 'order-1',
    orderNumber: 'ORDER-1',
    attemptId: 'attempt-1',
    now: NOW,
    expiresAt: EXPIRES_AT,
  }));
  const ensure = vi.fn(async () => ({
    userId: 'user-1',
    provider: 'stripe' as const,
    providerCustomerId: 'cus_1',
    environment: 'sandbox' as const,
    productCustomer: null,
  }));
  return {
    prepare,
    createSeed,
    ensure,
    input: {
      command: {
        userId: 'user-1',
        requestId: 'request-1',
        priceId: 'price-1',
        termsVersion: 'terms-v1',
        refundPolicyVersion: 'refund-v1',
        termsAccepted: true,
      },
      requiredTermsVersion: 'terms-v1',
      requiredRefundPolicyVersion: 'refund-v1',
      now: NOW,
      createSeed,
      catalog: {
        async select() {
          return {
            productId: 'product-1',
            priceId: 'price-1',
            amountMinor: 2_000,
            currency: 'USD' as const,
            purchaseTerms: {
              kind: 'one_time' as const,
              servicePeriod: 'one_month' as const,
            },
            binding: prepared('preparing').context.binding,
            productPolicy: { plan: 'pro' },
          };
        },
      },
      customer: {
        ensure,
      },
      preparation: { prepare },
      gateway: {
        async provision() {
          return SURFACE;
        },
      },
      surfaceStore: {
        async attach() {
          return prepared('open').context;
        },
      },
    },
  };
}

describe('createCheckout', () => {
  it('owns the common prepare and Provider provisioning sequence', async () => {
    const value = fixture();
    await expect(createCheckout(value.input)).resolves.toEqual({
      kind: 'ready',
      created: true,
      checkout: prepared('open'),
      surface: SURFACE,
    });
    expect(value.prepare).toHaveBeenCalledOnce();
  });

  it('rejects stale terms before Catalog, Customer, or persistence I/O', async () => {
    const value = fixture();
    const select = vi.spyOn(value.input.catalog, 'select');
    await expect(
      createCheckout({
        ...value.input,
        command: { ...value.input.command, termsVersion: 'stale' },
      }),
    ).resolves.toEqual({ kind: 'request_conflict' });
    expect(select).not.toHaveBeenCalled();
    expect(value.prepare).not.toHaveBeenCalled();
  });

  it('returns an already open persisted surface without Provider creation', async () => {
    const value = fixture();
    value.prepare.mockResolvedValue({
      kind: 'existing',
      checkout: prepared('open'),
    });
    const provision = vi.spyOn(value.input.gateway, 'provision');
    await expect(createCheckout(value.input)).resolves.toMatchObject({
      kind: 'ready',
      created: false,
      surface: SURFACE,
    });
    expect(provision).not.toHaveBeenCalled();
  });

  it('recovers an existing request before new-purchase I/O', async () => {
    const value = fixture();
    const select = vi.spyOn(value.input.catalog, 'select');
    const provision = vi.spyOn(value.input.gateway, 'provision');
    await expect(
      createCheckout({
        ...value.input,
        recovery: {
          async recover() {
            return { kind: 'existing' as const, checkout: prepared('open') };
          },
        },
      }),
    ).resolves.toEqual({
      kind: 'ready',
      created: false,
      checkout: prepared('open'),
      surface: SURFACE,
    });
    expect(select).not.toHaveBeenCalled();
    expect(value.ensure).not.toHaveBeenCalled();
    expect(value.createSeed).not.toHaveBeenCalled();
    expect(value.prepare).not.toHaveBeenCalled();
    expect(provision).not.toHaveBeenCalled();
  });

  it('reconciles an expired recovery once and reloads its persisted winner', async () => {
    const value = fixture();
    const recover = vi
      .fn()
      .mockResolvedValueOnce({
        kind: 'expired' as const,
        checkout: prepared('open'),
      })
      .mockResolvedValueOnce({
        kind: 'existing' as const,
        checkout: prepared('open'),
      });
    const reconcile = vi.fn(async () => undefined);
    await expect(
      createCheckout({
        ...value.input,
        recovery: { recover },
        expired: { reconcile },
      }),
    ).resolves.toMatchObject({
      kind: 'ready',
      created: false,
      surface: SURFACE,
    });
    expect(recover).toHaveBeenCalledTimes(2);
    expect(reconcile).toHaveBeenCalledOnce();
    expect(value.prepare).not.toHaveBeenCalled();
  });

  it('rejects a created Checkout that ignores the shared creation seed', async () => {
    const value = fixture();
    const checkout = prepared('preparing');
    value.prepare.mockResolvedValue({
      kind: 'created',
      checkout: {
        ...checkout,
        context: {
          ...checkout.context,
          attempt: { ...checkout.context.attempt, id: 'attempt-drift' },
        },
      },
    });
    await expect(createCheckout(value.input)).rejects.toBeInstanceOf(CheckoutInvariantError);
  });
});
