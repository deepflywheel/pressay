import type {
  CheckoutSurfaceGatewayPort,
  CheckoutSurfaceStorePort,
  ProvisionedCheckoutSurface,
} from '../ports/checkout-surface.js';
import {
  assertCheckoutProvisioningContext,
  assertProviderCheckoutSurfaceBound,
  checkoutSurfaceFromOpenAttempt,
  CheckoutInvariantError,
  type CheckoutProvisioningContext,
} from '../core/checkout.js';

export async function provisionCheckoutSurface(input: {
  readonly context: CheckoutProvisioningContext;
  readonly now: Date;
  readonly gateway: CheckoutSurfaceGatewayPort;
  readonly store: CheckoutSurfaceStorePort;
}): Promise<ProvisionedCheckoutSurface> {
  assertCheckoutProvisioningContext(input.context);
  if (
    input.context.order.status !== 'pending' ||
    input.context.attempt.status !== 'preparing'
  ) {
    throw new CheckoutInvariantError(
      'Only a preparing Attempt on a pending Order can be provisioned',
    );
  }
  const surface = await input.gateway.provision({
    context: input.context,
    now: input.now,
  });
  assertProviderCheckoutSurfaceBound(input.context, surface);
  const attached = await input.store.attach({
    context: input.context,
    surface,
    now: input.now,
  });
  if (attached === null) {
    throw new CheckoutInvariantError(
      'Provider Checkout surface was not observed in persistence',
    );
  }
  const persistedSurface = checkoutSurfaceFromOpenAttempt(attached);
  assertProviderCheckoutSurfaceBound(input.context, persistedSurface);
  if (
    persistedSurface.providerCheckoutId !== surface.providerCheckoutId ||
    persistedSurface.providerCustomerId !== surface.providerCustomerId ||
    persistedSurface.checkoutUrl !== surface.checkoutUrl ||
    persistedSurface.expiresAt.getTime() !== surface.expiresAt.getTime()
  ) {
    throw new CheckoutInvariantError(
      'Persisted Checkout surface differs from the Provider result',
    );
  }
  return { context: attached, surface: persistedSurface };
}
