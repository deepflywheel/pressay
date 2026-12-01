import type {
  BillingCurrency,
  CheckoutProvisioningContext,
  ProviderPriceBinding,
  PurchaseTerms,
} from '../core/checkout.js';

export interface CreateCheckoutCommand {
  readonly userId: string;
  readonly requestId: string;
  readonly priceId: string;
  readonly termsVersion: string;
  readonly refundPolicyVersion: string;
  readonly termsAccepted: boolean;
}

export interface CheckoutCatalogSelection<ProductPolicy> {
  readonly productId: string;
  readonly priceId: string;
  readonly amountMinor: number;
  readonly currency: BillingCurrency;
  readonly purchaseTerms: PurchaseTerms;
  readonly binding: ProviderPriceBinding;
  readonly productPolicy: ProductPolicy;
}

export interface CheckoutCustomerBinding<ProductCustomer = null> {
  readonly userId: string;
  readonly provider: 'stripe';
  readonly providerCustomerId: string;
  readonly environment: 'sandbox' | 'live';
  readonly productCustomer: ProductCustomer;
}

export interface CheckoutCreationSeed {
  readonly orderId: string;
  readonly orderNumber: string;
  readonly attemptId: string;
  readonly now: Date;
  readonly expiresAt: Date;
}

export interface PreparedCheckout<ProductProjection> {
  readonly context: CheckoutProvisioningContext;
  readonly productProjection: ProductProjection;
}

export type CheckoutPreparationResult<ProductProjection, ConflictCode> =
  | {
      readonly kind: 'created' | 'existing';
      readonly checkout: PreparedCheckout<ProductProjection>;
    }
  | {
      readonly kind: 'expired';
      readonly checkout: PreparedCheckout<ProductProjection>;
    }
  | { readonly kind: 'unavailable' }
  | { readonly kind: 'conflict'; readonly code: ConflictCode };

export type CheckoutRecoveryResult<ProductProjection, ConflictCode> =
  | {
      readonly kind: 'existing' | 'expired';
      readonly checkout: PreparedCheckout<ProductProjection>;
    }
  | { readonly kind: 'none' }
  | { readonly kind: 'unavailable' }
  | { readonly kind: 'conflict'; readonly code: ConflictCode };

export interface CheckoutCatalogPort<ProductPolicy> {
  select(input: {
    readonly command: CreateCheckoutCommand;
    readonly now: Date;
  }): Promise<CheckoutCatalogSelection<ProductPolicy> | null>;
}

export interface CheckoutCustomerPort<ProductCustomer = null> {
  ensure(input: {
    readonly userId: string;
    readonly now: Date;
  }): Promise<CheckoutCustomerBinding<ProductCustomer>>;
}

export interface CheckoutRecoveryPort<ProductProjection, ConflictCode> {
  recover(input: {
    readonly command: CreateCheckoutCommand;
    readonly now: Date;
  }): Promise<CheckoutRecoveryResult<ProductProjection, ConflictCode>>;
}

export interface CheckoutPreparationPort<
  ProductPolicy,
  ProductCustomer,
  ProductProjection,
  ConflictCode,
> {
  prepare(input: {
    readonly command: CreateCheckoutCommand;
    readonly selection: CheckoutCatalogSelection<ProductPolicy>;
    readonly customer: CheckoutCustomerBinding<ProductCustomer>;
    readonly seed: CheckoutCreationSeed;
  }): Promise<CheckoutPreparationResult<ProductProjection, ConflictCode>>;
}

export interface ExpiredCheckoutReconciliationPort<ProductProjection> {
  reconcile(input: {
    readonly checkout: PreparedCheckout<ProductProjection>;
    readonly now: Date;
  }): Promise<void>;
}
