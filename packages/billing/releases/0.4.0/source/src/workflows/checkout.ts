import {
  assertCheckoutProvisioningContext,
  checkoutSurfaceFromOpenAttempt,
  CheckoutInvariantError,
  purchaseTermsEqual,
  type ProviderCheckoutSurface,
} from '../core/checkout.js';
import type {
  CheckoutCatalogPort,
  CheckoutCreationSeed,
  CheckoutCustomerPort,
  CheckoutPreparationPort,
  CheckoutRecoveryPort,
  CreateCheckoutCommand,
  ExpiredCheckoutReconciliationPort,
  PreparedCheckout,
} from '../ports/checkout.js';
import type {
  CheckoutSurfaceGatewayPort,
  CheckoutSurfaceStorePort,
} from '../ports/checkout-surface.js';
import { provisionCheckoutSurface } from './checkout-surface.js';

export type CreateCheckoutFailure<ConflictCode> =
  | { readonly kind: 'request_conflict' }
  | { readonly kind: 'offer_unavailable' }
  | { readonly kind: 'unavailable' }
  | { readonly kind: 'conflict'; readonly code: ConflictCode };

export interface CreatedCheckout<ProductProjection> {
  readonly kind: 'ready';
  readonly created: boolean;
  readonly checkout: PreparedCheckout<ProductProjection>;
  readonly surface: ProviderCheckoutSurface | null;
}

export type CreateCheckoutResult<ProductProjection, ConflictCode> =
  | CreatedCheckout<ProductProjection>
  | CreateCheckoutFailure<ConflictCode>;

function assertPreparedCheckout<ProductProjection>(input: {
  readonly command: CreateCheckoutCommand;
  readonly selection: Awaited<
    ReturnType<CheckoutCatalogPort<unknown>['select']>
  >;
  readonly customerId: string;
  readonly checkout: PreparedCheckout<ProductProjection>;
}): void {
  const selection = input.selection;
  if (selection === null) {
    throw new CheckoutInvariantError('Checkout Catalog selection is missing');
  }
  const { context } = input.checkout;
  assertCheckoutProvisioningContext(context);
  const { attempt, binding, order } = context;
  if (
    order.requestId !== input.command.requestId ||
    order.userId !== input.command.userId ||
    order.productId !== selection.productId ||
    order.priceId !== selection.priceId ||
    order.amountMinor !== selection.amountMinor ||
    order.currency !== selection.currency ||
    !purchaseTermsEqual(order.purchaseTerms, selection.purchaseTerms) ||
    order.termsVersion !== input.command.termsVersion ||
    order.refundPolicyVersion !== input.command.refundPolicyVersion ||
    binding.priceId !== selection.binding.priceId ||
    binding.providerProductId !== selection.binding.providerProductId ||
    binding.providerPriceId !== selection.binding.providerPriceId ||
    binding.providerLookupKey !== selection.binding.providerLookupKey ||
    binding.environment !== selection.binding.environment ||
    attempt.providerCustomerId !== input.customerId
  ) {
    throw new CheckoutInvariantError(
      'Prepared Checkout drifted from the command or Catalog selection',
    );
  }
}

function assertRecoveredCheckout<ProductProjection>(input: {
  readonly command: CreateCheckoutCommand;
  readonly checkout: PreparedCheckout<ProductProjection>;
}): void {
  const { order } = input.checkout.context;
  assertCheckoutProvisioningContext(input.checkout.context);
  if (
    order.requestId !== input.command.requestId ||
    order.userId !== input.command.userId ||
    order.priceId !== input.command.priceId ||
    order.termsVersion !== input.command.termsVersion ||
    order.refundPolicyVersion !== input.command.refundPolicyVersion
  ) {
    throw new CheckoutInvariantError(
      'Recovered Checkout drifted from the command',
    );
  }
}

function assertCreationSeed<ProductProjection>(input: {
  readonly seed: CheckoutCreationSeed;
  readonly checkout: PreparedCheckout<ProductProjection>;
}): void {
  const { attempt, order } = input.checkout.context;
  if (
    order.id !== input.seed.orderId ||
    order.orderNumber !== input.seed.orderNumber ||
    order.createdAt.getTime() !== input.seed.now.getTime() ||
    order.expiresAt.getTime() !== input.seed.expiresAt.getTime() ||
    attempt.id !== input.seed.attemptId ||
    attempt.createdAt.getTime() !== input.seed.now.getTime() ||
    attempt.expiresAt.getTime() !== input.seed.expiresAt.getTime()
  ) {
    throw new CheckoutInvariantError(
      'Created Checkout drifted from its creation seed',
    );
  }
}

async function readyCheckout<ProductProjection>(input: {
  readonly checkout: PreparedCheckout<ProductProjection>;
  readonly created: boolean;
  readonly now: Date;
  readonly gateway: CheckoutSurfaceGatewayPort;
  readonly surfaceStore: CheckoutSurfaceStorePort;
}): Promise<CreatedCheckout<ProductProjection>> {
  let checkout = input.checkout;
  const { context } = checkout;
  let surface: ProviderCheckoutSurface | null = null;
  if (context.order.status === 'pending') {
    if (context.attempt.status === 'preparing') {
      const provisioned = await provisionCheckoutSurface({
        context,
        now: input.now,
        gateway: input.gateway,
        store: input.surfaceStore,
      });
      checkout = {
        ...checkout,
        context: provisioned.context,
      };
      surface = provisioned.surface;
    } else if (context.attempt.status === 'open') {
      surface = checkoutSurfaceFromOpenAttempt(context);
    }
  }
  return {
    kind: 'ready',
    created: input.created,
    checkout,
    surface,
  };
}

export async function createCheckout<
  ProductPolicy,
  ProductCustomer,
  ProductProjection,
  ConflictCode,
>(input: {
  readonly command: CreateCheckoutCommand;
  readonly requiredTermsVersion: string;
  readonly requiredRefundPolicyVersion: string;
  readonly now: Date;
  readonly createSeed: (now: Date) => CheckoutCreationSeed;
  readonly catalog: CheckoutCatalogPort<ProductPolicy>;
  readonly recovery?: CheckoutRecoveryPort<ProductProjection, ConflictCode>;
  readonly customer: CheckoutCustomerPort<ProductCustomer>;
  readonly preparation: CheckoutPreparationPort<
    ProductPolicy,
    ProductCustomer,
    ProductProjection,
    ConflictCode
  >;
  readonly expired?: ExpiredCheckoutReconciliationPort<ProductProjection>;
  readonly gateway: CheckoutSurfaceGatewayPort;
  readonly surfaceStore: CheckoutSurfaceStorePort;
}): Promise<CreateCheckoutResult<ProductProjection, ConflictCode>> {
  if (
    !input.command.termsAccepted ||
    input.command.termsVersion !== input.requiredTermsVersion ||
    input.command.refundPolicyVersion !== input.requiredRefundPolicyVersion
  ) {
    return { kind: 'request_conflict' };
  }
  if (input.recovery !== undefined) {
    let recovered = await input.recovery.recover({
      command: input.command,
      now: input.now,
    });
    if (recovered.kind === 'existing' || recovered.kind === 'expired') {
      assertRecoveredCheckout({
        command: input.command,
        checkout: recovered.checkout,
      });
    }
    if (recovered.kind === 'expired' && input.expired !== undefined) {
      await input.expired.reconcile({
        checkout: recovered.checkout,
        now: input.now,
      });
      recovered = await input.recovery.recover({
        command: input.command,
        now: input.now,
      });
      if (recovered.kind === 'existing' || recovered.kind === 'expired') {
        assertRecoveredCheckout({
          command: input.command,
          checkout: recovered.checkout,
        });
      }
    }
    if (recovered.kind === 'conflict') {
      return { kind: 'conflict', code: recovered.code };
    }
    if (recovered.kind === 'unavailable' || recovered.kind === 'expired') {
      return { kind: 'unavailable' };
    }
    if (recovered.kind === 'existing') {
      return readyCheckout({
        checkout: recovered.checkout,
        created: false,
        now: input.now,
        gateway: input.gateway,
        surfaceStore: input.surfaceStore,
      });
    }
  }
  const selection = await input.catalog.select({
    command: input.command,
    now: input.now,
  });
  if (selection === null) return { kind: 'offer_unavailable' };
  if (
    selection.priceId !== input.command.priceId ||
    selection.binding.priceId !== selection.priceId ||
    !Number.isSafeInteger(selection.amountMinor) ||
    selection.amountMinor <= 0
  ) {
    throw new CheckoutInvariantError('Checkout Catalog selection is invalid');
  }
  const customer = await input.customer.ensure({
    userId: input.command.userId,
    now: input.now,
  });
  if (
    customer.userId !== input.command.userId ||
    customer.provider !== selection.binding.provider ||
    customer.environment !== selection.binding.environment ||
    customer.providerCustomerId.trim() === ''
  ) {
    throw new CheckoutInvariantError('Checkout Customer binding is invalid');
  }
  const seed = input.createSeed(input.now);
  let prepared = await input.preparation.prepare({
    command: input.command,
    selection,
    customer,
    seed,
  });
  if (
    prepared.kind === 'created' ||
    prepared.kind === 'existing' ||
    prepared.kind === 'expired'
  ) {
    assertPreparedCheckout({
      command: input.command,
      selection,
      customerId: customer.providerCustomerId,
      checkout: prepared.checkout,
    });
    if (prepared.kind === 'created') {
      assertCreationSeed({ seed, checkout: prepared.checkout });
    }
  }
  if (prepared.kind === 'expired' && input.expired !== undefined) {
    await input.expired.reconcile({
      checkout: prepared.checkout,
      now: input.now,
    });
    prepared = await input.preparation.prepare({
      command: input.command,
      selection,
      customer,
      seed,
    });
    if (
      prepared.kind === 'created' ||
      prepared.kind === 'existing' ||
      prepared.kind === 'expired'
    ) {
      assertPreparedCheckout({
        command: input.command,
        selection,
        customerId: customer.providerCustomerId,
        checkout: prepared.checkout,
      });
      if (prepared.kind === 'created') {
        assertCreationSeed({ seed, checkout: prepared.checkout });
      }
    }
  }
  if (prepared.kind === 'conflict') {
    return { kind: 'conflict', code: prepared.code };
  }
  if (prepared.kind === 'unavailable' || prepared.kind === 'expired') {
    return { kind: 'unavailable' };
  }
  return readyCheckout({
    checkout: prepared.checkout,
    created: prepared.kind === 'created',
    now: input.now,
    gateway: input.gateway,
    surfaceStore: input.surfaceStore,
  });
}
