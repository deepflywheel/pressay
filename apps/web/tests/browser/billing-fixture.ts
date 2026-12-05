import type { Page } from '@playwright/test';
import {
  GET_BILLING_ACCOUNT_RESPONSE_SCHEMA,
  GET_BILLING_OFFERS_RESPONSE_SCHEMA,
  GET_BILLING_PLANS_RESPONSE_SCHEMA,
  GET_WEBSITE_SESSION_RESPONSE_SCHEMA,
} from '@pressay/contracts';
export const billingId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const month = {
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
export const billingCatalog = GET_BILLING_OFFERS_RESPONSE_SCHEMA.parse({
  offers: [
    month,
    { ...month, id: 'pressay_pro_yearly_usd_v2', interval: 'year', amountMinor: 12000 },
  ],
  termsVersion: '2026-11-02',
  refundPolicyVersion: '2026-11-02',
});
export const billingAccount = GET_BILLING_ACCOUNT_RESPONSE_SCHEMA.parse({
  entitlement: { source: 'free', paidThrough: null },
  subscription: null,
  purchasableOfferIds: billingCatalog.offers.map((value) => value.id),
  switchableOfferIds: [],
  actions: [],
  availability: 'available',
});
export async function mockBilling(page: Page, paid = false) {
  const account = paid
    ? GET_BILLING_ACCOUNT_RESPONSE_SCHEMA.parse({
        ...billingAccount,
        entitlement: { source: 'pro', paidThrough: '2027-01-02T00:00:00Z' },
        purchasableOfferIds: [],
        switchableOfferIds: [],
        actions: ['open_portal'],
        subscription: {
          id: billingId,
          revision: 1,
          offer: billingCatalog.offers[0],
          state: 'active',
          periodStartsAt: '2026-12-02T00:00:00Z',
          periodEndsAt: '2027-01-02T00:00:00Z',
          renews: true,
          scheduledChange: null,
          processingChangeId: null,
        },
      })
    : billingAccount;
  const session = GET_WEBSITE_SESSION_RESPONSE_SCHEMA.parse({
    user: { id: billingId, email: 'billing-test@example.com', createdAt: '2026-11-02T00:00:00Z' },
    entitlement: { source: paid ? 'pro' : 'free' },
  });
  const plans = GET_BILLING_PLANS_RESPONSE_SCHEMA.parse({
    plans: [
      { id: 'free', action: 'use_free' },
      { id: 'pro', action: 'choose_pro' },
      { id: 'enterprise', action: 'contact_sales' },
    ],
    salesEmail: 'pressay@deepflywheel.com',
  });
  await page.route('**/api/**', async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    const body = pathname.endsWith('/website-sessions/current')
      ? session
      : pathname.endsWith('/billing/plans')
        ? plans
        : pathname.endsWith('/billing/offers')
          ? billingCatalog
          : pathname.endsWith('/billing/account')
            ? account
            : null;
    await route.fulfill({
      status: body ? 200 : 404,
      contentType: 'application/json',
      body: JSON.stringify(body ?? { code: 'not_found' }),
    });
  });
  return account;
}
