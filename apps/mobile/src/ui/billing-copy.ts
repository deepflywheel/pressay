import type { BillingStoreSubscriptionView } from '@pressay/contracts';

// During the period of overdue payment, the store still reports that automatic renewal is enabled. The renewal status must first recognize the payment_due on the server side; it cannot be written as "Enabled" simply based on autoRenews.
export function storeRenewalCopyKey(
  subscription: Pick<BillingStoreSubscriptionView, 'status' | 'autoRenews'>,
): string {
  if (subscription.status === 'payment_due') return 'mobile.billing.payment_due';
  return subscription.autoRenews === true
    ? 'mobile.billing.renews'
    : subscription.autoRenews === false
      ? 'mobile.billing.not_renewing'
      : 'mobile.billing.renewal_unknown';
}

export function websiteRenewalCopyKey(subscription: {
  readonly state: string;
  readonly renews: boolean;
}): string {
  if (subscription.state === 'payment_due') return 'mobile.billing.payment_due';
  return subscription.renews ? 'mobile.billing.renews' : 'mobile.billing.not_renewing';
}
