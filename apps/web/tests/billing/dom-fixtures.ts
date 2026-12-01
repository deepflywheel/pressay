import { afterEach, beforeEach, vi } from 'vitest';
import type { BillingOffer, BillingOrderView, GetBillingAccountResponse } from '@pressay/contracts';
import { billingApi } from '../../src/lib/billing';
import { BILLING_COPY, type BillingCopy } from '../../src/content/billing';

export const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
export const month: BillingOffer = {
  id: 'pressay_pro_monthly_usd_v2',
  productId: 'pressay_pro',
  plan: 'pro',
  interval: 'month',
  intervalCount: 1,
  amountMinor: 1500,
  currency: 'USD',
  taxInclusive: false,
  purchaseMode: 'subscription',
};
export const year: BillingOffer = {
  ...month,
  id: 'pressay_pro_yearly_usd_v2',
  interval: 'year',
  amountMinor: 12000,
};
export const catalog = {
  offers: [month, year],
  termsVersion: '2026-11-02',
  refundPolicyVersion: '2026-11-02',
};
export const free: GetBillingAccountResponse = {
  entitlement: { source: 'free', paidThrough: null },
  subscription: null,
  purchasableOfferIds: [month.id, year.id],
  switchableOfferIds: [],
  actions: [],
  availability: 'available',
};
export const active: GetBillingAccountResponse = {
  ...free,
  entitlement: { source: 'pro', paidThrough: '2027-01-02T00:00:00Z' },
  purchasableOfferIds: [],
  switchableOfferIds: [],
  actions: ['open_portal'],
  subscription: {
    id,
    revision: 4,
    offer: month,
    state: 'active',
    periodStartsAt: '2026-12-02T00:00:00Z',
    periodEndsAt: '2027-01-02T00:00:00Z',
    renews: true,
    scheduledChange: null,
    processingChangeId: null,
  },
};
export const order: BillingOrderView = {
  id,
  offer: month,
  status: 'pending',
  checkoutState: 'open',
  checkoutUrl: 'https://checkout.stripe.com/c/pay/example',
  checkoutExpiresAt: '2099-01-01T00:00:00Z',
  paidAt: null,
  serviceStartsAt: null,
  serviceEndsAt: null,
  refundedAmountMinor: 0,
  createdAt: '2026-11-02T00:00:00Z',
};
export const copy = Object.fromEntries(
  Object.entries(BILLING_COPY).map(([key, value]) => [key, value['en-US']]),
) as BillingCopy;

export const disabled = (element: Element) =>
  element.hasAttribute('disabled') || element.getAttribute('aria-disabled') === 'true';
export const identity = (email = 'a@example.com') => ({
  user: { id: email, email, createdAt: '2026-01-01T00:00:00Z' },
  entitlement: { source: 'free' as const },
});
export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  return {
    promise: new Promise<T>((done, fail) => {
      resolve = done;
      reject = fail;
    }),
    resolve,
    reject,
  };
}

export function setupBillingDom(unmount: () => Promise<void>) {
  const assign = vi.fn();
  const replace = vi.fn();
  beforeEach(() => {
    assign.mockReset();
    replace.mockReset();
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: {
        ...window.location,
        pathname: '/en/subscribe/',
        search: '',
        hash: '',
        assign,
        replace,
      },
    });
    vi.stubGlobal('BroadcastChannel', undefined);
    vi.spyOn(billingApi, 'session').mockResolvedValue(identity());
    vi.spyOn(billingApi, 'offers').mockResolvedValue(catalog);
    vi.spyOn(billingApi, 'account').mockResolvedValue(free);
    vi.spyOn(billingApi, 'plans').mockResolvedValue({
      plans: [
        { id: 'free', action: 'use_free' },
        { id: 'pro', action: 'choose_pro' },
        { id: 'enterprise', action: 'contact_sales' },
      ],
      salesEmail: 'support@deepflywheel.com',
    });
  });
  afterEach(async () => {
    await unmount();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  return { assign, replace };
}
