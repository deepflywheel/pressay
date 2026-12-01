import type { BillingStore } from '@pressay/contracts';
import type { StoreBillingConfig } from '../../config/store-billing.js';
import { BillingError } from './model.js';
export type { StoreBillingConfig };
export class StoreAttentionError extends BillingError {
  constructor(
    readonly reason:
      | 'ownership_conflict'
      | 'reference_mismatch'
      | 'unknown_financials'
      | 'duplicate_subscription',
  ) {
    super(reason === 'ownership_conflict' ? 'conflict' : 'upstream_unavailable');
  }
}
export const STORE_PRODUCTS = {
  apple: [
    { productId: 'pressay_pro_monthly_v1', basePlanId: null, interval: 'month' as const },
    { productId: 'pressay_pro_yearly_v1', basePlanId: null, interval: 'year' as const },
  ],
  google_play: [
    { productId: 'pressay_pro', basePlanId: 'monthly', interval: 'month' as const },
    { productId: 'pressay_pro', basePlanId: 'yearly', interval: 'year' as const },
  ],
};
export function storeProduct(store: BillingStore, identifier: string) {
  const product = STORE_PRODUCTS[store].find(
    (p) => identifier === (p.basePlanId ? `${p.productId}:${p.basePlanId}` : p.productId),
  );
  if (!product) throw new BillingError('upstream_unavailable');
  return product;
}
export function storeAppId(
  store: BillingStore,
  config: Pick<StoreBillingConfig, 'googlePackageName'>,
): string {
  return store === 'apple' ? '6793432219' : config.googlePackageName;
}
export interface StoreTransaction {
  id: string;
  productId: string;
  basePlanId: string | null;
  interval: 'month' | 'year';
  purchasedAt: Date;
  expiresAt: Date;
  effectiveExpiresAt: Date;
  paid: boolean;
}
export interface StoreSubscription {
  id: string;
  originalId: string;
  appId: string;
  store: BillingStore;
  environment: 'sandbox' | 'live';
  appUserId: string;
  originalAppUserId: string;
  productId: string;
  basePlanId: string | null;
  interval: 'month' | 'year';
  state:
    | 'pending'
    | 'active'
    | 'grace'
    | 'billing_retry'
    | 'on_hold'
    | 'paused'
    | 'expired'
    | 'revoked';
  autoRenews: boolean | null;
  startsAt: Date;
  endsAt: Date | null;
  accessExpiresAt: Date | null;
  pendingProductId: string | null;
  pendingBasePlanId: string | null;
  transactions: StoreTransaction[];
}
export interface StoreEvent {
  id: string;
  type: string;
  appId: string | null;
  environment: 'sandbox' | 'live' | null;
  appUserIds: string[];
  createdAt: Date;
  ignored: boolean;
}
export interface StoreProvider {
  event(body: Buffer, authorization: string, signature: string): StoreEvent;
  subscriptions(appUserId: string, environment: 'sandbox' | 'live'): Promise<StoreSubscription[]>;
  importStripe(appUserId: string, subscriptionId: string): Promise<void>;
}
