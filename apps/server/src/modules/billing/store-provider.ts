import {
  RevenueCatV2Provider,
  RevenueCatProvider as SharedRevenueCatProvider,
  verifyRevenueCatWebhookEnvelope,
  RevenueCatWebhookAuthenticationError,
  type RevenueCatFetchImplementation,
} from '@deepflywheel/billing/revenuecat';
import { z } from 'zod';
import { BillingError } from './model.js';
import {
  storeProduct,
  type StoreBillingConfig,
  type StoreEvent,
  type StoreProvider,
  type StoreSubscription,
} from './store-model.js';
const id = z.string().min(1).max(1500);
const instant = z.number().int().nonnegative().max(8640000000000000);
export class RevenueCatProvider implements StoreProvider {
  private readonly api: RevenueCatV2Provider;
  private readonly stripe: SharedRevenueCatProvider | null;
  constructor(
    private readonly config: StoreBillingConfig,
    fetcher?: RevenueCatFetchImplementation,
  ) {
    this.api = new RevenueCatV2Provider({
      projectId: config.projectId,
      secretApiKey: config.secretKey,
      ...(fetcher ? { fetch: fetcher } : {}),
    });
    this.stripe = config.stripePublicKey
      ? new SharedRevenueCatProvider({
          publicApiKey: config.stripePublicKey,
          integration: {
            receiptPlatform: 'stripe',
            isValidPublicApiKey: (value) => value.startsWith('strp_'),
            isValidCanonicalAppUserId: (value) => z.string().uuid().safeParse(value).success,
          },
          ...(fetcher ? { fetch: fetcher } : {}),
        })
      : null;
  }
  event(body: Buffer, authorization: string, signature: string): StoreEvent {
    let envelope;
    try {
      envelope = verifyRevenueCatWebhookEnvelope(
        { rawBody: body, authorization, signature },
        {
          authorization: this.config.webhookAuthorization,
          signingSecret: this.config.webhookSigningSecret,
        },
      );
    } catch (error) {
      throw new BillingError(
        error instanceof RevenueCatWebhookAuthenticationError ? 'forbidden' : 'invalid_request',
      );
    }
    if (body.length > 262144) throw new BillingError('invalid_request');
    const parsed = z
      .object({
        id,
        type: id,
        event_timestamp_ms: instant,
        app_id: id.nullish(),
        store: id.nullish(),
        environment: z.enum(['SANDBOX', 'PRODUCTION']).nullish(),
        app_user_id: id.nullish(),
        original_app_user_id: id.nullish(),
        transferred_from: z.array(id).optional(),
        transferred_to: z.array(id).optional(),
      })
      .parse(envelope.event);
    if (
      parsed.app_id &&
      ![this.config.appleAppId, this.config.googleAppId].includes(parsed.app_id) &&
      parsed.store !== 'STRIPE' &&
      parsed.type !== 'TEST'
    )
      throw new BillingError('invalid_request');
    const known = [
      'INITIAL_PURCHASE',
      'RENEWAL',
      'CANCELLATION',
      'UNCANCELLATION',
      'EXPIRATION',
      'BILLING_ISSUE',
      'PRODUCT_CHANGE',
      'SUBSCRIPTION_PAUSED',
      'SUBSCRIPTION_EXTENDED',
      'TRANSFER',
      'REFUND_REVERSED',
    ];
    return {
      id: parsed.id,
      type: parsed.type,
      appId: parsed.app_id ?? null,
      environment: parsed.environment
        ? parsed.environment === 'SANDBOX'
          ? 'sandbox'
          : 'live'
        : null,
      appUserIds: [
        ...new Set(
          [
            parsed.app_user_id,
            parsed.original_app_user_id,
            ...(parsed.transferred_from ?? []),
            ...(parsed.transferred_to ?? []),
          ].filter((v): v is string => Boolean(v)),
        ),
      ],
      createdAt: new Date(parsed.event_timestamp_ms),
      ignored: parsed.store === 'STRIPE' || !known.includes(parsed.type),
    };
  }
  async subscriptions(
    appUserId: string,
    environment: 'sandbox' | 'live',
  ): Promise<StoreSubscription[]> {
    const rows = await this.api.listSubscriptions(
      appUserId,
      environment === 'live' ? 'production' : 'sandbox',
    );
    const result: StoreSubscription[] = [];
    for (const row of rows) {
      if (row.store === 'stripe') continue;
      const store =
        row.store === 'app_store' ? 'apple' : row.store === 'play_store' ? 'google_play' : null;
      if (
        !store ||
        row.customer_id !== appUserId ||
        row.environment !== (environment === 'live' ? 'production' : 'sandbox') ||
        row.ownership !== 'purchased' ||
        !row.product_id
      )
        throw new BillingError('upstream_unavailable');
      const product = await this.api.getProduct(row.product_id);
      const appId = store === 'apple' ? this.config.appleAppId : this.config.googleAppId;
      if (
        product.type !== 'subscription' ||
        product.app_id !== appId ||
        product.subscription?.trial_duration
      )
        throw new BillingError('upstream_unavailable');
      const catalog = storeProduct(store, product.store_identifier);
      const raw = await this.api.listTransactions(row.id);
      const transactions = raw
        .map((t) => {
          const item = storeProduct(store, t.product_store_identifier);
          const paid =
            t.revenue_in_local_currency?.gross !== 0 &&
            !(row.pending_payment && t.purchased_at >= row.current_period_starts_at);
          if (
            t.expiration_date == null ||
            t.expiration_date < t.purchased_at ||
            (t.expiration_date === t.purchased_at && paid)
          )
            throw new BillingError('upstream_unavailable');
          return {
            id: t.id,
            ...item,
            purchasedAt: new Date(t.purchased_at),
            expiresAt: new Date(t.expiration_date),
            effectiveExpiresAt: new Date(t.effective_expiration_date ?? t.expiration_date),
            paid,
          };
        })
        .sort(
          (a, b) => a.purchasedAt.getTime() - b.purchasedAt.getTime() || a.id.localeCompare(b.id),
        );
      const states: Record<string, StoreSubscription['state']> = {
        active: 'active',
        expired: 'expired',
        in_grace_period: 'grace',
        in_billing_retry: store === 'google_play' ? 'on_hold' : 'billing_retry',
        paused: 'paused',
        incomplete: 'pending',
        trialing: 'pending',
      };
      if (!states[row.status]) throw new BillingError('upstream_unavailable');
      const pending = row.pending_changes?.product
        ? storeProduct(store, row.pending_changes.product.store_identifier)
        : null;
      result.push({
        id: row.id,
        originalId: transactions[0]?.id ?? String(row.store_subscription_identifier),
        appId,
        store,
        environment,
        appUserId,
        originalAppUserId: row.original_customer_id,
        ...catalog,
        state: row.pending_payment && row.status === 'active' ? 'pending' : states[row.status]!,
        // Apple will establish a new subscription for product replacement; the previously ended subscription will retain will_change_product, no longer representing a renewal relationship.
        autoRenews:
          !(store === 'apple' && row.status === 'expired') &&
          ['will_renew', 'will_change_product', 'has_already_renewed'].includes(
            row.auto_renewal_status,
          ),
        startsAt: new Date(row.current_period_starts_at),
        endsAt: row.current_period_ends_at == null ? null : new Date(row.current_period_ends_at),
        accessExpiresAt: row.gives_access && row.ends_at != null ? new Date(row.ends_at) : null,
        pendingProductId: pending?.productId ?? null,
        pendingBasePlanId: pending?.basePlanId ?? null,
        transactions: row.status === 'trialing' ? [] : transactions,
      });
    }
    return result;
  }
  async importStripe(appUserId: string, subscriptionId: string): Promise<void> {
    if (!this.stripe) throw new BillingError('upstream_unavailable');
    await this.stripe.importReceipt({
      appUserId,
      fetchToken: subscriptionId,
      presentedOfferingIdentifier: 'default',
    });
  }
}
