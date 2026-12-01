import { createHash } from 'node:crypto';
import type {
  BillingOffer,
  BillingAcceptance,
  BillingOrderView,
  BillingChangeView,
} from '@pressay/contracts';

export interface BillingConfig {
  enabled: boolean;
  realm: 'global' | 'cn';
  environment: 'sandbox' | 'live';
  accountId: string;
  secretKey: string;
  webhookSecret: string;
  paymentMethodConfigurationId: string;
  monthlyPaymentMethodConfigurationId: string;
  portalConfigurationId: string;
  alipayRecurringEnabled: boolean;
  automaticTaxEnabled: boolean;
  websiteOrigin: string;
}
/** For historical command restoration and reconciliation purposes, the Stripe subscription change API has been removed from the user side. */
export type BillingCommandRequest = {
  requestId: string;
  subscriptionId: string;
  expectedRevision: number;
} & (
  | { action: 'switch_interval'; offerId: string; acceptance: BillingAcceptance }
  | { action: 'clear_scheduled_change' | 'cancel_at_period_end' | 'resume' }
);
export const TERMS_VERSION = '2026-11-05';
export const STRIPE_TAX_CODE = 'txcd_10105003';
export const OFFERS: readonly BillingOffer[] = Object.freeze([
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
]);
// Historical offers remain readable for persisted orders and renewals; only OFFERS are sold.
const OFFER_HISTORY: readonly BillingOffer[] = Object.freeze([
  ...OFFERS,
  {
    id: 'pressay_pro_monthly_usd_v1',
    productId: 'pressay_pro',
    plan: 'pro',
    interval: 'month',
    intervalCount: 1,
    amountMinor: 1500,
    currency: 'USD',
    taxInclusive: true,
    purchaseMode: 'subscription',
  },
  {
    id: 'pressay_pro_yearly_usd_v1',
    productId: 'pressay_pro',
    plan: 'pro',
    interval: 'year',
    intervalCount: 1,
    amountMinor: 12000,
    currency: 'USD',
    taxInclusive: true,
    purchaseMode: 'subscription',
  },
]);
export class BillingError extends Error {
  constructor(
    readonly code:
      | 'conflict'
      | 'forbidden'
      | 'not_found'
      | 'upstream_unavailable'
      | 'invalid_request',
    message = code,
  ) {
    super(message);
  }
}
export function offerById(id: string): BillingOffer {
  const offer = OFFER_HISTORY.find((value) => value.id === id);
  if (!offer) throw new BillingError('conflict');
  return offer;
}
export function currentOfferById(id: string): BillingOffer {
  const offer = OFFERS.find((value) => value.id === id);
  if (!offer) throw new BillingError('conflict');
  return offer;
}
export function acceptanceValid(value: BillingAcceptance): void {
  if (value.termsVersion !== TERMS_VERSION || value.refundPolicyVersion !== TERMS_VERSION)
    throw new BillingError('conflict');
}
export function digest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}
export function iso(value: Date | string | null): string | null {
  return value === null ? null : new Date(value).toISOString();
}
export function integer(value: string | number): number {
  const n = Number(value);
  if (!Number.isSafeInteger(n)) throw new Error('Unsafe billing integer');
  return n;
}
export function urlLocale(locale: string): string {
  return locale === 'zh-CN' ? 'zh-hans' : locale === 'zh-TW' ? 'zh-hant' : 'en';
}
export const terminalSubscription = (state: string): boolean =>
  state === 'cancelled' || state === 'incomplete_expired';

export interface AccountRow {
  id: string;
  user_id: string | null;
  realm: 'global';
  environment: 'sandbox' | 'live';
  provider_account_id: string | null;
  revenuecat_project_id: string | null;
  revenuecat_app_user_id: string | null;
  provider_customer_id: string | null;
  deleting: boolean;
  deletion_accepted_at: Date | null;
  deletion_cleanup_confirmed_at: Date | null;
  monthly_pro_counted: boolean;
  yearly_pro_counted: boolean;
}
export interface OrderRow {
  id: string;
  billing_account_id: string;
  environment: 'sandbox' | 'live';
  provider_account_id: string;
  request_id: string | null;
  request_digest: string | null;
  kind: 'initial' | 'renewal';
  subscription_id: string | null;
  provider_invoice_id: string | null;
  offer_id: string;
  interval: 'month' | 'year';
  amount_minor: number | string;
  provider_product_id: string;
  provider_price_id: string;
  terms_version: string;
  refund_policy_version: string;
  acceptance_locale: 'en-US' | 'zh-CN' | 'zh-TW';
  accepted_at: Date;
  status: BillingOrderView['status'];
  expires_at: Date | null;
  paid_at: Date | null;
  service_starts_at: Date | null;
  service_ends_at: Date | null;
  created_at: Date;
  buyer_country: string | null;
  buyer_subdivision: string | null;
  tax_collected_minor: string | number | null;
  tax_due_minor: string | number | null;
  tax_source_version: string | null;
  tax_registration: 'registered' | 'unregistered' | 'unknown';
}
export interface AttemptRow {
  id: string;
  order_id: string;
  environment: 'sandbox' | 'live';
  provider_account_id: string;
  status: Exclude<BillingOrderView['checkoutState'], null>;
  provider_customer_id: string | null;
  provider_checkout_id: string | null;
  checkout_url: string | null;
  provider_idempotency_key: string;
  expires_at: Date;
  created_at: Date;
}
export interface SubscriptionRow {
  id: string;
  billing_account_id: string;
  initial_order_id: string;
  provider_subscription_id: string;
  provider_item_id: string;
  provider_schedule_id: string | null;
  offer_id: string;
  provider_price_id: string;
  status: string;
  period_starts_at: Date | null;
  period_ends_at: Date | null;
  cancel_at_period_end: boolean;
  scheduled_command_id?: string | null;
  processing_command_id?: string | null;
  revision: string | number;
}
export interface CommandRow {
  id: string;
  billing_account_id: string;
  subscription_id: string | null;
  request_id: string;
  request_digest: string;
  action: BillingChangeView['action'] | 'delete_account';
  expected_revision: number | string | null;
  target_offer_id: string | null;
  target_provider_price_id: string | null;
  effective_at: Date | null;
  terms_version: string | null;
  refund_policy_version: string | null;
  acceptance_locale: string | null;
  accepted_at: Date | null;
  state: BillingChangeView['state'];
  failure_code: BillingChangeView['failureCode'];
  provider_idempotency_key: string;
  created_at: Date;
}
export interface TaskRow {
  id: string;
  kind:
    | 'order'
    | 'subscription'
    | 'command'
    | 'delete_account'
    | 'refund'
    | 'dispute'
    | 'event'
    | 'daily_reconciliation'
    | 'store_account'
    | 'store_purchase'
    | 'stripe_export'
    | 'store_reconciliation';
  target_id: string | null;
  business_key: string;
  lease_token: string;
  lease_expires_at: Date;
  attempts: number;
  scan_cursor: string | null;
}
export interface PaymentRow {
  id: string;
  billing_account_id: string;
  order_id: string | null;
  subscription_id: string | null;
  environment: 'sandbox' | 'live';
  provider_account_id: string;
  amount_minor: string | number;
  refunded_amount_minor: string | number;
  reversed_amount_minor: string | number;
  provider_charge_id: string;
  provider_payment_intent_id: string;
}
export interface RefundRow {
  id: string;
  transaction_id: string;
  provider_refund_id: string;
  observation_key: string;
  amount_minor: string | number;
  status: string;
  revision: string | number;
  entitlement_action: 'retain' | 'revoke' | 'truncate' | null;
  effective_at: Date | null;
  decision_reference: string | null;
  cancel_subscription: boolean | null;
}
export interface DisputeRow {
  id: string;
  transaction_id: string;
  provider_dispute_id: string;
  observation_key: string;
  amount_minor: string | number;
  status: 'open' | 'won' | 'lost';
  revision: string | number;
}
