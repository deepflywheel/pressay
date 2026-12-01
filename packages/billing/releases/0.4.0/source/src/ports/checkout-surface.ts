import type {
  CheckoutProvisioningContext,
  ProviderCheckoutSurface,
} from '../core/checkout.js';

export interface CheckoutSurfaceGatewayPort {
  provision(input: {
    readonly context: CheckoutProvisioningContext;
    readonly now: Date;
  }): Promise<ProviderCheckoutSurface>;
}

export interface CheckoutSurfaceStorePort {
  attach(input: {
    readonly context: CheckoutProvisioningContext;
    readonly surface: ProviderCheckoutSurface;
    readonly now: Date;
  }): Promise<CheckoutProvisioningContext | null>;
}

export interface ProvisionedCheckoutSurface {
  readonly context: CheckoutProvisioningContext;
  readonly surface: ProviderCheckoutSurface;
}
