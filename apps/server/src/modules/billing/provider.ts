import Stripe from 'stripe';
import {
  StripeBillingAdapter,
  STRIPE_API_VERSION,
  type StripeBillingIntegrationPolicy,
  type StripeInvoiceSnapshot,
  type StripeRefundSnapshot,
  type StripeDisputeSnapshot,
  type StripeChargeSnapshot,
  type StripePaymentIntentSnapshot,
  type StripeBalanceTransactionSnapshot,
} from '@deepflywheel/billing/stripe';
import type { BillingOffer } from '@pressay/contracts';
import {
  BillingError,
  STRIPE_TAX_CODE,
  offerById,
  type BillingConfig,
  type AccountRow,
  type OrderRow,
  type AttemptRow,
  type CommandRow,
  type SubscriptionRow,
  urlLocale,
} from './model.js';

export class ForeignBillingObject extends Error {}
export interface CatalogBinding {
  productId: string;
  priceId: string;
  taxCode: string;
}
export interface ProviderCheckout {
  id: string;
  url: string | null;
  status: string;
  customerId: string;
  subscriptionId: string | null;
  expiresAt: Date;
  accountId: string;
  orderId: string;
}
export interface ProviderSubscription {
  id: string;
  customerId: string;
  status: string;
  itemId: string;
  priceId: string;
  periodStart: Date;
  periodEnd: Date;
  cancelAtPeriodEnd: boolean;
  scheduleId: string | null;
  accountId: string;
  initialOrderId: string;
  paymentMethodTypes?: readonly string[] | null;
}
export interface ProviderEvent {
  id: string;
  type: string;
  objectType:
    | 'checkout'
    | 'invoice'
    | 'subscription'
    | 'schedule'
    | 'refund'
    | 'dispute'
    | 'unknown';
  objectId: string | null;
  createdAt: Date;
}
export interface ProviderPayment {
  invoice: StripeInvoiceSnapshot;
  intent: StripePaymentIntentSnapshot;
  charge: StripeChargeSnapshot;
  balance: StripeBalanceTransactionSnapshot | null;
}
export interface BillingProvider {
  assertAccount(): Promise<void>;
  catalog(offer: BillingOffer): Promise<CatalogBinding>;
  customer(account: AccountRow, email: string): Promise<string>;
  checkout(account: AccountRow, order: OrderRow, attempt: AttemptRow): Promise<ProviderCheckout>;
  lookupCheckout(account: AccountRow, order: OrderRow): Promise<ProviderCheckout | null>;
  readCheckout(id: string): Promise<ProviderCheckout>;
  expireCheckout(id: string): Promise<ProviderCheckout>;
  subscription(id: string): Promise<ProviderSubscription>;
  configureSubscriptionPayments(
    subscription: ProviderSubscription,
    offer: BillingOffer,
  ): Promise<void>;
  invoice(id: string): Promise<StripeInvoiceSnapshot>;
  payment(invoice: StripeInvoiceSnapshot): Promise<ProviderPayment | null>;
  invoices(id: string): Promise<readonly StripeInvoiceSnapshot[]>;
  change(subscription: SubscriptionRow, command: CommandRow): Promise<ProviderSubscription>;
  cancel(id: string): Promise<ProviderSubscription>;
  portal(customerId: string, locale: string): Promise<string>;
  event(raw: Buffer, signature: string): ProviderEvent;
  refund(id: string): Promise<StripeRefundSnapshot>;
  dispute(id: string): Promise<StripeDisputeSnapshot>;
  scan(cursor: string | null): Promise<{ events: readonly ProviderEvent[]; cursor: string | null }>;
}
const idOf = (value: string | { id: string } | null): string | null =>
  typeof value === 'string' ? value : (value?.id ?? null);
const record = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
const objectType = (value: string): ProviderEvent['objectType'] =>
  value.startsWith('checkout.session.')
    ? 'checkout'
    : value.startsWith('invoice.')
      ? 'invoice'
      : value.startsWith('customer.subscription.')
        ? 'subscription'
        : value.startsWith('subscription_schedule.')
          ? 'schedule'
          : value.startsWith('refund.')
            ? 'refund'
            : value.startsWith('charge.dispute.')
              ? 'dispute'
              : 'unknown';

/** Product policy only. SDK I/O stays behind this port; financial normalization reuses the company adapter. */
export class PressayStripeProvider implements BillingProvider {
  private readonly sdk: Stripe;
  private readonly shared: StripeBillingAdapter<'unused_one_time'>;
  constructor(
    private readonly config: BillingConfig,
    dependencies: { httpClient?: Stripe.HttpClient } = {},
  ) {
    const payment = {
      paymentMethodTypes: ['card', ...(config.alipayRecurringEnabled ? ['alipay'] : [])] as (
        | 'card'
        | 'alipay'
      )[],
      paymentMethodOptions: null,
    };
    const integration: StripeBillingIntegrationPolicy<'unused_one_time'> = {
      developmentMetadata: { marker: 'pressay', binding: 'pressay_pro' },
      idempotencyNamespace: 'pressay',
      checkout: {
        paymentKind: 'unused_one_time',
        billingAddressCollection: 'required',
        automaticTaxEnabled: {
          test: config.automaticTaxEnabled,
          live: config.automaticTaxEnabled,
        },
        adaptivePricingEnabled: false,
        allowPromotionCodes: false,
        subscription: payment,
        payment: { ...payment, invoiceCreationEnabled: false },
      },
      developmentCatalog: {
        billingScheme: 'per_unit',
        taxBehavior: 'unspecified',
        subscriptionRecurring: {
          interval: 'month',
          intervalCount: 1,
          usageType: 'licensed',
        },
      },
      developmentPortal: {
        displayName: 'Pressay',
        capabilities: {
          customerUpdate: { enabled: false, allowedUpdates: [] },
          invoiceHistoryEnabled: true,
          paymentMethodUpdateEnabled: true,
          subscriptionCancel: {
            enabled: true,
            mode: 'at_period_end',
            prorationBehavior: 'none',
          },
          subscriptionUpdate: { enabled: false, allowedUpdates: [] },
        },
      },
    };
    this.shared = new StripeBillingAdapter(
      {
        secretKey: config.secretKey,
        webhookSecret: config.webhookSecret,
        mode: config.environment === 'live' ? 'live' : 'test',
        integration,
      },
      dependencies,
    );
    this.sdk = new Stripe(config.secretKey, {
      apiVersion: STRIPE_API_VERSION,
      maxNetworkRetries: 2,
      timeout: 20_000,
      ...dependencies,
    });
  }
  private checkMode(live: boolean): void {
    if (live !== (this.config.environment === 'live'))
      throw new BillingError('upstream_unavailable');
  }
  // Account identity is required for all operations. A pause on new charges
  // must not block webhook intake, historical reconciliation or cancellation.
  async assertAccount(requireCharges = false): Promise<void> {
    const account = await this.shared.getAccount();
    if (account.id !== this.config.accountId || (requireCharges && !account.chargesEnabled))
      throw new BillingError('upstream_unavailable');
    this.checkMode(account.livemode);
  }
  private metadata(account: AccountRow, order?: OrderRow): Stripe.MetadataParam {
    return {
      product: 'pressay',
      realm: 'global',
      environment: this.config.environment,
      billing_account_id: account.id,
      ...(order ? { initial_order_id: order.id, offer_id: order.offer_id } : {}),
    };
  }
  private checkMetadata(metadata: Stripe.Metadata): {
    accountId: string;
    orderId: string;
  } {
    if (metadata['product'] !== 'pressay') throw new ForeignBillingObject();
    if (
      metadata['realm'] !== 'global' ||
      metadata['environment'] !== this.config.environment ||
      !metadata['billing_account_id']
    )
      throw new BillingError('upstream_unavailable');
    return {
      accountId: metadata['billing_account_id'],
      orderId: metadata['initial_order_id'] ?? '',
    };
  }
  private async paymentConfiguration(requireAlipay = false): Promise<void> {
    const config = await this.sdk.paymentMethodConfigurations.retrieve(
      requireAlipay
        ? this.config.monthlyPaymentMethodConfigurationId
        : this.config.paymentMethodConfigurationId,
    );
    this.checkMode(config.livemode);
    if (!config.active) throw new BillingError('upstream_unavailable');
    if (
      requireAlipay &&
      (!config.alipay?.available || config.alipay.display_preference.value !== 'on')
    )
      throw new BillingError('upstream_unavailable');
    for (const [name, raw] of Object.entries(config)) {
      const method = record(raw);
      if (typeof method['available'] !== 'boolean') continue;
      const preference = record(method['display_preference']);
      const enabled = method['available'] === true && preference['value'] === 'on';
      if (enabled && name !== 'card' && !(name === 'alipay' && requireAlipay))
        throw new BillingError('upstream_unavailable');
      if (name === 'card' && !enabled) throw new BillingError('upstream_unavailable');
    }
  }
  async catalog(offer: BillingOffer): Promise<CatalogBinding> {
    await this.assertAccount(true);
    await this.paymentConfiguration(
      offer.interval === 'month' && this.config.alipayRecurringEnabled,
    );
    const prices = await this.shared.getActivePricesByLookupKey(offer.id);
    if (prices.length !== 1) throw new BillingError('upstream_unavailable');
    const price = prices[0]!;
    const product = await this.shared.getProduct(price.productId);
    if (
      !product.active ||
      product.statementDescriptor !== 'PRESSAY' ||
      product.taxCodeId !== STRIPE_TAX_CODE ||
      price.currency !== 'usd' ||
      price.unitAmount !== offer.amountMinor ||
      price.type !== 'recurring' ||
      price.taxBehavior !== (offer.taxInclusive ? 'inclusive' : 'unspecified') ||
      price.billingScheme !== 'per_unit' ||
      price.recurring?.interval !== offer.interval ||
      price.recurring.intervalCount !== 1 ||
      price.recurring.usageType !== 'licensed' ||
      price.hasCustomUnitAmount ||
      price.hasTiers ||
      price.hasTransformQuantity
    )
      throw new BillingError('upstream_unavailable');
    const taxSettings = await this.shared.getTaxSettings();
    this.checkMode(taxSettings.livemode);
    if (
      taxSettings.defaultTaxBehavior !== 'inferred_by_currency' ||
      (this.config.automaticTaxEnabled && taxSettings.status !== 'active')
    )
      throw new BillingError('upstream_unavailable');
    return {
      productId: product.id,
      priceId: price.id,
      taxCode: product.taxCodeId,
    };
  }
  async customer(account: AccountRow, email: string): Promise<string> {
    if (account.provider_customer_id) {
      const customer = await this.sdk.customers.retrieve(account.provider_customer_id);
      if (customer.deleted) throw new BillingError('upstream_unavailable');
      this.checkMode(customer.livemode);
      if (this.checkMetadata(customer.metadata).accountId !== account.id)
        throw new BillingError('upstream_unavailable');
      return customer.id;
    }
    // Stable metadata lookup also recovers after Stripe's idempotency retention has elapsed.
    const matches: Stripe.Customer[] = [];
    for await (const value of this.sdk.customers.list({ limit: 100 })) {
      if (value.metadata['billing_account_id'] === account.id) matches.push(value);
    }
    if (matches.length > 1) throw new BillingError('upstream_unavailable');
    const customer =
      matches[0] ??
      (await this.sdk.customers.create(
        { email, metadata: this.metadata(account) },
        {
          idempotencyKey: `pressay:${this.config.environment}:${account.id}:customer`,
        },
      ));
    this.checkMode(customer.livemode);
    if (this.checkMetadata(customer.metadata).accountId !== account.id)
      throw new BillingError('upstream_unavailable');
    return customer.id;
  }
  private mapCheckout(session: Stripe.Checkout.Session): ProviderCheckout {
    this.checkMode(session.livemode);
    const meta = this.checkMetadata(session.metadata ?? {});
    const customerId = idOf(session.customer);
    if (!customerId || session.mode !== 'subscription' || !meta.orderId)
      throw new BillingError('upstream_unavailable');
    if (session.url) {
      const url = new URL(session.url);
      if (
        url.protocol !== 'https:' ||
        url.hostname !== 'checkout.stripe.com' ||
        url.port ||
        url.username ||
        url.password
      )
        throw new BillingError('upstream_unavailable');
    }
    return {
      id: session.id,
      url: session.url,
      status: session.status ?? 'open',
      customerId,
      subscriptionId: idOf(session.subscription),
      expiresAt: new Date(session.expires_at * 1000),
      ...meta,
    };
  }
  async checkout(
    account: AccountRow,
    order: OrderRow,
    attempt: AttemptRow,
  ): Promise<ProviderCheckout> {
    await this.assertAccount(true);
    await this.paymentConfiguration(
      order.interval === 'month' && this.config.alipayRecurringEnabled,
    );
    if (!account.provider_customer_id) throw new BillingError('upstream_unavailable');
    if (attempt.provider_checkout_id) return this.readCheckout(attempt.provider_checkout_id);
    const recovered = await this.lookupCheckout(account, order);
    if (recovered) return recovered;
    if (attempt.expires_at.getTime() - Date.now() < 30 * 60_000)
      throw new BillingError('upstream_unavailable');
    const locale = urlLocale(order.acceptance_locale);
    const session = await this.sdk.checkout.sessions.create(
      {
        mode: 'subscription',
        customer: account.provider_customer_id,
        line_items: [{ price: order.provider_price_id, quantity: 1 }],
        metadata: this.metadata(account, order),
        subscription_data: { metadata: this.metadata(account, order) },
        payment_method_configuration:
          order.interval === 'month' && this.config.alipayRecurringEnabled
            ? this.config.monthlyPaymentMethodConfigurationId
            : this.config.paymentMethodConfigurationId,
        excluded_payment_method_types:
          order.interval === 'year' || !this.config.alipayRecurringEnabled ? ['alipay'] : [],
        wallet_options: { link: { display: 'never' } },
        billing_address_collection: 'required',
        customer_update: { address: 'auto' },
        automatic_tax: { enabled: this.config.automaticTaxEnabled },
        adaptive_pricing: { enabled: false },
        allow_promotion_codes: false,
        expires_at: Math.floor(attempt.expires_at.getTime() / 1000),
        success_url: `${this.config.websiteOrigin}/${locale}/billing/return/?orderId=${order.id}`,
        cancel_url: `${this.config.websiteOrigin}/${locale}/billing/return/?orderId=${order.id}`,
        locale:
          order.acceptance_locale === 'zh-TW'
            ? 'zh-TW'
            : order.acceptance_locale === 'zh-CN'
              ? 'zh'
              : 'en',
      },
      { idempotencyKey: attempt.provider_idempotency_key },
    );
    const result = this.mapCheckout(session);
    this.checkCheckoutAmount(session, order);
    return result;
  }
  private checkCheckoutAmount(session: Stripe.Checkout.Session, order: OrderRow): void {
    const amount = Number(order.amount_minor);
    if (
      session.amount_subtotal !== amount ||
      session.currency !== 'usd' ||
      (session.total_details?.amount_discount ?? 0) !== 0 ||
      (session.amount_total !== null &&
        (offerById(order.offer_id).taxInclusive
          ? session.amount_total !== amount
          : session.amount_total < amount))
    )
      throw new BillingError('upstream_unavailable');
  }
  async lookupCheckout(account: AccountRow, order: OrderRow): Promise<ProviderCheckout | null> {
    if (!account.provider_customer_id) return null;
    const matches: Stripe.Checkout.Session[] = [];
    for await (const value of this.sdk.checkout.sessions.list({
      customer: account.provider_customer_id,
      limit: 100,
    })) {
      if (value.metadata?.['initial_order_id'] === order.id) matches.push(value);
    }
    if (matches.length > 1) throw new BillingError('upstream_unavailable');
    const found = matches[0];
    if (!found) return null;
    this.checkCheckoutAmount(found, order);
    return this.mapCheckout(found);
  }
  async readCheckout(id: string): Promise<ProviderCheckout> {
    return this.mapCheckout(await this.sdk.checkout.sessions.retrieve(id));
  }
  async expireCheckout(id: string): Promise<ProviderCheckout> {
    const current = await this.readCheckout(id);
    if (current.status !== 'open') return current;
    return this.mapCheckout(await this.sdk.checkout.sessions.expire(id));
  }
  async subscription(id: string): Promise<ProviderSubscription> {
    const value = await this.sdk.subscriptions.retrieve(id);
    this.checkMode(value.livemode);
    const meta = this.checkMetadata(value.metadata);
    if (value.items.has_more || value.items.data.length !== 1 || !meta.orderId)
      throw new BillingError('upstream_unavailable');
    const item = value.items.data[0]!;
    if (
      item.quantity !== 1 ||
      value.currency !== 'usd' ||
      value.collection_method !== 'charge_automatically'
    )
      throw new BillingError('upstream_unavailable');
    return {
      id: value.id,
      customerId: idOf(value.customer)!,
      status: value.status === 'canceled' ? 'cancelled' : value.status,
      itemId: item.id,
      priceId: item.price.id,
      periodStart: new Date(item.current_period_start * 1000),
      periodEnd: new Date(item.current_period_end * 1000),
      cancelAtPeriodEnd:
        value.cancel_at_period_end ||
        (value.cancel_at !== null && value.cancel_at <= item.current_period_end),
      scheduleId: idOf(value.schedule),
      paymentMethodTypes: value.payment_settings?.payment_method_types ?? null,
      accountId: meta.accountId,
      initialOrderId: meta.orderId,
    };
  }
  async configureSubscriptionPayments(
    subscription: ProviderSubscription,
    offer: BillingOffer,
  ): Promise<void> {
    if (!['cancelled', 'incomplete_expired'].includes(subscription.status))
      await this.restrictSubscriptionPayments(subscription, offer);
    await this.releaseUnusedAlipay(subscription.customerId);
  }
  private async restrictSubscriptionPayments(
    subscription: ProviderSubscription,
    offer: BillingOffer,
  ): Promise<void> {
    const paymentMethodTypes: Stripe.SubscriptionUpdateParams.PaymentSettings.PaymentMethodType[] =
      offer.interval === 'month' && this.config.alipayRecurringEnabled
        ? ['card', 'alipay']
        : ['card'];
    const current = subscription.paymentMethodTypes;
    if (
      current?.length === paymentMethodTypes.length &&
      paymentMethodTypes.every((method) => current.includes(method))
    )
      return;
    // Sync cycle limits to renewal and hosting invoices to prevent the default payment method from expanding the annual deduction range.
    const updated = await this.sdk.subscriptions.update(subscription.id, {
      payment_settings: { payment_method_types: paymentMethodTypes },
    });
    this.checkMode(updated.livemode);
    const actual = updated.payment_settings?.payment_method_types;
    if (
      actual?.length !== paymentMethodTypes.length ||
      !paymentMethodTypes.every((method) => actual.includes(method))
    )
      throw new BillingError('upstream_unavailable');
  }
  /**
   * Alipay is only used for monthly auto-renewal. Once a customer no longer has a subscription that is charged via Alipay, the saved Alipay account will be removed.
   * Avoid having the Portal continue displaying or defaulting, and also prevent the annual hosting invoice from falling back to the customer's default Alipay.
   * Any unterminated subscription is still available on Alipay, payment methods that have not converged, or cases not belonging to Pressay remain unchanged.
   */
  private async releaseUnusedAlipay(customerId: string): Promise<void> {
    if (!this.config.alipayRecurringEnabled) return;
    for await (const value of this.sdk.subscriptions.list({
      customer: customerId,
      status: 'all',
      limit: 100,
    })) {
      this.checkMode(value.livemode);
      if (value.status === 'canceled' || value.status === 'incomplete_expired') continue;
      const types = value.payment_settings?.payment_method_types;
      if (value.metadata?.['product'] !== 'pressay' || !types || types.includes('alipay')) return;
    }
    for await (const method of this.sdk.customers.listPaymentMethods(customerId, {
      type: 'alipay',
      limit: 100,
    })) {
      this.checkMode(method.livemode);
      await this.sdk.paymentMethods.detach(method.id);
    }
  }
  invoice(id: string): Promise<StripeInvoiceSnapshot> {
    return this.shared.getInvoice(id);
  }
  async invoices(id: string): Promise<readonly StripeInvoiceSnapshot[]> {
    const result: StripeInvoiceSnapshot[] = [];
    for await (const invoice of this.sdk.invoices.list({
      subscription: id,
      limit: 100,
    }))
      result.push(await this.invoice(invoice.id));
    return result;
  }
  async payment(invoice: StripeInvoiceSnapshot): Promise<ProviderPayment | null> {
    if (invoice.status !== 'paid' || invoice.amountPaid <= 0) return null;
    const payments = invoice.payments.filter((value) => value.status === 'paid');
    if (payments.length !== 1 || !payments[0]?.paymentIntentId)
      throw new BillingError('upstream_unavailable');
    const intent = await this.shared.getPaymentIntent(payments[0].paymentIntentId);
    if (!intent.latestChargeId || intent.status !== 'succeeded') return null;
    const charge = await this.shared.getCharge(intent.latestChargeId);
    if (
      !charge.paid ||
      charge.paymentIntentId !== intent.id ||
      intent.customerId !== invoice.customerId ||
      charge.customerId !== invoice.customerId ||
      intent.amountReceived !== invoice.amountPaid ||
      charge.amount !== invoice.amountPaid ||
      intent.currency !== invoice.currency ||
      charge.currency !== invoice.currency ||
      (charge.paymentMethodType !== 'card' && charge.paymentMethodType !== 'alipay') ||
      !intent.paymentMethodTypes.includes(charge.paymentMethodType)
    )
      throw new BillingError('upstream_unavailable');
    let balance: StripeBalanceTransactionSnapshot | null = null;
    if (charge.balanceTransactionId) {
      try {
        balance = await this.shared.getBalanceTransaction(charge.balanceTransactionId);
      } catch {
        /* A delayed settlement record cannot swallow a successful payment. */
      }
    }
    return { invoice, intent, charge, balance };
  }
  async change(local: SubscriptionRow, command: CommandRow): Promise<ProviderSubscription> {
    const current = await this.subscription(local.provider_subscription_id);
    if (command.action === 'switch_interval') {
      if (!command.target_provider_price_id || !command.effective_at)
        throw new BillingError('conflict');
      let scheduleId = current.scheduleId;
      if (!scheduleId) {
        const recovered: Stripe.SubscriptionSchedule[] = [];
        for await (const candidate of this.sdk.subscriptionSchedules.list({
          customer: current.customerId,
          limit: 100,
        })) {
          if (
            candidate.metadata?.['billing_command_id'] === command.id &&
            (idOf(candidate.subscription) === current.id ||
              idOf(candidate.released_subscription) === current.id)
          )
            recovered.push(candidate);
        }
        if (recovered.length > 1) throw new BillingError('upstream_unavailable');
        scheduleId = recovered[0]?.id ?? null;
      }
      if (!scheduleId)
        scheduleId = (
          await this.sdk.subscriptionSchedules.create(
            { from_subscription: current.id },
            { idempotencyKey: `${command.provider_idempotency_key}:create` },
          )
        ).id;
      const schedule = await this.sdk.subscriptionSchedules.retrieve(scheduleId);
      this.checkMode(schedule.livemode);
      const target = schedule.phases.find(
        (phase) => phase.start_date === Math.floor(command.effective_at!.getTime() / 1000),
      );
      const currentPhase = schedule.phases.find(
        (phase) => phase.start_date === Math.floor(local.period_starts_at!.getTime() / 1000),
      );
      const exact =
        schedule.end_behavior === 'release' &&
        schedule.metadata?.['billing_command_id'] === command.id &&
        currentPhase?.end_date === Math.floor(command.effective_at.getTime() / 1000) &&
        currentPhase.items.length === 1 &&
        idOf(currentPhase.items[0]!.price) === local.provider_price_id &&
        currentPhase.items[0]!.quantity === 1 &&
        currentPhase.proration_behavior === 'none' &&
        target?.items.length === 1 &&
        idOf(target.items[0]!.price) === command.target_provider_price_id &&
        target.items[0]!.quantity === 1 &&
        target.proration_behavior === 'none' &&
        target.billing_cycle_anchor === 'phase_start';
      if (exact) return this.subscription(current.id);
      if (
        current.periodEnd.getTime() !== command.effective_at.getTime() ||
        Date.now() >= command.effective_at.getTime()
      )
        throw new BillingError('conflict');
      await this.sdk.subscriptionSchedules.update(
        scheduleId,
        {
          end_behavior: 'release',
          proration_behavior: 'none',
          metadata: { billing_command_id: command.id },
          phases: [
            {
              start_date: Math.floor(current.periodStart.getTime() / 1000),
              end_date: Math.floor(current.periodEnd.getTime() / 1000),
              items: [{ price: current.priceId, quantity: 1 }],
              proration_behavior: 'none',
            },
            {
              start_date: Math.floor(current.periodEnd.getTime() / 1000),
              billing_cycle_anchor: 'phase_start',
              duration: {
                interval: command.target_offer_id?.includes('yearly') ? 'year' : 'month',
                interval_count: 1,
              },
              items: [{ price: command.target_provider_price_id, quantity: 1 }],
              proration_behavior: 'none',
            },
          ],
        },
        { idempotencyKey: `${command.provider_idempotency_key}:update` },
      );
      const confirmed = await this.sdk.subscriptionSchedules.retrieve(scheduleId);
      const phase = confirmed.phases.find(
        (value) => value.start_date === Math.floor(current.periodEnd.getTime() / 1000),
      );
      if (
        confirmed.end_behavior !== 'release' ||
        phase?.items.length !== 1 ||
        idOf(phase.items[0]!.price) !== command.target_provider_price_id ||
        phase.proration_behavior !== 'none' ||
        phase.billing_cycle_anchor !== 'phase_start' ||
        phase.items[0]!.quantity !== 1 ||
        confirmed.metadata?.['billing_command_id'] !== command.id ||
        !confirmed.phases.some(
          (original) =>
            original.start_date === Math.floor(local.period_starts_at!.getTime() / 1000) &&
            original.end_date === Math.floor(command.effective_at!.getTime() / 1000) &&
            original.items.length === 1 &&
            idOf(original.items[0]!.price) === local.provider_price_id &&
            original.items[0]!.quantity === 1 &&
            original.proration_behavior === 'none',
        )
      )
        throw new BillingError('upstream_unavailable');
    } else {
      if (current.scheduleId)
        await this.sdk.subscriptionSchedules.release(
          current.scheduleId,
          {},
          { idempotencyKey: `${command.provider_idempotency_key}:release` },
        );
      await this.sdk.subscriptions.update(
        current.id,
        {
          cancel_at_period_end: command.action === 'cancel_at_period_end',
          proration_behavior: 'none',
        },
        { idempotencyKey: `${command.provider_idempotency_key}:control` },
      );
    }
    return this.subscription(current.id);
  }
  async cancel(id: string): Promise<ProviderSubscription> {
    const current = await this.subscription(id);
    if (current.status === 'cancelled' || current.status === 'incomplete_expired') return current;
    if (current.scheduleId) await this.sdk.subscriptionSchedules.release(current.scheduleId);
    await this.shared.cancelSubscription(id);
    return this.subscription(id);
  }
  async portal(customerId: string, locale: string): Promise<string> {
    await this.assertAccount();
    await this.paymentConfiguration();
    const raw = await this.sdk.billingPortal.configurations.retrieve(
      this.config.portalConfigurationId,
    );
    if (
      raw.features.payment_method_update.payment_method_configuration !==
      this.config.paymentMethodConfigurationId
    )
      throw new BillingError('upstream_unavailable');
    const config = await this.shared.getPortalConfiguration(this.config.portalConfigurationId);
    if (
      !config.active ||
      config.customerUpdateEnabled ||
      !config.invoiceHistoryEnabled ||
      !config.paymentMethodUpdateEnabled ||
      !config.subscriptionCancelEnabled ||
      config.subscriptionCancelMode !== 'at_period_end' ||
      config.subscriptionCancelProrationBehavior !== 'none' ||
      config.subscriptionUpdateEnabled
    )
      throw new BillingError('upstream_unavailable');
    await this.releaseUnusedAlipay(customerId);
    const session = await this.shared.createPortalSession({
      customerId,
      configurationId: config.id,
      returnUrl: `${this.config.websiteOrigin}/${urlLocale(locale)}/billing-subscription/`,
    });
    const url = new URL(session.url);
    if (
      url.protocol !== 'https:' ||
      url.hostname !== 'billing.stripe.com' ||
      url.username ||
      url.password ||
      url.port
    )
      throw new BillingError('upstream_unavailable');
    return session.url;
  }
  event(raw: Buffer, signature: string): ProviderEvent {
    const verified = this.shared.verifyWebhook(raw, signature);
    const parsed = record(JSON.parse(raw.toString('utf8')) as unknown);
    if (parsed['account'] !== undefined && parsed['account'] !== this.config.accountId)
      throw new BillingError('invalid_request');
    return {
      id: verified.id,
      type: verified.type,
      objectType: objectType(verified.type),
      objectId: verified.objectId,
      createdAt: new Date(verified.createdAt * 1000),
    };
  }
  async refund(id: string): Promise<StripeRefundSnapshot> {
    const value = await this.shared.getRefund(id);
    if (
      !value.chargeId ||
      !(await this.chargeInvoice(await this.sdk.charges.retrieve(value.chargeId)))
    )
      throw new ForeignBillingObject();
    return value;
  }
  async dispute(id: string): Promise<StripeDisputeSnapshot> {
    const value = await this.shared.getDispute(id);
    if (!(await this.chargeInvoice(await this.sdk.charges.retrieve(value.chargeId))))
      throw new ForeignBillingObject();
    return value;
  }
  private async pressayInvoice(id: string): Promise<boolean> {
    const invoice = await this.sdk.invoices.retrieve(id);
    return invoice.parent?.subscription_details?.metadata?.['product'] === 'pressay';
  }
  private async chargeInvoice(charge: Stripe.Charge): Promise<string | null> {
    const intent = idOf(charge.payment_intent);
    if (!intent) return null;
    for await (const item of this.sdk.invoicePayments.list({
      payment: { type: 'payment_intent', payment_intent: intent },
      limit: 100,
    })) {
      const id = idOf(item.invoice);
      if (id && (await this.pressayInvoice(id))) return id;
    }
    return null;
  }
  async scan(
    cursor: string | null,
  ): Promise<{ events: readonly ProviderEvent[]; cursor: string | null }> {
    // Scan provider resources, not the finite-retention event log. Each page is durably checkpointed.
    const stages = ['subscriptions', 'invoices', 'charges', 'refunds', 'disputes'] as const;
    const [stage = 'subscriptions', after] = (cursor ?? '').split(':').filter(Boolean);
    const params = { limit: 100, ...(after ? { starting_after: after } : {}) };
    const events: ProviderEvent[] = [];
    const emit = (type: ProviderEvent['objectType'], id: string, created: number) =>
      events.push({
        id: `scan:${new Date().toISOString().slice(0, 10)}:${stage}:${type}:${id}:${created}`,
        type: `scan.${type}`,
        objectType: type,
        objectId: id,
        createdAt: new Date(created * 1000),
      });
    let last: string | undefined;
    let more = false;
    if (stage === 'subscriptions') {
      const page = await this.sdk.subscriptions.list({
        ...params,
        status: 'all',
      });
      more = page.has_more;
      last = page.data.at(-1)?.id;
      for (const value of page.data)
        if (value.metadata['product'] === 'pressay') {
          this.checkMode(value.livemode);
          emit('subscription', value.id, value.created);
        }
    } else if (stage === 'invoices') {
      const page = await this.sdk.invoices.list(params);
      more = page.has_more;
      last = page.data.at(-1)?.id;
      for (const value of page.data)
        if (value.parent?.subscription_details?.metadata?.['product'] === 'pressay') {
          this.checkMode(value.livemode);
          emit('invoice', value.id, value.created);
        }
    } else if (stage === 'charges') {
      const page = await this.sdk.charges.list(params);
      more = page.has_more;
      last = page.data.at(-1)?.id;
      for (const value of page.data)
        if (value.paid) {
          const invoice = await this.chargeInvoice(value);
          if (invoice) {
            this.checkMode(value.livemode);
            emit('invoice', invoice, value.created);
          } else if (value.metadata['product'] === 'pressay')
            emit('invoice', `orphan:${value.id}`, value.created);
        }
    } else if (stage === 'refunds') {
      const page = await this.sdk.refunds.list(params);
      more = page.has_more;
      last = page.data.at(-1)?.id;
      for (const value of page.data) {
        const charge = idOf(value.charge);
        if (charge && (await this.chargeInvoice(await this.sdk.charges.retrieve(charge))))
          emit('refund', value.id, value.created);
      }
    } else if (stage === 'disputes') {
      const page = await this.sdk.disputes.list(params);
      more = page.has_more;
      last = page.data.at(-1)?.id;
      for (const value of page.data) {
        const charge = idOf(value.charge);
        if (charge && (await this.chargeInvoice(await this.sdk.charges.retrieve(charge))))
          emit('dispute', value.id, value.created);
      }
    } else throw new BillingError('upstream_unavailable');
    const index = stages.indexOf(stage as (typeof stages)[number]);
    return {
      events,
      cursor: more && last ? `${stage}:${last}` : (stages[index + 1] ?? null),
    };
  }
}
