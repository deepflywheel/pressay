import { z } from 'zod';

import { ENTITLEMENT_SOURCE_SCHEMA } from './commerce.js';
import { DISPLAY_LOCALE_SCHEMA } from './auth-session.js';

/** The product billing view uses only local identities, without exposing Stripe status or object references. */
export const BILLING_OFFER_SCHEMA = z.object({
  id: z.string().min(1).max(100),
  productId: z.literal('pressay_pro'),
  plan: z.literal('pro'),
  interval: z.enum(['month', 'year']),
  intervalCount: z.literal(1),
  amountMinor: z.number().int().min(1),
  currency: z.literal('USD'),
  taxInclusive: z.boolean(),
  purchaseMode: z.literal('subscription'),
});

export const BILLING_ACCEPTANCE_SCHEMA = z
  .object({
    termsVersion: z.string().min(1).max(40),
    refundPolicyVersion: z.string().min(1).max(40),
    locale: DISPLAY_LOCALE_SCHEMA,
  })
  .strict();

export const BILLING_ORDER_VIEW_SCHEMA = z.object({
  id: z.string().uuid(),
  offer: BILLING_OFFER_SCHEMA,
  status: z.enum(['pending', 'paid', 'expired', 'partially_refunded', 'refunded', 'reversed']),
  checkoutState: z.enum(['preparing', 'open', 'completed', 'expired', 'failed']).nullable(),
  checkoutUrl: z.string().nullable(),
  checkoutExpiresAt: z.string().datetime().nullable(),
  paidAt: z.string().datetime().nullable(),
  serviceStartsAt: z.string().datetime().nullable(),
  serviceEndsAt: z.string().datetime().nullable(),
  refundedAmountMinor: z.number().int().nonnegative(),
  createdAt: z.string().datetime(),
});

export const BILLING_SCHEDULED_CHANGE_SCHEMA = z.object({
  id: z.string().uuid(),
  offer: BILLING_OFFER_SCHEMA,
  effectiveAt: z.string().datetime(),
});

export const BILLING_SUBSCRIPTION_VIEW_SCHEMA = z.object({
  id: z.string().uuid(),
  revision: z.number().int().nonnegative(),
  offer: BILLING_OFFER_SCHEMA,
  state: z.enum(['processing', 'active', 'payment_due', 'ended']),
  periodStartsAt: z.string().datetime().nullable(),
  periodEndsAt: z.string().datetime().nullable(),
  renews: z.boolean(),
  scheduledChange: BILLING_SCHEDULED_CHANGE_SCHEMA.nullable(),
  processingChangeId: z.string().uuid().nullable(),
});

export const BILLING_CHANGE_VIEW_SCHEMA = z.object({
  id: z.string().uuid(),
  subscriptionId: z.string().uuid(),
  action: z.enum(['switch_interval', 'clear_scheduled_change', 'cancel_at_period_end', 'resume']),
  state: z.enum(['processing', 'confirmed', 'failed']),
  targetOffer: BILLING_OFFER_SCHEMA.nullable(),
  effectiveAt: z.string().datetime().nullable(),
  failureCode: z.enum(['conflict', 'upstream_unavailable']).nullable(),
  createdAt: z.string().datetime(),
});

export const BILLING_ACCOUNT_ENTITLEMENT_SCHEMA = z.object({
  source: ENTITLEMENT_SOURCE_SCHEMA,
  paidThrough: z.string().datetime().nullable(),
});

export const BILLING_STORE_SCHEMA = z.enum(['apple', 'google_play']);

export const BILLING_STORE_SUBSCRIPTION_VIEW_SCHEMA = z.object({
  id: z.string().uuid(),
  provider: BILLING_STORE_SCHEMA,
  interval: z.enum(['month', 'year']),
  productId: z.string().min(1).max(200),
  basePlanId: z.string().min(1).max(200).nullable(),
  status: z.enum(['processing', 'active', 'payment_due', 'ended']),
  autoRenews: z.boolean().nullable(),
  accessExpiresAt: z.string().datetime().nullable(),
  managementUrl: z.string().nullable(),
  canSwitchInterval: z.boolean(),
});

export const BILLING_ACCOUNT_VIEW_SCHEMA = z.object({
  entitlement: BILLING_ACCOUNT_ENTITLEMENT_SCHEMA,
  subscription: BILLING_SUBSCRIPTION_VIEW_SCHEMA.nullable(),
  storeSubscriptions: z.array(BILLING_STORE_SUBSCRIPTION_VIEW_SCHEMA).optional(),
  hasPurchaseConflict: z.boolean().optional(),
  pendingOrderId: z.string().uuid().nullable().optional(),
  purchasableOfferIds: z.array(z.string().min(1).max(100)),
  switchableOfferIds: z.array(z.string().min(1).max(100)),
  actions: z.array(z.enum(['open_portal'])),
  availability: z.enum(['available', 'disabled', 'unsupported_realm']),
});

export const BILLING_STORE_CONTEXT_REQUEST_SCHEMA = z
  .object({ store: BILLING_STORE_SCHEMA })
  .strict();

export const BILLING_STORE_CONTEXT_SCHEMA = z.object({
  appUserId: z.string().uuid(),
  sdkPublicKey: z.string().min(1).max(256),
  store: BILLING_STORE_SCHEMA,
  environment: z.enum(['sandbox', 'live']),
  entitlementId: z.literal('pro'),
  offeringId: z.literal('default'),
  products: z.array(
    z.object({
      productId: z.string().min(1).max(200),
      basePlanId: z.string().min(1).max(200).nullable(),
      interval: z.enum(['month', 'year']),
    }),
  ),
  termsVersion: z.string().min(1).max(40),
  refundPolicyVersion: z.string().min(1).max(40),
  canPurchase: z.boolean(),
  purchaseBlockedReason: z.enum(['disabled', 'existing_purchase']).nullable().optional(),
  pendingOrderId: z.string().uuid().optional(),
  reconciliationPending: z.boolean().optional(),
  resumablePurchase: z
    .object({
      id: z.string().uuid(),
      productId: z.string().min(1).max(200),
      basePlanId: z.string().min(1).max(200).nullable(),
    })
    .optional(),
  account: BILLING_ACCOUNT_VIEW_SCHEMA,
});

export const BILLING_STORE_PURCHASE_REQUEST_SCHEMA = z
  .object({
    requestId: z.string().uuid(),
    store: BILLING_STORE_SCHEMA,
    productId: z.string().min(1).max(200),
    basePlanId: z.string().min(1).max(200).nullable(),
    subscriptionId: z.string().uuid().nullable(),
    acceptance: BILLING_ACCEPTANCE_SCHEMA,
  })
  .strict();

export const BILLING_STORE_PURCHASE_VIEW_SCHEMA = z.object({
  id: z.string().uuid(),
  state: z.enum(['prepared', 'pending', 'fulfilled', 'expired', 'attention']),
  expiresAt: z.string().datetime(),
  attemptId: z.string().uuid().optional(),
  account: BILLING_ACCOUNT_VIEW_SCHEMA,
});

export type BillingOffer = z.infer<typeof BILLING_OFFER_SCHEMA>;
export type BillingAcceptance = z.infer<typeof BILLING_ACCEPTANCE_SCHEMA>;
export type BillingOrderView = z.infer<typeof BILLING_ORDER_VIEW_SCHEMA>;
export type BillingScheduledChange = z.infer<typeof BILLING_SCHEDULED_CHANGE_SCHEMA>;
export type BillingSubscriptionView = z.infer<typeof BILLING_SUBSCRIPTION_VIEW_SCHEMA>;
export type BillingChangeView = z.infer<typeof BILLING_CHANGE_VIEW_SCHEMA>;
export type BillingAccountView = z.infer<typeof BILLING_ACCOUNT_VIEW_SCHEMA>;
export type BillingStore = z.infer<typeof BILLING_STORE_SCHEMA>;
export type BillingStoreSubscriptionView = z.infer<typeof BILLING_STORE_SUBSCRIPTION_VIEW_SCHEMA>;
export type BillingStoreContext = z.infer<typeof BILLING_STORE_CONTEXT_SCHEMA>;
export type BillingStorePurchaseRequest = z.infer<typeof BILLING_STORE_PURCHASE_REQUEST_SCHEMA>;
export type BillingStorePurchaseView = z.infer<typeof BILLING_STORE_PURCHASE_VIEW_SCHEMA>;
