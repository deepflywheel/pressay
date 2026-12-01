import { describe, expect, it, vi } from 'vitest';

import {
  CheckoutInvariantError,
  provisionCheckoutSurface,
  type CheckoutProvisioningContext,
  type ProviderCheckoutSurface,
} from '../src/index.js';

const NOW = new Date('2026-08-24T12:00:00.000Z');

function context(
  status: CheckoutProvisioningContext['attempt']['status'] = 'preparing',
): CheckoutProvisioningContext {
  return {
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
      expiresAt: new Date(NOW.getTime() + 31 * 60_000),
    },
    attempt: {
      id: 'attempt-1',
      orderId: 'order-1',
      provider: 'stripe',
      status,
      providerCustomerId: status === 'open' ? 'cus_1' : null,
      providerCheckoutId: status === 'open' ? 'cs_1' : null,
      checkoutUrl: status === 'open' ? 'https://checkout.stripe.com/c/pay/cs_1' : null,
      createdAt: NOW,
      expiresAt: new Date(NOW.getTime() + 31 * 60_000),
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
  expiresAt: new Date(NOW.getTime() + 31 * 60_000),
};

describe('provisionCheckoutSurface', () => {
  it.each(['EUR', 'CNY', 'usd', ''])(
    'rejects non-USD payment currency %j before calling the provider',
    async (currency) => {
      const checkout = context();
      const provision = vi.fn(async () => SURFACE);
      const attach = vi.fn(async () => context('open'));
      const invalid = {
        ...checkout,
        order: { ...checkout.order, currency },
      } as CheckoutProvisioningContext;
      await expect(
        provisionCheckoutSurface({
          context: invalid,
          now: NOW,
          gateway: { provision },
          store: { attach },
        }),
      ).rejects.toBeInstanceOf(CheckoutInvariantError);
      expect(provision).not.toHaveBeenCalled();
      expect(attach).not.toHaveBeenCalled();
    },
  );

  it.each(['/c/pay/', '/g/pay/', '/pay/'])(
    '核验并持久保存 Stripe 托管支付路径 %s',
    async (prefix) => {
      const surface = { ...SURFACE, checkoutUrl: `https://checkout.stripe.com${prefix}cs_1` };
      const attached = {
        ...context('open'),
        attempt: { ...context('open').attempt, checkoutUrl: surface.checkoutUrl },
      };
      const provision = vi.fn(async () => surface);
      const attach = vi.fn(async () => attached);
      await expect(
        provisionCheckoutSurface({
          context: context(),
          now: NOW,
          gateway: { provision },
          store: { attach },
        }),
      ).resolves.toEqual({
        context: attached,
        surface,
      });
      expect(provision).toHaveBeenCalledWith({ context: context(), now: NOW });
      expect(attach).toHaveBeenCalledWith({
        context: context(),
        surface,
        now: NOW,
      });
    },
  );

  it('rejects Provider drift before persistence', async () => {
    const attach = vi.fn();
    await expect(
      provisionCheckoutSurface({
        context: context(),
        now: NOW,
        gateway: {
          async provision() {
            return { ...SURFACE, amountMinor: 2_001 };
          },
        },
        store: { attach },
      }),
    ).rejects.toBeInstanceOf(CheckoutInvariantError);
    expect(attach).not.toHaveBeenCalled();
  });

  it.each([
    'https://user@checkout.stripe.com/g/pay/cs_1',
    'http://checkout.stripe.com/g/pay/cs_1',
    'https://checkout.stripe.com:8443/g/pay/cs_1',
    'https://checkout.stripe.com.example.com/g/pay/cs_1',
    'https://checkout.stripe.com/g/other/cs_1',
  ])('持久保存前拒绝非托管支付 URL：%s', async (checkoutUrl) => {
    const attach = vi.fn();
    await expect(
      provisionCheckoutSurface({
        context: context(),
        now: NOW,
        gateway: {
          async provision() {
            return {
              ...SURFACE,
              checkoutUrl,
            };
          },
        },
        store: { attach },
      }),
    ).rejects.toBeInstanceOf(CheckoutInvariantError);
    expect(attach).not.toHaveBeenCalled();
  });

  it('fails closed when the atomic attachment is not observed', async () => {
    await expect(
      provisionCheckoutSurface({
        context: context(),
        now: NOW,
        gateway: {
          async provision() {
            return SURFACE;
          },
        },
        store: {
          async attach() {
            return null;
          },
        },
      }),
    ).rejects.toThrow('not observed in persistence');
  });

  it('only provisions a preparing Attempt', async () => {
    await expect(
      provisionCheckoutSurface({
        context: context('open'),
        now: NOW,
        gateway: {
          async provision() {
            return SURFACE;
          },
        },
        store: {
          async attach() {
            return context('open');
          },
        },
      }),
    ).rejects.toThrow('Only a preparing Attempt');
  });

  it('rejects persistence that changes the Provider expiry', async () => {
    const attached = context('open');
    await expect(
      provisionCheckoutSurface({
        context: context(),
        now: NOW,
        gateway: {
          async provision() {
            return SURFACE;
          },
        },
        store: {
          async attach() {
            return {
              ...attached,
              attempt: {
                ...attached.attempt,
                expiresAt: new Date(SURFACE.expiresAt.getTime() + 1_000),
              },
            };
          },
        },
      }),
    ).rejects.toThrow('differs from the Provider result');
  });
});
