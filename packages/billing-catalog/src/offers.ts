import type { BillingOffer } from '@pressay/contracts';

/** Current public Stripe offers in API order. Historical prices stay on the server. */
export const PRO_OFFERS = Object.freeze([
  {
    id: 'pressay_pro_monthly_usd_v2',
    productId: 'pressay_pro',
    plan: 'pro',
    interval: 'month',
    intervalCount: 1,
    amountMinor: 1500,
    currency: 'USD',
    taxInclusive: false,
    purchaseMode: 'subscription',
  },
  {
    id: 'pressay_pro_yearly_usd_v2',
    productId: 'pressay_pro',
    plan: 'pro',
    interval: 'year',
    intervalCount: 1,
    amountMinor: 12000,
    currency: 'USD',
    taxInclusive: false,
    purchaseMode: 'subscription',
  },
] as const satisfies readonly [
  BillingOffer & { interval: 'month' },
  BillingOffer & { interval: 'year' },
]);
