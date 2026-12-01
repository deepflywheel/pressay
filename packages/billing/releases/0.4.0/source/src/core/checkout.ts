export type PurchaseTerms =
  | {
      readonly kind: 'subscription';
      readonly billingPeriod: 'monthly' | 'yearly';
    }
  | {
      readonly kind: 'one_time';
      readonly servicePeriod: 'one_month';
    };

export type BillingCurrency = 'USD';

export type BillingOrderStatus =
  | 'pending'
  | 'paid'
  | 'expired'
  | 'refunded'
  | 'reversed';

export interface BillingOrder {
  readonly id: string;
  readonly requestId: string;
  readonly userId: string;
  readonly orderNumber: string;
  readonly productId: string;
  readonly priceId: string;
  readonly amountMinor: number;
  readonly currency: BillingCurrency;
  readonly purchaseTerms: PurchaseTerms;
  readonly status: BillingOrderStatus;
  readonly termsVersion: string;
  readonly refundPolicyVersion: string;
  readonly createdAt: Date;
  readonly expiresAt: Date;
}

export type CheckoutProvider = 'stripe';

export type CheckoutAttemptStatus =
  | 'preparing'
  | 'open'
  | 'completed'
  | 'expired'
  | 'failed';

export interface CheckoutAttempt {
  readonly id: string;
  readonly orderId: string;
  readonly provider: CheckoutProvider;
  readonly status: CheckoutAttemptStatus;
  readonly providerCustomerId: string | null;
  readonly providerCheckoutId: string | null;
  readonly checkoutUrl: string | null;
  readonly createdAt: Date;
  readonly expiresAt: Date;
}

export type CheckoutEnvironment = 'sandbox' | 'live';

export interface StripePriceBinding {
  readonly priceId: string;
  readonly provider: 'stripe';
  readonly providerProductId: string;
  readonly providerPriceId: string;
  readonly providerLookupKey: string;
  readonly environment: CheckoutEnvironment;
  readonly verifiedAt: Date;
}

export type ProviderPriceBinding = StripePriceBinding;

export interface StripeCheckoutSurface {
  readonly provider: 'stripe';
  readonly environment: CheckoutEnvironment;
  readonly orderId: string;
  readonly providerCheckoutId: string;
  readonly providerCustomerId: string;
  readonly providerPriceId: string;
  readonly checkoutUrl: string;
  readonly amountMinor: number;
  readonly currency: BillingCurrency;
  readonly purchaseTerms: PurchaseTerms;
  readonly expiresAt: Date;
}

export type ProviderCheckoutSurface = StripeCheckoutSurface;

export interface CheckoutProvisioningContext {
  readonly order: BillingOrder;
  readonly attempt: CheckoutAttempt;
  readonly binding: ProviderPriceBinding;
}

export class CheckoutInvariantError extends Error {
  override readonly name = 'CheckoutInvariantError';
}

function nonBlank(value: string): boolean {
  return value.trim().length > 0;
}

function validDate(value: Date): boolean {
  return Number.isFinite(value.getTime());
}

export function purchaseTermsEqual(
  left: PurchaseTerms,
  right: PurchaseTerms,
): boolean {
  if (left.kind !== right.kind) return false;
  return left.kind === 'subscription'
    ? right.kind === 'subscription' &&
      left.billingPeriod === right.billingPeriod
    : right.kind === 'one_time' &&
      left.servicePeriod === right.servicePeriod;
}

export function assertCheckoutProvisioningContext(
  context: CheckoutProvisioningContext,
): void {
  const { attempt, binding, order } = context;
  if (
    !nonBlank(order.id) ||
    !nonBlank(order.requestId) ||
    !nonBlank(order.userId) ||
    !nonBlank(order.orderNumber) ||
    !nonBlank(order.productId) ||
    !nonBlank(order.priceId) ||
    !Number.isSafeInteger(order.amountMinor) ||
    order.amountMinor <= 0 ||
    order.currency !== 'USD' ||
    !nonBlank(order.termsVersion) ||
    !nonBlank(order.refundPolicyVersion) ||
    !validDate(order.createdAt) ||
    !validDate(order.expiresAt) ||
    order.expiresAt.getTime() <= order.createdAt.getTime() ||
    !nonBlank(attempt.id) ||
    attempt.orderId !== order.id ||
    !validDate(attempt.createdAt) ||
    !validDate(attempt.expiresAt) ||
    attempt.expiresAt.getTime() <= attempt.createdAt.getTime() ||
    binding.priceId !== order.priceId ||
    binding.provider !== attempt.provider ||
    !nonBlank(binding.providerProductId) ||
    !nonBlank(binding.providerPriceId) ||
    !nonBlank(binding.providerLookupKey) ||
    !validDate(binding.verifiedAt)
  ) {
    throw new CheckoutInvariantError(
      'Checkout provisioning context is internally inconsistent',
    );
  }
}

export function assertProviderCheckoutSurfaceBound(
  context: CheckoutProvisioningContext,
  surface: ProviderCheckoutSurface,
): void {
  assertCheckoutProvisioningContext(context);
  const { attempt, binding, order } = context;
  let url: URL;
  try {
    url = new URL(surface.checkoutUrl);
  } catch {
    throw new CheckoutInvariantError('Checkout URL is invalid');
  }
  if (
    order.status !== 'pending' ||
    surface.orderId !== order.id ||
    surface.provider !== attempt.provider ||
    surface.provider !== binding.provider ||
    surface.environment !== binding.environment ||
    surface.providerPriceId !== binding.providerPriceId ||
    surface.amountMinor !== order.amountMinor ||
    surface.currency !== order.currency ||
    !purchaseTermsEqual(surface.purchaseTerms, order.purchaseTerms) ||
    !nonBlank(surface.providerCheckoutId) ||
    !nonBlank(surface.providerCustomerId) ||
    !validDate(surface.expiresAt) ||
    url.protocol !== 'https:' ||
    url.hostname !== 'checkout.stripe.com' ||
    url.port !== '' ||
    url.username !== '' ||
    url.password !== '' ||
    (!url.pathname.startsWith('/c/pay/') &&
      !url.pathname.startsWith('/g/pay/') &&
      !url.pathname.startsWith('/pay/')) ||
    (attempt.providerCustomerId !== null &&
      attempt.providerCustomerId !== surface.providerCustomerId) ||
    (attempt.providerCheckoutId !== null &&
      attempt.providerCheckoutId !== surface.providerCheckoutId) ||
    (attempt.checkoutUrl !== null && attempt.checkoutUrl !== surface.checkoutUrl)
  ) {
    throw new CheckoutInvariantError(
      'Provider Checkout surface drifted from the provisioning context',
    );
  }
}

export function checkoutSurfaceFromOpenAttempt(
  context: CheckoutProvisioningContext,
): ProviderCheckoutSurface {
  assertCheckoutProvisioningContext(context);
  const { attempt, binding, order } = context;
  if (
    order.status !== 'pending' ||
    attempt.status !== 'open' ||
    attempt.providerCustomerId === null ||
    attempt.providerCheckoutId === null ||
    attempt.checkoutUrl === null
  ) {
    throw new CheckoutInvariantError(
      'Checkout attempt does not contain an open Provider surface',
    );
  }
  const surface: ProviderCheckoutSurface = {
    provider: attempt.provider,
    environment: binding.environment,
    orderId: order.id,
    providerCheckoutId: attempt.providerCheckoutId,
    providerCustomerId: attempt.providerCustomerId,
    providerPriceId: binding.providerPriceId,
    checkoutUrl: attempt.checkoutUrl,
    amountMinor: order.amountMinor,
    currency: order.currency,
    purchaseTerms: order.purchaseTerms,
    expiresAt: attempt.expiresAt,
  };
  assertProviderCheckoutSurfaceBound(context, surface);
  return surface;
}
