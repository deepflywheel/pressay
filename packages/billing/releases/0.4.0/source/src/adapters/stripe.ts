import Stripe from 'stripe';

import {
  assertCheckoutProvisioningContext,
  assertProviderCheckoutSurfaceBound,
  type CheckoutProvisioningContext,
  type ProviderCheckoutSurface,
} from '../core/checkout.js';

/** Shared Stripe server adapter. */

export const STRIPE_API_VERSION = '2026-07-29.dahlia' as const;

export const STRIPE_WEBHOOK_EVENT_TYPES = Object.freeze([
  'checkout.session.completed',
  'checkout.session.expired',
  'checkout.session.async_payment_succeeded',
  'checkout.session.async_payment_failed',
  'invoice.paid',
  'invoice.payment_failed',
  'invoice.payment_action_required',
  'invoice.finalization_failed',
  'invoice.upcoming',
  'invoice.voided',
  'customer.subscription.created',
  'customer.subscription.updated',
  'customer.subscription.paused',
  'customer.subscription.resumed',
  'customer.subscription.deleted',
  'refund.created',
  'refund.updated',
  'refund.failed',
  'charge.dispute.created',
  'charge.dispute.updated',
  'charge.dispute.closed',
] as const);

export type StripeWebhookEventType =
  (typeof STRIPE_WEBHOOK_EVENT_TYPES)[number];
export type StripeProviderMode = 'test' | 'live';
export type StripeCheckoutKind<PaymentKind extends string> =
  | 'subscription'
  | PaymentKind;

const STRIPE_WEBHOOK_EVENT_TYPE_SET = new Set<string>(
  STRIPE_WEBHOOK_EVENT_TYPES,
);
const CHECKOUT_HOST = 'checkout.stripe.com';
const PORTAL_HOST = 'billing.stripe.com';
const RECEIPT_HOST = 'pay.stripe.com';
const HOSTED_INVOICE_HOST = 'invoice.stripe.com';
const MINIMUM_CHECKOUT_LIFETIME_SECONDS = 30 * 60;
const MAXIMUM_CHECKOUT_LIFETIME_SECONDS = 24 * 60 * 60;
const MAXIMUM_TAX_JSON_DEPTH = 16;
const DANGEROUS_TAX_JSON_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

export class StripeProviderConfigurationError extends Error {
  override readonly name = 'StripeProviderConfigurationError';
}

export class StripeProviderEnvironmentMismatchError extends Error {
  override readonly name = 'StripeProviderEnvironmentMismatchError';
}

export class StripeProviderResponseError extends Error {
  override readonly name = 'StripeProviderResponseError';
}

export class StripeWebhookVerificationError extends Error {
  override readonly name = 'StripeWebhookVerificationError';
}

export interface StripeBillingMetadata {
  readonly userId: string | null;
  readonly orderId: string | null;
  readonly orderNumber: string | null;
  readonly productId: string | null;
  readonly offerId: string | null;
}

export interface CheckoutMetadataInput {
  readonly userId: string;
  readonly orderId: string;
  readonly orderNumber: string;
  readonly productId: string;
  readonly offerId: string;
}

export interface CreateCustomerInput {
  readonly userId: string;
  readonly email: string;
  readonly idempotencyKey: string;
}

export interface StripeCustomerSnapshot {
  readonly id: string;
  readonly livemode: boolean;
  readonly userId: string | null;
}

interface CheckoutSessionInputBase {
  readonly priceId: string;
  readonly customerId: string;
  readonly successUrl: string;
  readonly cancelUrl: string;
  readonly expiresAt: Date;
  readonly idempotencyKey: string;
  readonly metadata: CheckoutMetadataInput;
}

export interface SubscriptionCheckoutSessionInput
  extends CheckoutSessionInputBase {
  readonly kind: 'subscription';
}

export interface OneTimeCheckoutSessionInput<PaymentKind extends string>
  extends CheckoutSessionInputBase {
  readonly kind: PaymentKind;
  readonly statementDescriptor: string;
}

export type CheckoutSessionInput<PaymentKind extends string> =
  | SubscriptionCheckoutSessionInput
  | OneTimeCheckoutSessionInput<PaymentKind>;

export interface HostedCheckoutSession {
  readonly id: string;
  readonly url: string | null;
  readonly livemode: boolean;
  readonly mode: string;
  readonly status: string | null;
  readonly paymentStatus: string;
  readonly amountTotal: number | null;
  readonly currency: string | null;
  readonly customerId: string | null;
  readonly paymentIntentId: string | null;
  readonly subscriptionId: string | null;
  readonly invoiceId: string | null;
  readonly invoiceCreationEnabled: boolean;
  readonly expiresAt: number;
  readonly automaticTaxEnabled: boolean;
  readonly automaticTaxStatus: string | null;
  readonly providerTaxAmount: number | null;
  readonly buyerTaxCountry: string | null;
  readonly buyerTaxSubdivision: string | null;
  readonly buyerTaxPostalCode: string | null;
  readonly lines: readonly StripeCheckoutLineSnapshot[];
  readonly metadata: StripeBillingMetadata;
}

export interface StripeCheckoutLineSnapshot {
  readonly id: string;
  readonly priceId: string | null;
  readonly quantity: number | null;
  readonly amountTotal: number;
  readonly currency: string;
}

export interface PortalSessionInput {
  readonly customerId: string;
  readonly configurationId: string;
  readonly returnUrl: string;
}

export interface HostedPortalSession {
  readonly id: string;
  readonly url: string;
  readonly livemode: boolean;
  readonly customerId: string;
  readonly configurationId: string;
  readonly createdAt: number;
}

export interface StripePortalConfigurationSnapshot {
  readonly id: string;
  readonly active: boolean;
  readonly livemode: boolean;
  readonly customerUpdateEnabled: boolean;
  readonly customerUpdateAllowedUpdates: readonly string[];
  readonly invoiceHistoryEnabled: boolean;
  readonly paymentMethodUpdateEnabled: boolean;
  readonly subscriptionCancelEnabled: boolean;
  readonly subscriptionCancelMode: string;
  readonly subscriptionCancelProrationBehavior: string;
  readonly subscriptionUpdateEnabled: boolean;
  readonly subscriptionUpdateAllowedUpdates: readonly string[];
}

export interface VerifiedStripeEvent {
  readonly refund?: StripeRefundSnapshot;
  readonly previousRefundStatus?: string | null;
  readonly id: string;
  readonly type: string;
  readonly supportedType: StripeWebhookEventType | null;
  readonly createdAt: number;
  readonly livemode: boolean;
  readonly objectId: string | null;
  readonly objectType: string | null;
  readonly relatedObjectId: string | null;
}

export interface StripeAccountSnapshot {
  readonly id: string;
  readonly livemode: boolean;
  readonly chargesEnabled: boolean;
  readonly detailsSubmitted: boolean;
  readonly country: string | null;
  readonly defaultCurrency: string | null;
}

export type StripeTaxJson =
  | null
  | boolean
  | number
  | string
  | readonly StripeTaxJson[]
  | { readonly [key: string]: StripeTaxJson };

export interface StripeTaxSettingsSnapshot {
  readonly livemode: boolean;
  readonly status: string;
  readonly provider: string;
  readonly defaultTaxBehavior: string | null;
  readonly defaultTaxCodeId: string | null;
  readonly headOffice: {
    readonly country: string | null;
    readonly line1: string | null;
    readonly city: string | null;
    readonly state: string | null;
    readonly postalCode: string | null;
  } | null;
  readonly missingFields: readonly string[] | null;
}

export interface StripeTaxRegistrationSnapshot {
  readonly id: string;
  readonly livemode: boolean;
  readonly status: string;
  readonly country: string;
  readonly activeFrom: number;
  readonly expiresAt: number | null;
  readonly countryOptions: Readonly<Record<string, StripeTaxJson>>;
}

export interface StripeProductSnapshot {
  readonly id: string;
  readonly active: boolean;
  readonly livemode: boolean;
  readonly defaultPriceId: string | null;
  readonly taxCodeId: string | null;
  readonly statementDescriptor: string | null;
  readonly metadata: StripeBillingMetadata;
}

export interface StripePriceSnapshot {
  readonly id: string;
  readonly active: boolean;
  readonly livemode: boolean;
  readonly lookupKey: string | null;
  readonly productId: string;
  readonly currency: string;
  readonly unitAmount: number | null;
  readonly billingScheme: string;
  readonly type: string;
  readonly taxBehavior: string | null;
  readonly recurring: null | {
    readonly interval: string;
    readonly intervalCount: number;
    readonly usageType: string;
  };
  readonly hasCustomUnitAmount: boolean;
  readonly hasTiers: boolean;
  readonly hasTransformQuantity: boolean;
  readonly metadata: StripeBillingMetadata;
}

export interface DevelopmentStripeCatalogOfferInput<
  PaymentKind extends string,
> {
  readonly productId: string;
  readonly offerId: string;
  readonly current?: boolean;
  readonly providerLookupKey: string;
  readonly productName: string;
  readonly purchaseMode: StripeCheckoutKind<PaymentKind>;
  readonly amountMinor: number;
  readonly currency: string;
  readonly statementDescriptor: string;
}

export interface CreateStripeCheckoutSurfaceInput {
  readonly context: CheckoutProvisioningContext;
  readonly successUrl: string;
  readonly cancelUrl: string;
  readonly statementDescriptor: string;
}

export interface DevelopmentStripeCatalogEntry {
  readonly product: StripeProductSnapshot;
  readonly price: StripePriceSnapshot;
}

export interface StripePaymentIntentSnapshot {
  readonly id: string;
  readonly livemode: boolean;
  readonly amount: number;
  readonly amountReceived: number;
  readonly currency: string;
  readonly customerId: string | null;
  readonly status: string;
  readonly paymentMethodTypes: readonly string[];
  readonly paymentMethodType: string | null;
  readonly latestChargeId: string | null;
  readonly statementDescriptor: string | null;
  readonly metadata: StripeBillingMetadata;
}

export interface StripeChargeSnapshot {
  readonly id: string;
  readonly livemode: boolean;
  readonly amount: number;
  readonly amountRefunded: number;
  readonly currency: string;
  readonly customerId: string | null;
  readonly paymentIntentId: string | null;
  readonly balanceTransactionId: string | null;
  readonly paymentMethodType: string | null;
  readonly paid: boolean;
  readonly refunded: boolean;
  readonly receiptUrl: string | null;
  readonly buyerBillingCountry: string | null;
  readonly metadata: StripeBillingMetadata;
}

export interface StripeBalanceTransactionSnapshot {
  readonly id: string;
  readonly amount: number;
  readonly fee: number;
  readonly net: number;
  readonly currency: string;
  readonly sourceId: string | null;
  readonly reportingCategory: string;
  readonly status: string;
  readonly type: string;
}

export interface StripeInvoiceLineSnapshot {
  readonly id: string;
  readonly amount: number;
  readonly currency: string;
  readonly priceId: string | null;
  readonly productId: string | null;
  readonly quantity: number | null;
  readonly periodStart: number;
  readonly periodEnd: number;
  readonly subscriptionId: string | null;
  readonly proration: boolean | null;
}

export interface StripeInvoiceSnapshot {
  readonly id: string;
  readonly livemode: boolean;
  readonly customerId: string | null;
  readonly subscriptionId: string | null;
  readonly amountDue: number;
  readonly amountPaid: number;
  readonly currency: string;
  readonly billingReason: string | null;
  readonly collectionMethod: string;
  readonly status: string | null;
  readonly statementDescriptor: string | null;
  readonly attempted: boolean;
  readonly paidAt: number | null;
  readonly periodStart: number;
  readonly periodEnd: number;
  readonly paymentIntentIds: readonly string[];
  readonly chargeIds: readonly string[];
  readonly payments: readonly StripeInvoicePaymentSnapshot[];
  readonly paymentMethodTypes: readonly string[];
  readonly automaticTaxEnabled: boolean;
  readonly automaticTaxStatus: string | null;
  readonly providerTaxAmount: number | null;
  readonly buyerTaxCountry: string | null;
  readonly buyerTaxSubdivision: string | null;
  readonly buyerTaxPostalCode: string | null;
  readonly hostedInvoiceUrl: string | null;
  readonly lines: readonly StripeInvoiceLineSnapshot[];
  readonly metadata: StripeBillingMetadata;
}

export interface StripeInvoiceListSnapshot {
  readonly invoices: readonly StripeInvoiceSnapshot[];
  readonly complete: boolean;
}

export interface StripeInvoicePaymentSnapshot {
  readonly id: string;
  readonly livemode: boolean;
  readonly status: string;
  readonly amountPaid: number | null;
  readonly currency: string;
  readonly paidAt: number | null;
  readonly paymentIntentId: string | null;
  readonly chargeId: string | null;
}

export interface StripeSubscriptionItemSnapshot {
  readonly id: string;
  readonly priceId: string;
  readonly quantity: number | null;
  readonly currentPeriodStart: number;
  readonly currentPeriodEnd: number;
}

export interface StripeSubscriptionSnapshot {
  readonly id: string;
  readonly livemode: boolean;
  readonly customerId: string;
  readonly status: string;
  readonly cancelAtPeriodEnd: boolean;
  readonly cancelledAt: number | null;
  readonly endedAt: number | null;
  readonly collectionMethod: string;
  readonly currency: string;
  readonly latestInvoiceId: string | null;
  readonly items: readonly StripeSubscriptionItemSnapshot[];
  readonly metadata: StripeBillingMetadata;
}

export interface StripeRefundSnapshot {
  readonly reason: string | null;
  readonly id: string;
  readonly livemode: boolean;
  readonly amount: number;
  readonly currency: string;
  readonly status: string | null;
  readonly chargeId: string | null;
  readonly paymentIntentId: string | null;
  readonly createdAt: number;
  readonly failureReason: string | null;
  readonly metadata: StripeBillingMetadata;
}

interface CreateFullRefundInputBase {
  readonly idempotencyKey: string;
  readonly metadata: CheckoutMetadataInput;
}

export type CreateFullRefundInput = CreateFullRefundInputBase &
  (
    | {
        readonly paymentIntentId: string;
        readonly chargeId?: never;
      }
    | {
        readonly chargeId: string;
        readonly paymentIntentId?: never;
      }
  );

export interface StripeDisputeSnapshot {
  readonly id: string;
  readonly livemode: boolean;
  readonly amount: number;
  readonly currency: string;
  readonly status: string;
  readonly chargeId: string;
  readonly paymentIntentId: string | null;
  readonly createdAt: number;
  readonly evidenceDueAt: number | null;
  readonly metadata: StripeBillingMetadata;
}

export interface StripeProviderDependencies {
  readonly httpClient?: Stripe.HttpClient;
  readonly now?: () => Date;
}

export interface StripeCheckoutPaymentPolicy {
  readonly paymentMethodTypes: readonly Stripe.Checkout.SessionCreateParams
    .PaymentMethodType[];
  readonly paymentMethodOptions:
    | Stripe.Checkout.SessionCreateParams.PaymentMethodOptions
    | null;
}

export interface StripePortalCapabilityPolicy {
  readonly customerUpdate: {
    readonly enabled: boolean;
    readonly allowedUpdates: readonly Stripe.BillingPortal
      .ConfigurationCreateParams.Features.CustomerUpdate.AllowedUpdate[];
  };
  readonly invoiceHistoryEnabled: boolean;
  readonly paymentMethodUpdateEnabled: boolean;
  readonly subscriptionCancel: {
    readonly enabled: boolean;
    readonly mode: Stripe.BillingPortal.ConfigurationCreateParams.Features
      .SubscriptionCancel.Mode;
    readonly prorationBehavior: Stripe.BillingPortal
      .ConfigurationCreateParams.Features.SubscriptionCancel
      .ProrationBehavior;
  };
  readonly subscriptionUpdate: {
    readonly enabled: boolean;
    readonly allowedUpdates: readonly Stripe.BillingPortal
      .ConfigurationCreateParams.Features.SubscriptionUpdate
      .DefaultAllowedUpdate[];
  };
}

export interface StripeBillingIntegrationPolicy<
  PaymentKind extends string,
> {
  readonly developmentMetadata: {
    readonly marker: string;
    readonly binding: string;
  };
  readonly idempotencyNamespace: string;
  readonly checkout: {
    readonly paymentKind: PaymentKind;
    readonly billingAddressCollection: Stripe.Checkout.SessionCreateParams
      .BillingAddressCollection;
    readonly automaticTaxEnabled: Readonly<
      Record<StripeProviderMode, boolean>
    >;
    readonly adaptivePricingEnabled: boolean;
    readonly allowPromotionCodes: boolean;
    readonly subscription: StripeCheckoutPaymentPolicy;
    readonly payment: StripeCheckoutPaymentPolicy & {
      readonly invoiceCreationEnabled: boolean;
    };
  };
  readonly developmentCatalog: {
    readonly billingScheme: Stripe.PriceCreateParams.BillingScheme;
    readonly taxBehavior: Stripe.PriceCreateParams.TaxBehavior;
    readonly subscriptionRecurring: {
      readonly interval: Stripe.PriceCreateParams.Recurring.Interval;
      readonly intervalCount: number;
      readonly usageType: Stripe.PriceCreateParams.Recurring.UsageType;
    };
  };
  readonly developmentPortal: {
    readonly displayName: string;
    readonly capabilities: StripePortalCapabilityPolicy;
  };
}

export interface StripeBillingAdapterOptions<PaymentKind extends string> {
  readonly secretKey: string;
  readonly webhookSecret: string;
  readonly mode: StripeProviderMode;
  readonly integration: StripeBillingIntegrationPolicy<PaymentKind>;
}

function requireNonBlank(value: string, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new StripeProviderConfigurationError(`${field} must be non-empty`);
  }
  return value;
}

function invalidIntegrationPolicy(field: string): never {
  throw new StripeProviderConfigurationError(
    `Stripe Billing integration policy field ${field} is invalid`,
  );
}

function policyRecord(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return invalidIntegrationPolicy(field);
  }
  return value as Record<string, unknown>;
}

function policyBoolean(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') return invalidIntegrationPolicy(field);
  return value;
}

function policyChoice<T extends string>(
  value: unknown,
  choices: readonly T[],
  field: string,
): T {
  if (typeof value !== 'string' || !choices.includes(value as T)) {
    return invalidIntegrationPolicy(field);
  }
  return value as T;
}

function policyTokens(
  value: unknown,
  field: string,
  options: { readonly allowEmpty: boolean; readonly allowed?: readonly string[] },
): readonly string[] {
  if (!Array.isArray(value) || (!options.allowEmpty && value.length === 0)) {
    return invalidIntegrationPolicy(field);
  }
  const tokens = value.map((token) => {
    if (
      typeof token !== 'string' ||
      !/^[a-z][a-z0-9_]*$/u.test(token) ||
      (options.allowed !== undefined && !options.allowed.includes(token))
    ) {
      return invalidIntegrationPolicy(field);
    }
    return token;
  });
  if (new Set(tokens).size !== tokens.length) {
    return invalidIntegrationPolicy(field);
  }
  return Object.freeze(tokens);
}

function paymentPolicy(
  value: unknown,
  field: string,
): StripeCheckoutPaymentPolicy {
  const raw = policyRecord(value, field);
  const paymentMethodTypes = policyTokens(
    raw.paymentMethodTypes,
    `${field}.paymentMethodTypes`,
    { allowEmpty: false },
  ) as readonly Stripe.Checkout.SessionCreateParams.PaymentMethodType[];
  const rawOptions = raw.paymentMethodOptions;
  let paymentMethodOptions:
    | Stripe.Checkout.SessionCreateParams.PaymentMethodOptions
    | null = null;
  if (rawOptions !== null) {
    const options = policyRecord(
      rawOptions,
      `${field}.paymentMethodOptions`,
    );
    const copiedOptions: Record<string, object> = {};
    for (const [paymentMethod, option] of Object.entries(options)) {
      if (!paymentMethodTypes.includes(paymentMethod)) {
        return invalidIntegrationPolicy(`${field}.paymentMethodOptions`);
      }
      copiedOptions[paymentMethod] = Object.freeze({
        ...policyRecord(
          option,
          `${field}.paymentMethodOptions.${paymentMethod}`,
        ),
      });
    }
    paymentMethodOptions = Object.freeze(copiedOptions) as
      Stripe.Checkout.SessionCreateParams.PaymentMethodOptions;
  }
  return Object.freeze({ paymentMethodTypes, paymentMethodOptions });
}

function portalCapabilityPolicy(
  value: unknown,
): StripePortalCapabilityPolicy {
  const raw = policyRecord(value, 'developmentPortal.capabilities');
  const customerUpdate = policyRecord(
    raw.customerUpdate,
    'developmentPortal.capabilities.customerUpdate',
  );
  const subscriptionCancel = policyRecord(
    raw.subscriptionCancel,
    'developmentPortal.capabilities.subscriptionCancel',
  );
  const subscriptionUpdate = policyRecord(
    raw.subscriptionUpdate,
    'developmentPortal.capabilities.subscriptionUpdate',
  );
  return Object.freeze({
    customerUpdate: Object.freeze({
      enabled: policyBoolean(
        customerUpdate.enabled,
        'developmentPortal.capabilities.customerUpdate.enabled',
      ),
      allowedUpdates: policyTokens(
        customerUpdate.allowedUpdates,
        'developmentPortal.capabilities.customerUpdate.allowedUpdates',
        {
          allowEmpty: true,
          allowed: ['address', 'email', 'name', 'phone', 'shipping', 'tax_id'],
        },
      ),
    }),
    invoiceHistoryEnabled: policyBoolean(
      raw.invoiceHistoryEnabled,
      'developmentPortal.capabilities.invoiceHistoryEnabled',
    ),
    paymentMethodUpdateEnabled: policyBoolean(
      raw.paymentMethodUpdateEnabled,
      'developmentPortal.capabilities.paymentMethodUpdateEnabled',
    ),
    subscriptionCancel: Object.freeze({
      enabled: policyBoolean(
        subscriptionCancel.enabled,
        'developmentPortal.capabilities.subscriptionCancel.enabled',
      ),
      mode: policyChoice(
        subscriptionCancel.mode,
        ['at_period_end', 'immediately'],
        'developmentPortal.capabilities.subscriptionCancel.mode',
      ),
      prorationBehavior: policyChoice(
        subscriptionCancel.prorationBehavior,
        ['create_prorations', 'none'],
        'developmentPortal.capabilities.subscriptionCancel.prorationBehavior',
      ),
    }),
    subscriptionUpdate: Object.freeze({
      enabled: policyBoolean(
        subscriptionUpdate.enabled,
        'developmentPortal.capabilities.subscriptionUpdate.enabled',
      ),
      allowedUpdates: policyTokens(
        subscriptionUpdate.allowedUpdates,
        'developmentPortal.capabilities.subscriptionUpdate.allowedUpdates',
        {
          allowEmpty: true,
          allowed: ['price', 'promotion_code', 'quantity'],
        },
      ),
    }),
  }) as StripePortalCapabilityPolicy;
}

function requireIntegrationPolicy<PaymentKind extends string>(
  value: StripeBillingIntegrationPolicy<PaymentKind>,
): StripeBillingIntegrationPolicy<PaymentKind> {
  const raw = policyRecord(value, 'integration');
  const developmentMetadata = policyRecord(
    raw.developmentMetadata,
    'developmentMetadata',
  );
  const checkout = policyRecord(raw.checkout, 'checkout');
  const automaticTaxEnabled = policyRecord(
    checkout.automaticTaxEnabled,
    'checkout.automaticTaxEnabled',
  );
  const paymentKind = requireNonBlank(
    checkout.paymentKind as string,
    'integration.checkout.paymentKind',
  );
  if (
    paymentKind === 'subscription' ||
    !/^[a-z][a-z0-9_]*$/u.test(paymentKind)
  ) {
    return invalidIntegrationPolicy('checkout.paymentKind');
  }
  const payment = policyRecord(checkout.payment, 'checkout.payment');
  const developmentCatalog = policyRecord(
    raw.developmentCatalog,
    'developmentCatalog',
  );
  const subscriptionRecurring = policyRecord(
    developmentCatalog.subscriptionRecurring,
    'developmentCatalog.subscriptionRecurring',
  );
  const intervalCount = subscriptionRecurring.intervalCount;
  if (!Number.isSafeInteger(intervalCount) || (intervalCount as number) <= 0) {
    return invalidIntegrationPolicy(
      'developmentCatalog.subscriptionRecurring.intervalCount',
    );
  }
  const developmentPortal = policyRecord(
    raw.developmentPortal,
    'developmentPortal',
  );
  return Object.freeze({
    developmentMetadata: Object.freeze({
      marker: requireNonBlank(
        developmentMetadata.marker as string,
        'integration.developmentMetadata.marker',
      ),
      binding: requireNonBlank(
        developmentMetadata.binding as string,
        'integration.developmentMetadata.binding',
      ),
    }),
    idempotencyNamespace: requireNonBlank(
      raw.idempotencyNamespace as string,
      'integration.idempotencyNamespace',
    ),
    checkout: Object.freeze({
      paymentKind: paymentKind as PaymentKind,
      billingAddressCollection: policyChoice(
        checkout.billingAddressCollection,
        ['auto', 'required'],
        'checkout.billingAddressCollection',
      ),
      automaticTaxEnabled: Object.freeze({
        test: policyBoolean(
          automaticTaxEnabled.test,
          'checkout.automaticTaxEnabled.test',
        ),
        live: policyBoolean(
          automaticTaxEnabled.live,
          'checkout.automaticTaxEnabled.live',
        ),
      }),
      adaptivePricingEnabled: policyBoolean(
        checkout.adaptivePricingEnabled,
        'checkout.adaptivePricingEnabled',
      ),
      allowPromotionCodes: policyBoolean(
        checkout.allowPromotionCodes,
        'checkout.allowPromotionCodes',
      ),
      subscription: paymentPolicy(
        checkout.subscription,
        'checkout.subscription',
      ),
      payment: Object.freeze({
        ...paymentPolicy(payment, 'checkout.payment'),
        invoiceCreationEnabled: policyBoolean(
          payment.invoiceCreationEnabled,
          'checkout.payment.invoiceCreationEnabled',
        ),
      }),
    }),
    developmentCatalog: Object.freeze({
      billingScheme: policyChoice(
        developmentCatalog.billingScheme,
        ['per_unit', 'tiered'],
        'developmentCatalog.billingScheme',
      ),
      taxBehavior: policyChoice(
        developmentCatalog.taxBehavior,
        ['exclusive', 'inclusive', 'unspecified'],
        'developmentCatalog.taxBehavior',
      ),
      subscriptionRecurring: Object.freeze({
        interval: policyChoice(
          subscriptionRecurring.interval,
          ['day', 'month', 'week', 'year'],
          'developmentCatalog.subscriptionRecurring.interval',
        ),
        intervalCount: intervalCount as number,
        usageType: policyChoice(
          subscriptionRecurring.usageType,
          ['licensed', 'metered'],
          'developmentCatalog.subscriptionRecurring.usageType',
        ),
      }),
    }),
    developmentPortal: Object.freeze({
      displayName: requireNonBlank(
        developmentPortal.displayName as string,
        'integration.developmentPortal.displayName',
      ),
      capabilities: portalCapabilityPolicy(
        developmentPortal.capabilities,
      ),
    }),
  });
}

function expectedLivemode(mode: StripeProviderMode): boolean {
  return mode === 'live';
}

function assertSecretKeyMode(
  secretKey: string,
  mode: StripeProviderMode,
): void {
  // 标准密钥与受限密钥都属于服务端凭据，仍须严格匹配部署环境。
  const expectedPrefix = mode === 'test' ? /^(sk|rk)_test_/u : /^(sk|rk)_live_/u;
  if (!expectedPrefix.test(secretKey)) {
    throw new StripeProviderConfigurationError(
      `Stripe secret key does not match ${mode} mode`,
    );
  }
}

function assertLivemode(actual: boolean, expected: boolean): void {
  if (actual !== expected) {
    throw new StripeProviderEnvironmentMismatchError(
      'Stripe object environment does not match the configured provider',
    );
  }
}

function invalidStripeField(field: string): never {
  throw new StripeProviderResponseError(
    `Stripe response field ${field} is invalid`,
  );
}

function requiredResponseString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    return invalidStripeField(field);
  }
  return value;
}

function nullableResponseString(
  value: unknown,
  field: string,
  allowBlank = false,
): string | null {
  if (value === null) return null;
  if (
    typeof value !== 'string' ||
    (!allowBlank && value.trim().length === 0)
  ) {
    return invalidStripeField(field);
  }
  return value;
}

function requiredTimestamp(value: unknown, field: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) {
    return invalidStripeField(field);
  }
  return value as number;
}

function responseObject(
  value: unknown,
  field: string,
): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return invalidStripeField(field);
  }
  return value as Record<string, unknown>;
}

function isPlainObject(value: object): boolean {
  const prototype = Object.getPrototypeOf(value) as unknown;
  return prototype === Object.prototype || prototype === null;
}

function controlledTaxJson(
  value: unknown,
  field: string,
  depth = 0,
  ancestors: WeakSet<object> = new WeakSet(),
): StripeTaxJson {
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'boolean'
  ) {
    return value;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return invalidStripeField(field);
    return value;
  }
  if (typeof value !== 'object' || depth >= MAXIMUM_TAX_JSON_DEPTH) {
    return invalidStripeField(field);
  }
  if (ancestors.has(value)) return invalidStripeField(field);
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      if (Object.getOwnPropertySymbols(value).length > 0) {
        return invalidStripeField(field);
      }
      const ownKeys = Object.getOwnPropertyNames(value);
      if (
        ownKeys.some((key) => {
          if (key === 'length') return false;
          const index = Number(key);
          return (
            !Number.isInteger(index) ||
            index < 0 ||
            index >= value.length ||
            String(index) !== key
          );
        })
      ) {
        return invalidStripeField(field);
      }
      const copy: StripeTaxJson[] = [];
      for (let index = 0; index < value.length; index += 1) {
        const descriptor = Object.getOwnPropertyDescriptor(
          value,
          String(index),
        );
        if (!descriptor || !descriptor.enumerable || !('value' in descriptor)) {
          return invalidStripeField(`${field}[${index}]`);
        }
        copy.push(
          controlledTaxJson(
            descriptor.value,
            `${field}[${index}]`,
            depth + 1,
            ancestors,
          ),
        );
      }
      return Object.freeze(copy);
    }
    if (!isPlainObject(value)) return invalidStripeField(field);
    const copy: Record<string, StripeTaxJson> = {};
    for (const key of Reflect.ownKeys(value)) {
      if (
        typeof key !== 'string' ||
        DANGEROUS_TAX_JSON_KEYS.has(key)
      ) {
        return invalidStripeField(field);
      }
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor || !descriptor.enumerable || !('value' in descriptor)) {
        return invalidStripeField(`${field}.${key}`);
      }
      copy[key] = controlledTaxJson(
        descriptor.value,
        `${field}.${key}`,
        depth + 1,
        ancestors,
      );
    }
    return Object.freeze(copy);
  } finally {
    ancestors.delete(value);
  }
}

function controlledTaxObject(
  value: unknown,
  field: string,
): Readonly<Record<string, StripeTaxJson>> {
  const copy = controlledTaxJson(value, field);
  if (copy === null || Array.isArray(copy) || typeof copy !== 'object') {
    return invalidStripeField(field);
  }
  return copy as Readonly<Record<string, StripeTaxJson>>;
}

function mapTaxSettings(
  settings: Stripe.Tax.Settings,
  expectedMode: boolean,
): StripeTaxSettingsSnapshot {
  if (settings.object !== 'tax.settings') {
    return invalidStripeField('tax.settings.object');
  }
  if (typeof settings.livemode !== 'boolean') {
    return invalidStripeField('tax.settings.livemode');
  }
  assertLivemode(settings.livemode, expectedMode);
  const defaults = responseObject(
    settings.defaults,
    'tax.settings.defaults',
  );
  const statusDetails = responseObject(
    settings.status_details,
    'tax.settings.status_details',
  );
  let missingFields: readonly string[] | null = null;
  if (statusDetails.pending !== undefined) {
    const pending = responseObject(
      statusDetails.pending,
      'tax.settings.status_details.pending',
    );
    if (pending.missing_fields !== null) {
      if (!Array.isArray(pending.missing_fields)) {
        return invalidStripeField(
          'tax.settings.status_details.pending.missing_fields',
        );
      }
      missingFields = Object.freeze(
        pending.missing_fields.map((missingField, index) =>
          requiredResponseString(
            missingField,
            `tax.settings.status_details.pending.missing_fields[${index}]`,
          ),
        ),
      );
    }
  }
  let headOffice: StripeTaxSettingsSnapshot['headOffice'] = null;
  if (settings.head_office !== null) {
    const office = responseObject(
      settings.head_office,
      'tax.settings.head_office',
    );
    const address = responseObject(
      office.address,
      'tax.settings.head_office.address',
    );
    headOffice = Object.freeze({
      country: nullableResponseString(
        address.country,
        'tax.settings.head_office.address.country',
        true,
      ),
      line1: nullableResponseString(
        address.line1,
        'tax.settings.head_office.address.line1',
        true,
      ),
      city: nullableResponseString(
        address.city,
        'tax.settings.head_office.address.city',
        true,
      ),
      state: nullableResponseString(
        address.state,
        'tax.settings.head_office.address.state',
        true,
      ),
      postalCode: nullableResponseString(
        address.postal_code,
        'tax.settings.head_office.address.postal_code',
        true,
      ),
    });
  }
  return Object.freeze({
    livemode: settings.livemode,
    status: requiredResponseString(settings.status, 'tax.settings.status'),
    provider: requiredResponseString(
      defaults.provider,
      'tax.settings.defaults.provider',
    ),
    defaultTaxBehavior: nullableResponseString(
      defaults.tax_behavior,
      'tax.settings.defaults.tax_behavior',
    ),
    defaultTaxCodeId: nullableResponseString(
      defaults.tax_code,
      'tax.settings.defaults.tax_code',
    ),
    headOffice,
    missingFields,
  });
}

function mapTaxRegistration(
  registration: Stripe.Tax.Registration,
  expectedMode: boolean,
): StripeTaxRegistrationSnapshot {
  if (registration.object !== 'tax.registration') {
    return invalidStripeField('tax.registration.object');
  }
  if (typeof registration.livemode !== 'boolean') {
    return invalidStripeField('tax.registration.livemode');
  }
  assertLivemode(registration.livemode, expectedMode);
  return Object.freeze({
    id: requiredResponseString(registration.id, 'tax.registration.id'),
    livemode: registration.livemode,
    status: requiredResponseString(
      registration.status,
      'tax.registration.status',
    ),
    country: requiredResponseString(
      registration.country,
      'tax.registration.country',
    ),
    activeFrom: requiredTimestamp(
      registration.active_from,
      'tax.registration.active_from',
    ),
    expiresAt:
      registration.expires_at === null
        ? null
        : requiredTimestamp(
            registration.expires_at,
            'tax.registration.expires_at',
          ),
    countryOptions: controlledTaxObject(
      registration.country_options,
      'tax.registration.country_options',
    ),
  });
}

function idOf(value: null | string | { readonly id: string }): string | null {
  return value === null ? null : typeof value === 'string' ? value : value.id;
}

function optionalId(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (
    typeof value === 'object' &&
    value !== null &&
    'id' in value &&
    typeof value.id === 'string'
  ) {
    return value.id;
  }
  return null;
}

function controlledMetadata(
  metadata: Stripe.Metadata | null | undefined,
): StripeBillingMetadata {
  return {
    userId: metadata?.user_id ?? null,
    orderId: metadata?.order_id ?? null,
    orderNumber: metadata?.order_no ?? null,
    productId: metadata?.product_id ?? null,
    offerId: metadata?.offer_id ?? null,
  };
}

function mapProduct(
  product: Stripe.Product,
  livemode: boolean,
): StripeProductSnapshot {
  assertLivemode(product.livemode, livemode);
  return {
    id: product.id,
    active: product.active,
    livemode: product.livemode,
    defaultPriceId: idOf(product.default_price ?? null),
    taxCodeId: idOf(product.tax_code ?? null),
    statementDescriptor: nullableResponseString(
      product.statement_descriptor ?? null,
      'product.statement_descriptor',
    ),
    metadata: controlledMetadata(product.metadata),
  };
}

function mapPrice(
  price: Stripe.Price,
  livemode: boolean,
): StripePriceSnapshot {
  assertLivemode(price.livemode, livemode);
  return {
    id: price.id,
    active: price.active,
    livemode: price.livemode,
    lookupKey: price.lookup_key,
    productId: idOf(price.product) as string,
    currency: price.currency,
    unitAmount: price.unit_amount,
    billingScheme: price.billing_scheme,
    type: price.type,
    taxBehavior: price.tax_behavior,
    recurring: price.recurring
      ? {
          interval: price.recurring.interval,
          intervalCount: price.recurring.interval_count,
          usageType: price.recurring.usage_type,
        }
      : null,
    hasCustomUnitAmount: price.custom_unit_amount !== null,
    hasTiers: price.tiers_mode !== null,
    hasTransformQuantity: price.transform_quantity !== null,
    metadata: controlledMetadata(price.metadata),
  };
}

function mapPortalConfiguration(
  configuration: Stripe.BillingPortal.Configuration,
  livemode: boolean,
): StripePortalConfigurationSnapshot {
  assertLivemode(configuration.livemode, livemode);
  return {
    id: configuration.id,
    active: configuration.active,
    livemode: configuration.livemode,
    customerUpdateEnabled: configuration.features.customer_update.enabled,
    customerUpdateAllowedUpdates: [
      ...configuration.features.customer_update.allowed_updates,
    ],
    invoiceHistoryEnabled: configuration.features.invoice_history.enabled,
    paymentMethodUpdateEnabled:
      configuration.features.payment_method_update.enabled,
    subscriptionCancelEnabled:
      configuration.features.subscription_cancel.enabled,
    subscriptionCancelMode:
      configuration.features.subscription_cancel.mode,
    subscriptionCancelProrationBehavior:
      configuration.features.subscription_cancel.proration_behavior,
    subscriptionUpdateEnabled:
      configuration.features.subscription_update.enabled,
    subscriptionUpdateAllowedUpdates: [
      ...configuration.features.subscription_update.default_allowed_updates,
    ],
  };
}

function emptyCommerceMetadata(
  metadata: StripeBillingMetadata,
): boolean {
  return (
    metadata.userId === null &&
    metadata.orderId === null &&
    metadata.orderNumber === null
  );
}

function productMetadataMatches(
  product: StripeProductSnapshot,
  input: DevelopmentStripeCatalogOfferInput<string>,
): boolean {
  return (
    emptyCommerceMetadata(product.metadata) &&
    (product.metadata.productId === null ||
      product.metadata.productId === input.productId) &&
    product.metadata.offerId === null
  );
}

function productConfigurationMatches(
  product: StripeProductSnapshot,
  input: DevelopmentStripeCatalogOfferInput<string>,
): boolean {
  return (
    productMetadataMatches(product, input) &&
    product.statementDescriptor === input.statementDescriptor
  );
}

function priceLookupKeyMatches(
  price: StripePriceSnapshot,
  input: DevelopmentStripeCatalogOfferInput<string>,
): boolean {
  return (
    emptyCommerceMetadata(price.metadata) &&
    (price.metadata.productId === null ||
      price.metadata.productId === input.productId) &&
    price.metadata.offerId === null &&
    price.lookupKey === input.providerLookupKey
  );
}

function validDevelopmentPrice<PaymentKind extends string>(
  price: StripePriceSnapshot,
  productId: string,
  input: DevelopmentStripeCatalogOfferInput<PaymentKind>,
  policy: StripeBillingIntegrationPolicy<PaymentKind>,
): boolean {
  const recurring = policy.developmentCatalog.subscriptionRecurring;
  const recurringMatches =
    input.purchaseMode === 'subscription'
      ? price.type === 'recurring' &&
        price.recurring?.interval === recurring.interval &&
        price.recurring.intervalCount === recurring.intervalCount &&
        price.recurring.usageType === recurring.usageType
      : price.type === 'one_time' && price.recurring === null;
  return (
    (input.current === false || price.active) &&
    !price.livemode &&
    price.productId === productId &&
    price.currency.toUpperCase() === input.currency &&
    price.unitAmount === input.amountMinor &&
    price.billingScheme === policy.developmentCatalog.billingScheme &&
    price.taxBehavior === policy.developmentCatalog.taxBehavior &&
    !price.hasCustomUnitAmount &&
    !price.hasTiers &&
    !price.hasTransformQuantity &&
    recurringMatches &&
    priceLookupKeyMatches(price, input)
  );
}

function validDevelopmentPortalConfiguration(
  value: StripePortalConfigurationSnapshot,
  policy: StripePortalCapabilityPolicy,
): boolean {
  return (
    value.active &&
    !value.livemode &&
    value.customerUpdateEnabled === policy.customerUpdate.enabled &&
    arraysEqual(
      value.customerUpdateAllowedUpdates,
      policy.customerUpdate.allowedUpdates,
    ) &&
    value.invoiceHistoryEnabled === policy.invoiceHistoryEnabled &&
    value.paymentMethodUpdateEnabled === policy.paymentMethodUpdateEnabled &&
    value.subscriptionCancelEnabled === policy.subscriptionCancel.enabled &&
    value.subscriptionCancelMode === policy.subscriptionCancel.mode &&
    value.subscriptionCancelProrationBehavior ===
      policy.subscriptionCancel.prorationBehavior &&
    value.subscriptionUpdateEnabled === policy.subscriptionUpdate.enabled &&
    arraysEqual(
      value.subscriptionUpdateAllowedUpdates,
      policy.subscriptionUpdate.allowedUpdates,
    )
  );
}

function arraysEqual(
  left: readonly string[],
  right: readonly string[],
): boolean {
  return left.length === right.length &&
    left.every((value, index) => value === right[index]);
}

function developmentPortalMetadataIsUnowned(
  metadata: Stripe.Metadata | null,
): boolean {
  return metadata === null || Object.keys(metadata).length === 0;
}

function customerMetadataParam(userId: string): Stripe.MetadataParam {
  return {
    user_id: requireNonBlank(userId, 'userId'),
  };
}

function metadataParam(input: CheckoutMetadataInput): Stripe.MetadataParam {
  return {
    user_id: requireNonBlank(input.userId, 'metadata.userId'),
    order_id: requireNonBlank(input.orderId, 'metadata.orderId'),
    order_no: requireNonBlank(input.orderNumber, 'metadata.orderNumber'),
    product_id: requireNonBlank(input.productId, 'metadata.productId'),
    offer_id: requireNonBlank(input.offerId, 'metadata.offerId'),
  };
}

function assertApplicationUrl(value: string, field: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new StripeProviderConfigurationError(`${field} is invalid`);
  }
  const localHttp =
    url.protocol === 'http:' &&
    (url.hostname === '127.0.0.1' || url.hostname === 'localhost');
  if (
    (url.protocol !== 'https:' && !localHttp) ||
    url.username !== '' ||
    url.password !== ''
  ) {
    throw new StripeProviderConfigurationError(`${field} is not allowed`);
  }
  return url.toString();
}

function verifiedProviderUrl(
  value: string | null,
  kind: 'checkout' | 'portal',
): string | null {
  if (value === null) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new StripeProviderResponseError(`Stripe ${kind} URL is invalid`);
  }
  const expectedHost = kind === 'checkout' ? CHECKOUT_HOST : PORTAL_HOST;
  const pathAllowed =
    kind === 'checkout'
      ? url.pathname.startsWith('/c/pay/') || url.pathname.startsWith('/g/pay/') || url.pathname.startsWith('/pay/')
      : url.pathname === '/p/session' ||
        url.pathname.startsWith('/p/session/');
  if (
    url.protocol !== 'https:' ||
    url.hostname !== expectedHost ||
    url.port !== '' ||
    url.username !== '' ||
    url.password !== '' ||
    !pathAllowed
  ) {
    throw new StripeProviderResponseError(`Stripe ${kind} URL is not allowed`);
  }
  return url.toString();
}

function verifiedDocumentUrl(
  value: string | null | undefined,
  kind: 'receipt' | 'hosted_invoice',
): string | null {
  if (value == null) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new StripeProviderResponseError(
      `Stripe ${kind} URL is invalid`,
    );
  }
  const expectedHost = kind === 'hosted_invoice'
    ? HOSTED_INVOICE_HOST
    : RECEIPT_HOST;
  const pathAllowed =
    kind === 'receipt'
      ? url.pathname.startsWith('/receipts/')
      : url.pathname.startsWith('/i/');
  if (
    url.protocol !== 'https:' ||
    url.hostname !== expectedHost ||
    url.port !== '' ||
    url.username !== '' ||
    url.password !== '' ||
    !pathAllowed
  ) {
    throw new StripeProviderResponseError(
      `Stripe ${kind} URL is not allowed`,
    );
  }
  return url.toString();
}

function mapCustomer(
  customer: Stripe.Customer,
  expectedMode: boolean,
): StripeCustomerSnapshot {
  assertLivemode(customer.livemode, expectedMode);
  return {
    id: customer.id,
    livemode: customer.livemode,
    userId: customer.metadata.user_id ?? null,
  };
}

function mapCheckoutSession(
  session: Stripe.Checkout.Session,
  expectedMode: boolean,
): HostedCheckoutSession {
  assertLivemode(session.livemode, expectedMode);
  return {
    id: session.id,
    url: verifiedProviderUrl(session.url, 'checkout'),
    livemode: session.livemode,
    mode: session.mode,
    status: session.status,
    paymentStatus: session.payment_status,
    amountTotal: session.amount_total,
    currency: session.currency,
    customerId: idOf(session.customer),
    paymentIntentId: idOf(session.payment_intent),
    subscriptionId: idOf(session.subscription),
    invoiceId: idOf(session.invoice),
    invoiceCreationEnabled: session.invoice_creation?.enabled === true,
    expiresAt: session.expires_at,
    automaticTaxEnabled: session.automatic_tax.enabled,
    automaticTaxStatus: session.automatic_tax.status,
    providerTaxAmount: session.total_details?.amount_tax ?? null,
    buyerTaxCountry: session.customer_details?.address?.country ?? null,
    buyerTaxSubdivision: session.customer_details?.address?.state ?? null,
    buyerTaxPostalCode: session.customer_details?.address?.postal_code ?? null,
    lines: (session.line_items?.data ?? []).map((line) => ({
      id: line.id,
      priceId: optionalId(line.price),
      quantity: line.quantity,
      amountTotal: line.amount_total,
      currency: line.currency,
    })),
    metadata: controlledMetadata(session.metadata),
  };
}

function invoiceSubscriptionId(invoice: Stripe.Invoice): string | null {
  return idOf(invoice.parent?.subscription_details?.subscription ?? null);
}

function invoicePaymentIds(invoice: Stripe.Invoice): {
  readonly paymentIntentIds: string[];
  readonly chargeIds: string[];
  readonly payments: StripeInvoicePaymentSnapshot[];
} {
  const paymentIntentIds: string[] = [];
  const chargeIds: string[] = [];
  const payments: StripeInvoicePaymentSnapshot[] = [];
  for (const invoicePayment of invoice.payments?.data ?? []) {
    assertLivemode(invoicePayment.livemode, invoice.livemode);
    const paymentIntent = invoicePayment.payment.payment_intent;
    const paymentIntentId = optionalId(paymentIntent);
    const chargeId =
      optionalId(invoicePayment.payment.charge) ??
      (typeof paymentIntent === 'object' && paymentIntent !== null
        ? optionalId(paymentIntent.latest_charge)
        : null);
    if (paymentIntentId) paymentIntentIds.push(paymentIntentId);
    if (chargeId) chargeIds.push(chargeId);
    payments.push({
      id: invoicePayment.id,
      livemode: invoicePayment.livemode,
      status: invoicePayment.status,
      amountPaid: invoicePayment.amount_paid,
      currency: invoicePayment.currency,
      paidAt: invoicePayment.status_transitions.paid_at,
      paymentIntentId,
      chargeId,
    });
  }
  return {
    paymentIntentIds: [...new Set(paymentIntentIds)],
    chargeIds: [...new Set(chargeIds)],
    payments,
  };
}

function invoiceLine(line: Stripe.InvoiceLineItem): StripeInvoiceLineSnapshot {
  const pricing = line.pricing?.price_details;
  const parent = line.parent;
  const subscriptionDetails = parent?.subscription_item_details;
  const invoiceItemDetails = parent?.invoice_item_details;
  return {
    id: line.id,
    amount: line.amount,
    currency: line.currency,
    priceId: optionalId(pricing?.price),
    productId: pricing?.product ?? null,
    quantity: line.quantity,
    periodStart: line.period.start,
    periodEnd: line.period.end,
    subscriptionId:
      subscriptionDetails?.subscription ??
      invoiceItemDetails?.subscription ??
      optionalId(line.subscription),
    proration:
      subscriptionDetails?.proration ?? invoiceItemDetails?.proration ?? null,
  };
}

function invoiceMetadata(invoice: Stripe.Invoice): StripeBillingMetadata {
  const subscription = controlledMetadata(
    invoice.parent?.subscription_details?.metadata,
  );
  if (Object.values(subscription).some((value) => value !== null)) {
    return subscription;
  }
  return controlledMetadata(invoice.metadata);
}

function mapInvoice(
  invoice: Stripe.Invoice,
  expectedMode: boolean,
): StripeInvoiceSnapshot {
  assertLivemode(invoice.livemode, expectedMode);
  if (invoice.lines.has_more || invoice.payments?.has_more) {
    throw new StripeProviderResponseError(
      'Stripe Invoice nested collections exceeded the bounded response',
    );
  }
  const paymentIds = invoicePaymentIds(invoice);
  return {
    id: invoice.id,
    livemode: invoice.livemode,
    customerId: idOf(invoice.customer),
    subscriptionId: invoiceSubscriptionId(invoice),
    amountDue: invoice.amount_due,
    amountPaid: invoice.amount_paid,
    currency: invoice.currency,
    billingReason: invoice.billing_reason,
    collectionMethod: invoice.collection_method,
    status: invoice.status,
    statementDescriptor: nullableResponseString(
      invoice.statement_descriptor ?? null,
      'invoice.statement_descriptor',
    ),
    attempted: invoice.attempted,
    paidAt: invoice.status_transitions.paid_at,
    periodStart: invoice.period_start,
    periodEnd: invoice.period_end,
    paymentIntentIds: paymentIds.paymentIntentIds,
    chargeIds: paymentIds.chargeIds,
    payments: paymentIds.payments,
    paymentMethodTypes: [
      ...(invoice.payment_settings.payment_method_types ?? []),
    ],
    automaticTaxEnabled: invoice.automatic_tax.enabled,
    automaticTaxStatus: invoice.automatic_tax.status,
    providerTaxAmount: invoice.total_taxes
      ? invoice.total_taxes.reduce((total, tax) => total + tax.amount, 0)
      : null,
    buyerTaxCountry: invoice.customer_address?.country ?? null,
    buyerTaxSubdivision: invoice.customer_address?.state ?? null,
    buyerTaxPostalCode: invoice.customer_address?.postal_code ?? null,
    hostedInvoiceUrl: verifiedDocumentUrl(
      invoice.hosted_invoice_url,
      'hosted_invoice',
    ),
    lines: invoice.lines.data.map(invoiceLine),
    metadata: invoiceMetadata(invoice),
  };
}

function latestChargeDetails(intent: Stripe.PaymentIntent): {
  readonly id: string | null;
  readonly paymentMethodType: string | null;
} {
  if (typeof intent.latest_charge === 'string') {
    return { id: intent.latest_charge, paymentMethodType: null };
  }
  return {
    id: intent.latest_charge?.id ?? null,
    paymentMethodType: intent.latest_charge?.payment_method_details?.type ?? null,
  };
}

function mapRefund(
  refund: Stripe.Refund,
  livemode: boolean,
): StripeRefundSnapshot {
  return {
    id: refund.id,
    livemode,
    amount: refund.amount,
    currency: refund.currency,
    status: refund.status,
    chargeId: idOf(refund.charge),
    paymentIntentId: idOf(refund.payment_intent),
    createdAt: refund.created,
    failureReason: refund.failure_reason ?? null,
    reason: refund.reason ?? null,
    metadata: controlledMetadata(refund.metadata),
  };
}

export function isStripeWebhookEventType(
  value: string,
): value is StripeWebhookEventType {
  return STRIPE_WEBHOOK_EVENT_TYPE_SET.has(value);
}

export class StripeBillingAdapter<PaymentKind extends string> {
  readonly #client: Stripe;
  readonly #webhookSecret: string;
  readonly #livemode: boolean;
  readonly #now: () => Date;
  readonly #integration: StripeBillingIntegrationPolicy<PaymentKind>;

  constructor(
    options: StripeBillingAdapterOptions<PaymentKind>,
    dependencies: StripeProviderDependencies = {},
  ) {
    const secretKey = requireNonBlank(options.secretKey, 'secretKey');
    assertSecretKeyMode(secretKey, options.mode);
    const webhookSecret = requireNonBlank(
      options.webhookSecret,
      'webhookSecret',
    );
    if (!webhookSecret.startsWith('whsec_')) {
      throw new StripeProviderConfigurationError(
        'Stripe webhook secret has an invalid format',
      );
    }
    this.#client = new Stripe(secretKey, {
      apiVersion: STRIPE_API_VERSION,
      maxNetworkRetries: 2,
      timeout: 30_000,
      ...(dependencies.httpClient
        ? { httpClient: dependencies.httpClient }
        : {}),
    });
    this.#webhookSecret = webhookSecret;
    this.#livemode = expectedLivemode(options.mode);
    this.#now = dependencies.now ?? (() => new Date());
    this.#integration = requireIntegrationPolicy(options.integration);
  }

  verifyWebhook(
    rawBody: string | Uint8Array,
    stripeSignature: string,
  ): VerifiedStripeEvent {
    if (stripeSignature.trim().length === 0) {
      throw new StripeWebhookVerificationError(
        'Stripe webhook signature verification failed',
      );
    }
    let event: Stripe.Event;
    try {
      event = this.#client.webhooks.constructEvent(
        rawBody,
        stripeSignature,
        this.#webhookSecret,
      );
    } catch {
      throw new StripeWebhookVerificationError(
        'Stripe webhook signature verification failed',
      );
    }
    assertLivemode(event.livemode, this.#livemode);
    const object = event.data.object as unknown;
    const objectId = optionalId(object);
    const objectType =
      typeof object === 'object' &&
      object !== null &&
      'object' in object &&
      typeof object.object === 'string'
        ? object.object
        : null;
    const relatedObjectId =
      event.type.startsWith('invoice.') &&
      typeof object === 'object' &&
      object !== null
        ? invoiceSubscriptionId(object as Stripe.Invoice)
        : null;
    return {
      id: event.id,
      type: event.type,
      supportedType: isStripeWebhookEventType(event.type) ? event.type : null,
      createdAt: event.created,
      livemode: event.livemode,
      objectId,
      objectType,
      relatedObjectId,
      ...(event.type.startsWith('refund.') && objectType === 'refund' ? {
        refund: mapRefund(event.data.object as Stripe.Refund, event.livemode),
        previousRefundStatus: (event.data.previous_attributes as {status?: string} | undefined)?.status ?? null,
      } : {}),
    };
  }

  async ensureDevelopmentTestCatalog(
    inputs: readonly DevelopmentStripeCatalogOfferInput<PaymentKind>[],
  ): Promise<readonly DevelopmentStripeCatalogEntry[]> {
    if (this.#livemode) {
      throw new StripeProviderConfigurationError(
        'Development Stripe catalog bootstrap requires Test mode',
      );
    }
    if (inputs.length === 0) {
      throw new StripeProviderConfigurationError(
        'Development Stripe catalog must not be empty',
      );
    }
    const currentProductIds = new Set<string>();
    const offerIds = new Set<string>();
    const providerLookupKeys = new Set<string>();
    for (const input of inputs) {
      requireNonBlank(input.productId, 'productId');
      requireNonBlank(input.offerId, 'offerId');
      requireNonBlank(input.providerLookupKey, 'providerLookupKey');
      requireNonBlank(input.productName, 'productName');
      requireNonBlank(input.statementDescriptor, 'statementDescriptor');
      if (
        (input.current !== false && currentProductIds.has(input.productId)) ||
        offerIds.has(input.offerId) ||
        providerLookupKeys.has(input.providerLookupKey) ||
        !Number.isSafeInteger(input.amountMinor) ||
        input.amountMinor <= 0 ||
        !/^[A-Z]{3}$/u.test(input.currency) ||
        (input.purchaseMode !== 'subscription' &&
          input.purchaseMode !== this.#integration.checkout.paymentKind)
      ) {
        throw new StripeProviderConfigurationError(
          'Development Stripe catalog input is invalid',
        );
      }
      if (input.current !== false) currentProductIds.add(input.productId);
      offerIds.add(input.offerId);
      providerLookupKeys.add(input.providerLookupKey);
    }

    const entries: DevelopmentStripeCatalogEntry[] = [];
    const productsByProductId = new Map<string, StripeProductSnapshot>();
    for (const input of inputs) {
      const discoveredPrices: StripePriceSnapshot[] = [];
      for await (const candidate of this.#client.prices.list({
        lookup_keys: [input.providerLookupKey],
        limit: 100,
      })) {
        const snapshot = mapPrice(candidate, this.#livemode);
        if (snapshot.lookupKey !== input.providerLookupKey) {
          throw new StripeProviderResponseError(
            'Stripe Test catalog Price lookup_key drifted',
          );
        }
        discoveredPrices.push(snapshot);
      }
      if (discoveredPrices.length > 1) {
        throw new StripeProviderResponseError(
          'Stripe Test catalog Price lookup_key is ambiguous',
        );
      }
      let price = discoveredPrices[0];
      if (price && !priceLookupKeyMatches(price, input)) {
        throw new StripeProviderResponseError(
          'Stripe Test catalog Price metadata drifted',
        );
      }
      let product: StripeProductSnapshot;
      if (price) {
        product = await this.getProduct(price.productId);
      } else {
        const discoveredProduct = productsByProductId.get(input.productId);
        if (discoveredProduct) {
          product = discoveredProduct;
        } else {
          const created = await this.#client.products.create(
            {
              name: input.productName,
              active: true,
              type: 'service',
              statement_descriptor: input.statementDescriptor,
            },
            {
              idempotencyKey:
                `${this.#integration.idempotencyNamespace}:development:` +
                `product:${input.productId}:v1`,
            },
          );
          product = mapProduct(created, this.#livemode);
        }
        if (
          !product.active ||
          product.livemode ||
          !productConfigurationMatches(product, input) ||
          (product.taxCodeId !== null &&
            !/^txcd_[A-Za-z0-9]+$/u.test(product.taxCodeId))
        ) {
          throw new StripeProviderResponseError(
            'Stripe Test catalog Product drifted',
          );
        }
        const createdPrice = await this.#client.prices.create(
          {
            product: product.id,
            active: true,
            lookup_key: input.providerLookupKey,
            currency: input.currency.toLowerCase(),
            unit_amount: input.amountMinor,
            billing_scheme: this.#integration.developmentCatalog.billingScheme,
            tax_behavior: this.#integration.developmentCatalog.taxBehavior,
            ...(input.purchaseMode === 'subscription'
              ? {
                  recurring: {
                    interval: this.#integration.developmentCatalog
                      .subscriptionRecurring.interval,
                    interval_count: this.#integration.developmentCatalog
                      .subscriptionRecurring.intervalCount,
                    usage_type: this.#integration.developmentCatalog
                      .subscriptionRecurring.usageType,
                  },
                }
              : {}),
          },
          {
            idempotencyKey:
              `${this.#integration.idempotencyNamespace}:development:` +
              `price:${input.offerId}:v1`,
          },
        );
        price = mapPrice(createdPrice, this.#livemode);
      }
      const knownProduct = productsByProductId.get(input.productId);
      if (knownProduct && knownProduct.id !== product.id) {
        throw new StripeProviderResponseError(
          'Stripe Test catalog Product binding is ambiguous',
        );
      }
      productsByProductId.set(input.productId, product);
      if (
        !product.active ||
        product.livemode ||
        !productConfigurationMatches(product, input) ||
        (product.taxCodeId !== null &&
          !/^txcd_[A-Za-z0-9]+$/u.test(product.taxCodeId))
      ) {
        throw new StripeProviderResponseError(
          'Stripe Test catalog Product drifted',
        );
      }
      if (!validDevelopmentPrice(
        price,
        product.id,
        input,
        this.#integration,
      )) {
        throw new StripeProviderResponseError(
          'Stripe Test catalog Price drifted',
        );
      }
      if (input.current !== false && product.defaultPriceId !== price.id) {
        const updated = await this.#client.products.update(
          product.id,
          { default_price: price.id },
          {
            idempotencyKey:
              `${this.#integration.idempotencyNamespace}:development:` +
              `default-price:${input.productId}:v1`,
          },
        );
        product = mapProduct(updated, this.#livemode);
      }
      if (
        !product.active ||
        (input.current !== false && product.defaultPriceId !== price.id) ||
        !productMetadataMatches(product, input)
      ) {
        throw new StripeProviderResponseError(
          'Stripe Test catalog Product default Price drifted',
        );
      }
      entries.push(Object.freeze({ product, price }));
    }
    return Object.freeze(entries);
  }

  async resolveCatalog(
    inputs: readonly DevelopmentStripeCatalogOfferInput<PaymentKind>[],
  ): Promise<readonly DevelopmentStripeCatalogEntry[]> {
    if (inputs.length === 0) {
      throw new StripeProviderConfigurationError(
        'Stripe catalog must not be empty',
      );
    }
    const offerIds = new Set<string>();
    const providerLookupKeys = new Set<string>();
    const currentProductIds = new Set<string>();
    const productsByProductId = new Map<string, StripeProductSnapshot>();
    const entries: DevelopmentStripeCatalogEntry[] = [];
    for (const input of inputs) {
      requireNonBlank(input.productId, 'productId');
      requireNonBlank(input.offerId, 'offerId');
      requireNonBlank(input.providerLookupKey, 'providerLookupKey');
      requireNonBlank(input.productName, 'productName');
      requireNonBlank(input.statementDescriptor, 'statementDescriptor');
      if (
        offerIds.has(input.offerId) ||
        providerLookupKeys.has(input.providerLookupKey) ||
        (input.current !== false && currentProductIds.has(input.productId)) ||
        !Number.isSafeInteger(input.amountMinor) ||
        input.amountMinor <= 0 ||
        !/^[A-Z]{3}$/u.test(input.currency) ||
        (input.purchaseMode !== 'subscription' &&
          input.purchaseMode !== this.#integration.checkout.paymentKind)
      ) {
        throw new StripeProviderConfigurationError(
          'Stripe catalog input is invalid',
        );
      }
      offerIds.add(input.offerId);
      providerLookupKeys.add(input.providerLookupKey);
      if (input.current !== false) currentProductIds.add(input.productId);
      const discoveredPrices: StripePriceSnapshot[] = [];
      for await (const candidate of this.#client.prices.list({
        lookup_keys: [input.providerLookupKey],
        limit: 100,
      })) {
        const snapshot = mapPrice(candidate, this.#livemode);
        if (snapshot.lookupKey !== input.providerLookupKey) {
          throw new StripeProviderResponseError(
            'Stripe catalog Price lookup_key drifted',
          );
        }
        discoveredPrices.push(snapshot);
      }
      if (discoveredPrices.length !== 1) {
        throw new StripeProviderResponseError(
          discoveredPrices.length === 0
            ? 'Stripe catalog Price is missing'
            : 'Stripe catalog Price lookup_key is ambiguous',
        );
      }
      const price = discoveredPrices[0] as StripePriceSnapshot;
      if (!priceLookupKeyMatches(price, input)) {
        throw new StripeProviderResponseError(
          'Stripe catalog Price metadata drifted',
        );
      }
      const product = await this.getProduct(price.productId);
      const knownProduct = productsByProductId.get(input.productId);
      if (knownProduct && knownProduct.id !== product.id) {
        throw new StripeProviderResponseError(
          'Stripe catalog Product binding is ambiguous',
        );
      }
      productsByProductId.set(input.productId, product);
      entries.push(Object.freeze({ product, price }));
    }
    return Object.freeze(entries);
  }

  async ensureDevelopmentTestPortal(): Promise<StripePortalConfigurationSnapshot> {
    if (this.#livemode) {
      throw new StripeProviderConfigurationError(
        'Development Stripe Portal bootstrap requires Test mode',
      );
    }
    const developmentPortalMetadata = Object.freeze({
      df_product: this.#integration.developmentMetadata.marker,
      df_binding: this.#integration.developmentMetadata.binding,
    });
    const portalPolicy = this.#integration.developmentPortal;
    const markerMatches: Stripe.BillingPortal.Configuration[] = [];
    const capabilityMatches: Stripe.BillingPortal.Configuration[] = [];
    for await (const configuration of
      this.#client.billingPortal.configurations.list({ limit: 100 })) {
      const snapshot = mapPortalConfiguration(
        configuration,
        this.#livemode,
      );
      if (
        configuration.metadata?.df_product ===
          developmentPortalMetadata.df_product &&
        configuration.metadata?.df_binding ===
          developmentPortalMetadata.df_binding
      ) {
        markerMatches.push(configuration);
      }
      if (
        validDevelopmentPortalConfiguration(
          snapshot,
          portalPolicy.capabilities,
        ) &&
        developmentPortalMetadataIsUnowned(configuration.metadata)
      ) {
        capabilityMatches.push(configuration);
      }
    }
    if (markerMatches.length > 1) {
      throw new StripeProviderResponseError(
        'Stripe Test Portal metadata is ambiguous',
      );
    }
    if (markerMatches[0]) {
      const marked = mapPortalConfiguration(
        markerMatches[0],
        this.#livemode,
      );
      if (!validDevelopmentPortalConfiguration(
        marked,
        portalPolicy.capabilities,
      )) {
        throw new StripeProviderResponseError(
          'Stripe Test Portal configuration drifted',
        );
      }
      return marked;
    }
    if (capabilityMatches.length > 1) {
      throw new StripeProviderResponseError(
        'Stripe Test Portal capabilities are ambiguous',
      );
    }
    if (capabilityMatches[0]) {
      const adopted = await this.#client.billingPortal.configurations.update(
        capabilityMatches[0].id,
        {
          name: portalPolicy.displayName,
          metadata: developmentPortalMetadata,
        },
        {
          idempotencyKey:
            `${this.#integration.idempotencyNamespace}:development:` +
            'portal:adopt-customer-portal-v1',
        },
      );
      const snapshot = mapPortalConfiguration(adopted, this.#livemode);
      if (!validDevelopmentPortalConfiguration(
        snapshot,
        portalPolicy.capabilities,
      )) {
        throw new StripeProviderResponseError(
          'Stripe Test Portal adoption drifted',
        );
      }
      return snapshot;
    }
    const created = await this.#client.billingPortal.configurations.create(
      {
        name: portalPolicy.displayName,
        metadata: developmentPortalMetadata,
        features: {
          customer_update: {
            enabled: portalPolicy.capabilities.customerUpdate.enabled,
            allowed_updates: [
              ...portalPolicy.capabilities.customerUpdate.allowedUpdates,
            ],
          },
          invoice_history: {
            enabled: portalPolicy.capabilities.invoiceHistoryEnabled,
          },
          payment_method_update: {
            enabled: portalPolicy.capabilities.paymentMethodUpdateEnabled,
          },
          subscription_cancel: {
            enabled: portalPolicy.capabilities.subscriptionCancel.enabled,
            mode: portalPolicy.capabilities.subscriptionCancel.mode,
            proration_behavior:
              portalPolicy.capabilities.subscriptionCancel.prorationBehavior,
          },
          subscription_update: {
            enabled: portalPolicy.capabilities.subscriptionUpdate.enabled,
            default_allowed_updates: [
              ...portalPolicy.capabilities.subscriptionUpdate.allowedUpdates,
            ],
          },
        },
      },
      {
        idempotencyKey:
          `${this.#integration.idempotencyNamespace}:development:` +
          'portal:create-customer-portal-v1',
      },
    );
    const snapshot = mapPortalConfiguration(created, this.#livemode);
    if (!validDevelopmentPortalConfiguration(
      snapshot,
      portalPolicy.capabilities,
    )) {
      throw new StripeProviderResponseError(
        'Stripe Test Portal creation drifted',
      );
    }
    return snapshot;
  }

  async createCustomer(
    input: CreateCustomerInput,
  ): Promise<StripeCustomerSnapshot> {
    const customer = await this.#client.customers.create(
      {
        email: requireNonBlank(input.email, 'email'),
        metadata: customerMetadataParam(input.userId),
      },
      {
        idempotencyKey: requireNonBlank(
          input.idempotencyKey,
          'idempotencyKey',
        ),
      },
    );
    return mapCustomer(customer, this.#livemode);
  }

  async createCheckoutSession(
    input: CheckoutSessionInput<PaymentKind>,
  ): Promise<HostedCheckoutSession> {
    const nowSeconds = Math.floor(this.#now().getTime() / 1_000);
    const expiresAt = Math.floor(input.expiresAt.getTime() / 1_000);
    if (
      !Number.isSafeInteger(expiresAt) ||
      expiresAt < nowSeconds + MINIMUM_CHECKOUT_LIFETIME_SECONDS ||
      expiresAt > nowSeconds + MAXIMUM_CHECKOUT_LIFETIME_SECONDS
    ) {
      throw new StripeProviderConfigurationError(
        'Checkout expiry must be between 30 minutes and 24 hours',
      );
    }
    if (
      input.kind !== 'subscription' &&
      input.kind !== this.#integration.checkout.paymentKind
    ) {
      throw new StripeProviderConfigurationError(
        'Checkout kind is not allowed by the integration policy',
      );
    }
    const metadata = metadataParam(input.metadata);
    const isSubscription = input.kind === 'subscription';
    const mode = isSubscription ? 'subscription' : 'payment';
    const checkoutPolicy = isSubscription
      ? this.#integration.checkout.subscription
      : this.#integration.checkout.payment;
    const automaticTaxEnabled =
      this.#integration.checkout.automaticTaxEnabled[
        this.#livemode ? 'live' : 'test'
      ];
    const params: Stripe.Checkout.SessionCreateParams = {
      mode,
      ui_mode: 'hosted_page',
      customer: requireNonBlank(input.customerId, 'customerId'),
      client_reference_id: input.metadata.orderId,
      success_url: assertApplicationUrl(input.successUrl, 'successUrl'),
      cancel_url: assertApplicationUrl(input.cancelUrl, 'cancelUrl'),
      expires_at: expiresAt,
      billing_address_collection:
        this.#integration.checkout.billingAddressCollection,
      automatic_tax: { enabled: automaticTaxEnabled },
      adaptive_pricing: {
        enabled: this.#integration.checkout.adaptivePricingEnabled,
      },
      allow_promotion_codes: this.#integration.checkout.allowPromotionCodes,
      payment_method_types: [...checkoutPolicy.paymentMethodTypes],
      ...(checkoutPolicy.paymentMethodOptions !== null
        ? { payment_method_options: checkoutPolicy.paymentMethodOptions }
        : {}),
      line_items: [
        {
          price: requireNonBlank(input.priceId, 'priceId'),
          quantity: 1,
        },
      ],
      expand: ['line_items.data.price'],
      metadata,
      ...(isSubscription
        ? { subscription_data: { metadata } }
        : {
            ...(this.#integration.checkout.payment.invoiceCreationEnabled
              ? {
                  invoice_creation: {
                    enabled: true,
                    invoice_data: { metadata },
                  },
                }
              : {}),
            payment_intent_data: {
              metadata,
              ...(checkoutPolicy.paymentMethodTypes.includes('card')
                ? { statement_descriptor_suffix: requireNonBlank(
                    (input as OneTimeCheckoutSessionInput<PaymentKind>).statementDescriptor,
                    'statementDescriptor',
                  ) }
                : { statement_descriptor: requireNonBlank(
                    (input as OneTimeCheckoutSessionInput<PaymentKind>).statementDescriptor,
                    'statementDescriptor',
                  ) }),
            },
          }),
    };
    const session = await this.#client.checkout.sessions.create(params, {
      idempotencyKey: requireNonBlank(
        input.idempotencyKey,
        'idempotencyKey',
      ),
    });
    const mapped = mapCheckoutSession(session, this.#livemode);
    if (
      mapped.url === null ||
      mapped.mode !== mode ||
      mapped.customerId !== input.customerId ||
      mapped.invoiceCreationEnabled !==
        (!isSubscription &&
          this.#integration.checkout.payment.invoiceCreationEnabled) ||
      mapped.automaticTaxEnabled !== automaticTaxEnabled ||
      mapped.lines.length !== 1 ||
      mapped.lines[0]?.priceId !== input.priceId ||
      mapped.lines[0]?.quantity !== 1 ||
      mapped.expiresAt !== expiresAt
    ) {
      throw new StripeProviderResponseError(
        'Stripe Checkout Session does not match the request',
      );
    }
    return mapped;
  }

  async createCheckoutSurface(
    input: CreateStripeCheckoutSurfaceInput,
  ): Promise<ProviderCheckoutSurface> {
    assertCheckoutProvisioningContext(input.context);
    const { attempt, binding, order } = input.context;
    const providerCustomerId = attempt.providerCustomerId;
    const expectedEnvironment = this.#livemode ? 'live' : 'sandbox';
    if (
      order.status !== 'pending' ||
      attempt.status !== 'preparing' ||
      binding.provider !== 'stripe' ||
      binding.environment !== expectedEnvironment ||
      providerCustomerId === null ||
      providerCustomerId.trim() === ''
    ) {
      throw new StripeProviderConfigurationError(
        'Stripe Checkout context is invalid',
      );
    }
    const base = {
      priceId: binding.providerPriceId,
      customerId: providerCustomerId,
      successUrl: input.successUrl,
      cancelUrl: input.cancelUrl,
      expiresAt: new Date(Math.max(
        attempt.expiresAt.getTime(),
        attempt.createdAt.getTime() +
          (MINIMUM_CHECKOUT_LIFETIME_SECONDS + 60) * 1_000,
      )),
      idempotencyKey:
        `${this.#integration.idempotencyNamespace}:checkout:${attempt.id}`,
      metadata: {
        userId: order.userId,
        orderId: order.id,
        orderNumber: order.orderNumber,
        productId: order.productId,
        offerId: order.priceId,
      },
    };
    const session = await this.createCheckoutSession(
      order.purchaseTerms.kind === 'subscription'
        ? { ...base, kind: 'subscription' }
        : {
            ...base,
            kind: this.#integration.checkout.paymentKind,
            statementDescriptor: input.statementDescriptor,
          },
    );
    const line = session.lines[0];
    if (
      session.url === null ||
      session.amountTotal !== order.amountMinor ||
      session.currency?.toUpperCase() !== order.currency ||
      session.customerId !== providerCustomerId ||
      session.lines.length !== 1 ||
      line?.priceId !== binding.providerPriceId ||
      line.quantity !== 1 ||
      line.amountTotal !== order.amountMinor ||
      line.currency.toUpperCase() !== order.currency ||
      session.metadata.userId !== order.userId ||
      session.metadata.orderId !== order.id ||
      session.metadata.orderNumber !== order.orderNumber ||
      session.metadata.productId !== order.productId ||
      session.metadata.offerId !== order.priceId
    ) {
      throw new StripeProviderResponseError(
        'Stripe Checkout Surface drifted from the Order',
      );
    }
    const surface: ProviderCheckoutSurface = {
      provider: 'stripe',
      environment: session.livemode ? 'live' : 'sandbox',
      orderId: order.id,
      providerCheckoutId: session.id,
      providerCustomerId,
      providerPriceId: binding.providerPriceId,
      checkoutUrl: session.url,
      amountMinor: session.amountTotal,
      currency: order.currency,
      purchaseTerms: order.purchaseTerms,
      expiresAt: new Date(session.expiresAt * 1_000),
    };
    assertProviderCheckoutSurfaceBound(input.context, surface);
    return surface;
  }

  async createPortalSession(
    input: PortalSessionInput,
  ): Promise<HostedPortalSession> {
    const customerId = requireNonBlank(input.customerId, 'customerId');
    const configurationId = requireNonBlank(
      input.configurationId,
      'configurationId',
    );
    const session = await this.#client.billingPortal.sessions.create({
      customer: customerId,
      configuration: configurationId,
      return_url: assertApplicationUrl(input.returnUrl, 'returnUrl'),
    });
    assertLivemode(session.livemode, this.#livemode);
    const url = verifiedProviderUrl(session.url, 'portal');
    const returnedConfigurationId = idOf(session.configuration);
    if (
      url === null ||
      session.customer !== customerId ||
      returnedConfigurationId !== configurationId
    ) {
      throw new StripeProviderResponseError(
        'Stripe Portal Session does not match the request',
      );
    }
    return {
      id: session.id,
      url,
      livemode: session.livemode,
      customerId: session.customer,
      configurationId: returnedConfigurationId,
      createdAt: session.created,
    };
  }

  async getAccount(): Promise<StripeAccountSnapshot> {
    const account = await this.#client.accounts.retrieve(null);
    return {
      id: account.id,
      livemode: this.#livemode,
      chargesEnabled: account.charges_enabled,
      detailsSubmitted: account.details_submitted,
      country: account.country ?? null,
      defaultCurrency: account.default_currency ?? null,
    };
  }

  async getTaxSettings(): Promise<StripeTaxSettingsSnapshot> {
    const settings = await this.#client.tax.settings.retrieve();
    return mapTaxSettings(settings, this.#livemode);
  }

  async listActiveTaxRegistrations(): Promise<
    readonly StripeTaxRegistrationSnapshot[]
  > {
    const registrations = this.#client.tax.registrations.list({
      status: 'active',
      limit: 100,
    });
    const snapshots: StripeTaxRegistrationSnapshot[] = [];
    for await (const registration of registrations) {
      snapshots.push(mapTaxRegistration(registration, this.#livemode));
    }
    return Object.freeze(snapshots);
  }

  async getCustomer(customerId: string): Promise<StripeCustomerSnapshot> {
    const customer = await this.#client.customers.retrieve(
      requireNonBlank(customerId, 'customerId'),
    );
    if (customer.deleted === true) {
      throw new StripeProviderResponseError('Stripe Customer is deleted');
    }
    return mapCustomer(customer, this.#livemode);
  }

  async getProduct(productId: string): Promise<StripeProductSnapshot> {
    const product = await this.#client.products.retrieve(
      requireNonBlank(productId, 'productId'),
    );
    return mapProduct(product, this.#livemode);
  }

  async getPrice(priceId: string): Promise<StripePriceSnapshot> {
    const price = await this.#client.prices.retrieve(
      requireNonBlank(priceId, 'priceId'),
    );
    return mapPrice(price, this.#livemode);
  }

  async getActivePricesByLookupKey(
    lookupKey: string,
  ): Promise<readonly StripePriceSnapshot[]> {
    const expectedLookupKey = requireNonBlank(lookupKey, 'lookupKey');
    const prices: StripePriceSnapshot[] = [];
    for await (const candidate of this.#client.prices.list({
      active: true,
      lookup_keys: [expectedLookupKey],
      limit: 100,
    })) {
      const price = mapPrice(candidate, this.#livemode);
      if (price.lookupKey !== expectedLookupKey) {
        throw new StripeProviderResponseError(
          'Stripe Price lookup_key drifted',
        );
      }
      prices.push(price);
    }
    return Object.freeze(prices);
  }

  async getCheckoutSession(sessionId: string): Promise<HostedCheckoutSession> {
    const session = await this.#client.checkout.sessions.retrieve(
      requireNonBlank(sessionId, 'sessionId'),
      { expand: ['line_items.data.price'] },
    );
    return mapCheckoutSession(session, this.#livemode);
  }

  async expireCheckoutSession(
    sessionId: string,
  ): Promise<HostedCheckoutSession> {
    const session = await this.#client.checkout.sessions.expire(
      requireNonBlank(sessionId, 'sessionId'),
      { expand: ['line_items.data.price'] },
    );
    const mapped = mapCheckoutSession(session, this.#livemode);
    if (mapped.status !== 'expired') {
      throw new StripeProviderResponseError(
        'Stripe Checkout Session did not expire',
      );
    }
    return mapped;
  }

  async getPortalConfiguration(
    configurationId: string,
  ): Promise<StripePortalConfigurationSnapshot> {
    const configuration =
      await this.#client.billingPortal.configurations.retrieve(
        requireNonBlank(configurationId, 'configurationId'),
      );
    return mapPortalConfiguration(configuration, this.#livemode);
  }

  async getPaymentIntent(
    paymentIntentId: string,
  ): Promise<StripePaymentIntentSnapshot> {
    const intent = await this.#client.paymentIntents.retrieve(
      requireNonBlank(paymentIntentId, 'paymentIntentId'),
      { expand: ['latest_charge'] },
    );
    assertLivemode(intent.livemode, this.#livemode);
    const charge = latestChargeDetails(intent);
    return {
      id: intent.id,
      livemode: intent.livemode,
      amount: intent.amount,
      amountReceived: intent.amount_received,
      currency: intent.currency,
      customerId: idOf(intent.customer),
      status: intent.status,
      paymentMethodTypes: [...intent.payment_method_types],
      paymentMethodType: charge.paymentMethodType,
      latestChargeId: charge.id,
      statementDescriptor: nullableResponseString(
        (charge.paymentMethodType === 'card'
          ? intent.statement_descriptor_suffix
          : intent.statement_descriptor) ?? null,
        'payment_intent.statement_descriptor',
      ),
      metadata: controlledMetadata(intent.metadata),
    };
  }

  async getCharge(chargeId: string): Promise<StripeChargeSnapshot> {
    const charge = await this.#client.charges.retrieve(
      requireNonBlank(chargeId, 'chargeId'),
    );
    assertLivemode(charge.livemode, this.#livemode);
    return {
      id: charge.id,
      livemode: charge.livemode,
      amount: charge.amount,
      amountRefunded: charge.amount_refunded,
      currency: charge.currency,
      customerId: idOf(charge.customer),
      paymentIntentId: idOf(charge.payment_intent),
      balanceTransactionId: optionalId(charge.balance_transaction),
      paymentMethodType: charge.payment_method_details?.type ?? null,
      paid: charge.paid,
      refunded: charge.refunded,
      receiptUrl: verifiedDocumentUrl(charge.receipt_url, 'receipt'),
      buyerBillingCountry: charge.billing_details.address?.country ?? null,
      metadata: controlledMetadata(charge.metadata),
    };
  }

  async getBalanceTransaction(
    balanceTransactionId: string,
  ): Promise<StripeBalanceTransactionSnapshot> {
    const transaction = await this.#client.balanceTransactions.retrieve(
      requireNonBlank(balanceTransactionId, 'balanceTransactionId'),
    );
    return {
      id: transaction.id,
      amount: transaction.amount,
      fee: transaction.fee,
      net: transaction.net,
      currency: transaction.currency,
      sourceId: optionalId(transaction.source),
      reportingCategory: transaction.reporting_category,
      status: transaction.status,
      type: transaction.type,
    };
  }

  async getInvoice(invoiceId: string): Promise<StripeInvoiceSnapshot> {
    const invoice = await this.#client.invoices.retrieve(
      requireNonBlank(invoiceId, 'invoiceId'),
      {
        expand: [
          'payments.data.payment.payment_intent',
          'lines.data.pricing.price_details.price',
        ],
      },
    );
    return mapInvoice(invoice, this.#livemode);
  }

  async listSubscriptionInvoices(
    subscriptionId: string,
  ): Promise<StripeInvoiceListSnapshot> {
    const page = await this.#client.invoices.list({
      subscription: requireNonBlank(subscriptionId, 'subscriptionId'),
      limit: 100,
    });
    return {
      invoices: page.data.map((invoice) => mapInvoice(invoice, this.#livemode)),
      complete: !page.has_more,
    };
  }

  async getSubscription(
    subscriptionId: string,
  ): Promise<StripeSubscriptionSnapshot> {
    const subscription = await this.#client.subscriptions.retrieve(
      requireNonBlank(subscriptionId, 'subscriptionId'),
    );
    assertLivemode(subscription.livemode, this.#livemode);
    if (subscription.items.has_more) {
      throw new StripeProviderResponseError(
        'Stripe Subscription items exceeded the bounded response',
      );
    }
    return {
      id: subscription.id,
      livemode: subscription.livemode,
      customerId: idOf(subscription.customer) as string,
      status: subscription.status,
      cancelAtPeriodEnd: subscription.cancel_at_period_end,
      cancelledAt: subscription.canceled_at,
      endedAt: subscription.ended_at,
      collectionMethod: subscription.collection_method,
      currency: subscription.currency,
      latestInvoiceId: idOf(subscription.latest_invoice),
      items: subscription.items.data.map((item) => ({
        id: item.id,
        priceId: item.price.id,
        quantity: item.quantity ?? null,
        currentPeriodStart: item.current_period_start,
        currentPeriodEnd: item.current_period_end,
      })),
      metadata: controlledMetadata(subscription.metadata),
    };
  }

  async cancelSubscription(subscriptionId: string): Promise<StripeSubscriptionSnapshot> {
    const current = await this.getSubscription(subscriptionId);
    if (current.status === 'canceled' || current.status === 'incomplete_expired') return current;
    await this.#client.subscriptions.cancel(requireNonBlank(subscriptionId, 'subscriptionId'), {
      invoice_now: false,
      prorate: false,
    });
    return this.getSubscription(subscriptionId);
  }

  async setSubscriptionCancelAtPeriodEnd(subscriptionId: string, cancel: boolean): Promise<StripeSubscriptionSnapshot> {
    await this.#client.subscriptions.update(requireNonBlank(subscriptionId, 'subscriptionId'), {
      cancel_at_period_end: cancel, proration_behavior: 'none',
    });
    return this.getSubscription(subscriptionId);
  }

  async getRefund(refundId: string): Promise<StripeRefundSnapshot> {
    const refund = await this.#client.refunds.retrieve(
      requireNonBlank(refundId, 'refundId'),
    );
    return mapRefund(refund, this.#livemode);
  }

  async createFullRefund(
    input: CreateFullRefundInput,
  ): Promise<StripeRefundSnapshot> {
    const hasPaymentIntent = input.paymentIntentId !== undefined;
    const hasCharge = input.chargeId !== undefined;
    if (hasPaymentIntent === hasCharge) {
      throw new StripeProviderConfigurationError(
        'Full refund requires exactly one original PaymentIntent or Charge',
      );
    }
    const source: Pick<
      Stripe.RefundCreateParams,
      'payment_intent' | 'charge'
    > = hasPaymentIntent
      ? {
          payment_intent: requireNonBlank(
            input.paymentIntentId as string,
            'paymentIntentId',
          ),
        }
      : {
          charge: requireNonBlank(input.chargeId as string, 'chargeId'),
        };
    const refund = await this.#client.refunds.create(
      {
        ...source,
        metadata: metadataParam(input.metadata),
      },
      {
        idempotencyKey: requireNonBlank(
          input.idempotencyKey,
          'idempotencyKey',
        ),
      },
    );
    return mapRefund(refund, this.#livemode);
  }

  async getDispute(disputeId: string): Promise<StripeDisputeSnapshot> {
    const dispute = await this.#client.disputes.retrieve(
      requireNonBlank(disputeId, 'disputeId'),
    );
    assertLivemode(dispute.livemode, this.#livemode);
    return {
      id: dispute.id,
      livemode: dispute.livemode,
      amount: dispute.amount,
      currency: dispute.currency,
      status: dispute.status,
      chargeId: idOf(dispute.charge) as string,
      paymentIntentId: idOf(dispute.payment_intent),
      createdAt: dispute.created,
      evidenceDueAt: dispute.evidence_details.due_by,
      metadata: controlledMetadata(dispute.metadata),
    };
  }
}
