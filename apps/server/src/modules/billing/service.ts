import { synchronizeStoreAccount } from './store-service.js';
import { storeBillingConfigured } from './store-runtime.js';
import {
  provisionCheckoutSurface,
  reconcileSubscriptionInvoice,
  type CheckoutProvisioningContext,
} from '@deepflywheel/billing';
import type { CreateBillingOrderBody } from '@pressay/contracts';
import type { StripeInvoiceSnapshot } from '@deepflywheel/billing/stripe';
import { getPool, withTransaction } from '../../platform/db/database.js';
import {
  BillingError,
  integer,
  currentOfferById,
  offerById,
  acceptanceValid,
  terminalSubscription,
  type TaskRow,
  type OrderRow,
  type AttemptRow,
  type AccountRow,
  type SubscriptionRow,
  type CommandRow,
  type RefundRow,
  type DisputeRow,
} from './model.js';
import { billingConfig, billingProvider } from './runtime.js';
import {
  accountById,
  accountForUser,
  prepareOrder,
  claimPendingOrder,
  expireUnpaidOrder,
  finishTask,
  recoverOrder,
  orderView,
  findOrder,
  attemptForOrder,
  saveCustomer,
  saveCheckout,
  saveSubscription,
  one,
  assertLease,
  enqueue,
} from './repository.js';
import type { ProviderCheckout } from './provider.js';
import { settlePayment, settleRefund, settleDispute } from './settlement.js';

export async function createOrder(userId: string, body: CreateBillingOrderBody) {
  if (body.expectedUserId !== undefined && body.expectedUserId !== userId)
    throw new BillingError('conflict');
  const previous = await recoverOrder(userId, body);
  if (previous) return orderView(previous.id, userId);
  const config = billingConfig();
  if (!config.enabled || config.realm !== 'global') throw new BillingError('forbidden');
  acceptanceValid(body.acceptance);
  if (storeBillingConfigured()) {
    const account = await accountForUser(userId);
    if (account?.revenuecat_app_user_id) await synchronizeStoreAccount(account.id);
  }
  const binding = await billingProvider().catalog(currentOfferById(body.offerId));
  await retirePendingOrder(userId, body);
  const order = await prepareOrder(userId, body, binding);
  return orderView(order.id, userId);
}
async function retirePendingOrder(userId: string, body: CreateBillingOrderBody): Promise<void> {
  const claimed = await claimPendingOrder(userId, body);
  if (!claimed) return;
  const { order, task } = claimed;
  try {
    // Recover even an unknown previous create with its original provider idempotency key.
    // This also settles any real payment before allowing a second purchase.
    await processOrder(order.id, task);
    const current = await findOrder(order.id);
    if (current.status === 'expired') {
      await finishTask(task, false);
      return;
    }
    if (current.status !== 'pending' || current.subscription_id) throw new BillingError('conflict');
    const attempt = await attemptForOrder(order.id);
    if (!attempt?.provider_checkout_id || attempt.status !== 'open')
      throw new BillingError('conflict');
    const provider = billingProvider();
    await provider.expireCheckout(attempt.provider_checkout_id);
    // An expire response alone is insufficient: completion can race the closing request.
    const checkout = await provider.readCheckout(attempt.provider_checkout_id);
    await saveCheckout(current, attempt, checkout, task);
    if (checkout.subscriptionId) await processSubscription(checkout.subscriptionId, task);
    if (checkout.status !== 'expired' || checkout.subscriptionId)
      throw new BillingError('conflict');
    await expireUnpaidOrder(order.id, task);
    await finishTask(task, false);
  } catch (error) {
    await finishTask(task, true, 'provider_unavailable');
    throw error;
  }
}
function checkoutContext(
  account: AccountRow,
  order: OrderRow,
  attempt: AttemptRow,
): CheckoutProvisioningContext {
  if (!order.request_id || !order.expires_at || order.status !== 'pending')
    throw new BillingError('conflict');
  return {
    order: {
      id: order.id,
      requestId: order.request_id,
      userId: account.id,
      orderNumber: order.id,
      productId: 'pressay_pro',
      priceId: order.offer_id,
      amountMinor: integer(order.amount_minor),
      currency: 'USD',
      purchaseTerms: {
        kind: 'subscription',
        billingPeriod: order.interval === 'month' ? 'monthly' : 'yearly',
      },
      status: 'pending',
      termsVersion: order.terms_version,
      refundPolicyVersion: order.refund_policy_version,
      createdAt: order.created_at,
      expiresAt: order.expires_at,
    },
    attempt: {
      id: attempt.id,
      orderId: order.id,
      provider: 'stripe',
      status: attempt.status,
      providerCustomerId: attempt.provider_customer_id,
      providerCheckoutId: attempt.provider_checkout_id,
      checkoutUrl: attempt.checkout_url,
      createdAt: attempt.created_at,
      expiresAt: attempt.expires_at,
    },
    binding: {
      priceId: order.offer_id,
      provider: 'stripe',
      providerProductId: order.provider_product_id,
      providerPriceId: order.provider_price_id,
      providerLookupKey: order.offer_id,
      environment: order.environment,
      verifiedAt: new Date(),
    },
  };
}
export async function processOrder(id: string, task: TaskRow): Promise<boolean> {
  const provider = billingProvider();
  await provider.assertAccount();
  let order = await findOrder(id);
  if (order.status !== 'pending') return true;
  let account = await accountById(order.billing_account_id);
  let attempt = await attemptForOrder(id);
  if (!attempt) throw new BillingError('upstream_unavailable');
  // Maintenance also repairs orders detached by older deletion workers.
  if (account.deleting) return closeDeletionCheckout(account, order, attempt, task);
  if (!account.provider_customer_id) {
    const user = await one<{ email: string }>('SELECT email FROM users WHERE id=$1', [
      account.user_id,
    ]);
    if (!user) throw new BillingError('upstream_unavailable');
    const customerId = await provider.customer(account, user.email);
    await saveCustomer(account.id, customerId, task);
    account = await accountById(account.id);
    attempt = (await attemptForOrder(id))!;
  }
  let checkout: ProviderCheckout;
  if (!attempt.provider_checkout_id && attempt.expires_at <= new Date()) {
    const recovered = await provider.lookupCheckout(account, order);
    if (!recovered) {
      await withTransaction(async (db) => {
        await accountById(account.id, db, true);
        await assertLease(task, db);
        await db.query(
          "UPDATE billing_orders SET status='expired',updated_at=now() WHERE id=$1 AND status='pending'",
          [id],
        );
        await db.query(
          "UPDATE billing_checkout_attempts SET status='expired',updated_at=now() WHERE id=$1",
          [attempt!.id],
        );
      });
      return true;
    }
    checkout = recovered;
  } else
    checkout = attempt.provider_checkout_id
      ? await provider.readCheckout(attempt.provider_checkout_id)
      : await provider.checkout(account, order, attempt);
  if (checkout.status === 'open' && attempt.status === 'preparing') {
    const context = checkoutContext(account, order, attempt);
    await provisionCheckoutSurface({
      context,
      now: new Date(),
      gateway: {
        provision: async () => ({
          provider: 'stripe',
          environment: order.environment,
          orderId: order.id,
          providerCheckoutId: checkout.id,
          providerCustomerId: checkout.customerId,
          providerPriceId: order.provider_price_id,
          checkoutUrl: checkout.url!,
          amountMinor: integer(order.amount_minor),
          currency: 'USD',
          purchaseTerms: context.order.purchaseTerms,
          expiresAt: checkout.expiresAt,
        }),
      },
      store: {
        attach: async () => {
          await saveCheckout(order, attempt!, checkout, task);
          return checkoutContext(account, order, (await attemptForOrder(id))!);
        },
      },
    });
  } else await saveCheckout(order, attempt, checkout, task);
  if (checkout.subscriptionId) await processSubscription(checkout.subscriptionId, task);
  order = await findOrder(id);
  if (order.status !== 'pending') return true;
  if (checkout.status === 'open' && attempt.expires_at <= new Date()) {
    await provider.expireCheckout(checkout.id);
    checkout = await provider.readCheckout(checkout.id);
    await saveCheckout(order, attempt, checkout, task);
    if (checkout.subscriptionId) await processSubscription(checkout.subscriptionId, task);
  }
  if (checkout.status === 'expired') {
    await withTransaction(async (db) => {
      await accountById(account.id, db, true);
      await assertLease(task, db);
      await db.query(
        `UPDATE billing_orders SET status='expired',updated_at=now() WHERE id=$1 AND status='pending' AND NOT EXISTS (SELECT 1 FROM billing_transactions WHERE order_id=$1)`,
        [id],
      );
    });
    return true;
  }
  return false;
}
export async function processSubscription(providerId: string, task?: TaskRow): Promise<void> {
  const provider = billingProvider();
  await provider.assertAccount();
  const existing = await one<SubscriptionRow>(
    'SELECT * FROM billing_subscriptions WHERE provider_subscription_id=$1 AND environment=$2 AND provider_account_id=$3',
    [providerId, billingConfig().environment, billingConfig().accountId],
  );
  const value = await provider.subscription(providerId);
  const subscription = await saveSubscription(
    value,
    existing ? integer(existing.revision) : undefined,
    undefined,
    task,
  );
  const invoices = await provider.invoices(providerId);
  for (const invoice of [...invoices].sort((a, b) => (a.paidAt ?? 0) - (b.paidAt ?? 0)))
    await processInvoice(invoice, subscription, task, invoices);
  // Completing checkout does not establish collection. Only retire the order
  // after a complete invoice listing proves no further payment is outstanding.
  if (
    terminalSubscription(value.status) &&
    invoices.every(
      (invoice) =>
        invoice.subscriptionId === value.id &&
        invoice.customerId === value.customerId &&
        invoice.livemode === (billingConfig().environment === 'live') &&
        invoice.status === 'void' &&
        invoice.amountPaid === 0 &&
        invoice.paidAt === null &&
        invoice.payments.every((payment) => payment.status === 'canceled' && !payment.amountPaid),
    )
  ) {
    await withTransaction(async (db) => {
      await accountById(subscription.billing_account_id, db, true);
      if (task) await assertLease(task, db);
      await db.query(
        `UPDATE billing_orders o SET status='expired',updated_at=now()
         FROM billing_subscriptions s
         WHERE o.id=s.initial_order_id AND o.subscription_id=s.id AND s.id=$1
           AND s.revision=$2 AND s.status IN ('cancelled','incomplete_expired')
           AND o.status='pending' AND o.provider_invoice_id IS NULL
           AND NOT EXISTS (SELECT 1 FROM billing_transactions WHERE order_id=o.id)
           AND EXISTS (SELECT 1 FROM billing_checkout_attempts WHERE order_id=o.id AND status='completed')`,
        [subscription.id, subscription.revision],
      );
    });
  }
  await provider.configureSubscriptionPayments(value, offerById(subscription.offer_id));
}
async function processInvoice(
  invoice: StripeInvoiceSnapshot,
  subscription: SubscriptionRow,
  task: TaskRow | undefined,
  history: readonly StripeInvoiceSnapshot[],
): Promise<void> {
  const provider = billingProvider();
  await reconcileSubscriptionInvoice({
    invoice,
    invoiceId: (value) => value.id,
    subscriptionId: (value) => value.subscriptionId,
    billingReason: (value) => value.billingReason,
    paidAt: (value) => (value.paidAt ? new Date(value.paidAt * 1000) : null),
    isPaid: (value) => value.status === 'paid' && value.amountPaid > 0,
    loadState: async () => {
      const initial = await findOrder(subscription.initial_order_id);
      return {
        initialOrderPending: !initial.provider_invoice_id,
        initialInvoiceId: initial.provider_invoice_id,
      };
    },
    ensureSubscription: async () => undefined,
    listInvoices: async () => ({ invoices: history, complete: true }),
    readInvoice: (id) => provider.invoice(id),
    settle: async (value, sequence) => {
      const payment = await provider.payment(value);
      if (!payment) return false;
      await settlePayment(subscription, payment, task, sequence.kind);
      return true;
    },
  });
}
export async function processCommand(id: string, task: TaskRow): Promise<boolean> {
  const command = await one<CommandRow>('SELECT * FROM billing_commands WHERE id=$1', [id]);
  if (!command || command.state !== 'processing') return true;
  if (command.action === 'delete_account')
    return prepareBillingAccountDeletionByAccount(command.billing_account_id, task);
  const local = await one<SubscriptionRow>('SELECT * FROM billing_subscriptions WHERE id=$1', [
    command.subscription_id,
  ]);
  if (!local) throw new BillingError('not_found');
  await billingProvider().assertAccount();
  let value;
  try {
    value = await billingProvider().change(local, command);
  } catch (error) {
    if (!(error instanceof BillingError) || error.code !== 'conflict') throw error;
    await withTransaction(async (db) => {
      await accountById(command.billing_account_id, db, true);
      await assertLease(task, db);
      await db.query(
        `UPDATE billing_commands SET state='failed',failure_code='conflict',updated_at=now() WHERE id=$1`,
        [id],
      );
      await db.query(
        `UPDATE billing_subscriptions SET processing_command_id=NULL,revision=revision+1,updated_at=now() WHERE id=$1 AND processing_command_id=$2`,
        [local.id, id],
      );
    });
    return true;
  }
  const activated =
    command.action === 'switch_interval' &&
    value.priceId === command.target_provider_price_id &&
    command.effective_at !== null &&
    value.periodStart >= command.effective_at;
  if (
    value.accountId !== command.billing_account_id ||
    value.id !== local.provider_subscription_id ||
    (!activated &&
      (value.periodEnd.getTime() !== local.period_ends_at?.getTime() ||
        value.priceId !== local.provider_price_id)) ||
    (command.action === 'switch_interval' && !activated && !value.scheduleId) ||
    (command.action !== 'switch_interval' &&
      (value.scheduleId || value.cancelAtPeriodEnd !== (command.action === 'cancel_at_period_end')))
  )
    throw new BillingError('upstream_unavailable');
  await withTransaction(async (db) => {
    await accountById(command.billing_account_id, db, true);
    await assertLease(task, db);
    const current = await one<SubscriptionRow>(
      'SELECT * FROM billing_subscriptions WHERE id=$1 FOR UPDATE',
      [local.id],
      db,
    );
    if (
      current?.processing_command_id !== id ||
      integer(current.revision) !== integer(local.revision)
    )
      throw new BillingError('conflict');
    await db.query(
      `UPDATE billing_commands SET state='confirmed',failure_code=NULL,updated_at=now() WHERE id=$1`,
      [id],
    );
    if (activated) await saveSubscription(value, integer(local.revision), db, task);
    await db.query(
      `UPDATE billing_subscriptions SET processing_command_id=NULL,scheduled_command_id=$2,provider_schedule_id=$3,cancel_at_period_end=$4,revision=revision+1,observed_at=now(),updated_at=now() WHERE id=$1`,
      [
        local.id,
        command.action === 'switch_interval' && !activated ? id : null,
        value.scheduleId,
        value.cancelAtPeriodEnd,
      ],
    );
  });
  return true;
}
export async function processRefund(providerId: string, task: TaskRow): Promise<boolean> {
  const prior = await one<RefundRow>(
    'SELECT * FROM billing_refunds WHERE environment=$1 AND provider_account_id=$2 AND provider_refund_id=$3',
    [billingConfig().environment, billingConfig().accountId, providerId],
  );
  const result = await settleRefund(
    await billingProvider().refund(providerId),
    prior ? integer(prior.revision) : null,
    task,
  );
  if (result.cancelSubscriptionId) {
    const cancelled = await billingProvider().cancel(result.cancelSubscriptionId);
    await saveSubscription(cancelled, undefined, undefined, task);
  }
  if (result.decisionRequired) {
    await getPool().query(
      `UPDATE billing_tasks SET state='attention',last_error='refund_decision_required',lease_token=NULL,lease_expires_at=NULL,updated_at=now() WHERE id=$1 AND lease_token=$2`,
      [task.id, task.lease_token],
    );
    return true;
  }
  return true;
}
export async function processDispute(providerId: string, task: TaskRow): Promise<boolean> {
  const prior = await one<DisputeRow>(
    'SELECT * FROM billing_disputes WHERE environment=$1 AND provider_account_id=$2 AND provider_dispute_id=$3',
    [billingConfig().environment, billingConfig().accountId, providerId],
  );
  const result = await settleDispute(
    await billingProvider().dispute(providerId),
    prior ? integer(prior.revision) : null,
    task,
  );
  if (result.cancelSubscriptionId) {
    const cancelled = await billingProvider().cancel(result.cancelSubscriptionId);
    await saveSubscription(cancelled, undefined, undefined, task);
  }
  return true;
}
async function closeDeletionCheckout(
  account: AccountRow,
  order: OrderRow,
  attempt: AttemptRow,
  task?: TaskRow,
): Promise<boolean> {
  const provider = billingProvider();
  let checkout = attempt.provider_checkout_id
    ? await provider.readCheckout(attempt.provider_checkout_id)
    : await provider.lookupCheckout(account, order);
  if (!checkout) {
    // A subscription already identifies a completed checkout. It is reconciled
    // by the subscription sweep, never inferred unpaid from a missing session.
    if (order.subscription_id) return true;
    return withTransaction(async (db) => {
      await accountById(account.id, db, true);
      if (task) await assertLease(task, db);
      const result = await db.query(
        `UPDATE billing_checkout_attempts SET status='expired',checkout_url=NULL,updated_at=now()
         WHERE id=$1 AND provider_checkout_id IS NULL
         AND NOT EXISTS (SELECT 1 FROM billing_tasks WHERE kind='order' AND target_id=$2
            AND state='running' AND lease_expires_at>now() AND id IS DISTINCT FROM $3)`,
        [attempt.id, order.id, task?.id ?? null],
      );
      if (!result.rowCount) return false;
      await db.query(
        `UPDATE billing_orders SET status='expired',updated_at=now()
         WHERE id=$1 AND status='pending' AND subscription_id IS NULL
         AND NOT EXISTS (SELECT 1 FROM billing_transactions WHERE order_id=$1)`,
        [order.id],
      );
      return true;
    });
  }
  if (
    checkout.accountId !== account.id ||
    checkout.customerId !== account.provider_customer_id ||
    checkout.orderId !== order.id ||
    (attempt.provider_checkout_id && checkout.id !== attempt.provider_checkout_id)
  )
    throw new BillingError('upstream_unavailable');
  if (checkout.status === 'open') {
    const id = checkout.id;
    await provider.expireCheckout(id);
    // Completion can win the race. Re-read before projecting a terminal state.
    checkout = await provider.readCheckout(id);
    if (checkout.id !== id) throw new BillingError('upstream_unavailable');
  }
  if (checkout.status !== 'expired' && checkout.status !== 'complete') return false;
  await saveCheckout(order, attempt, checkout, task);
  if (!checkout.subscriptionId) return checkout.status === 'expired';
  await processSubscription(checkout.subscriptionId, task);
  const current = await findOrder(order.id);
  if (!current.subscription_id) throw new BillingError('upstream_unavailable');
  const subscription = await one<SubscriptionRow>(
    'SELECT * FROM billing_subscriptions WHERE id=$1 AND provider_subscription_id=$2',
    [current.subscription_id, checkout.subscriptionId],
  );
  if (!subscription) throw new BillingError('upstream_unavailable');
  if (terminalSubscription(subscription.status)) return true;
  const cancelled = await provider.cancel(checkout.subscriptionId);
  if (!terminalSubscription(cancelled.status)) return false;
  await saveSubscription(cancelled, undefined, undefined, task);
  return true;
}
export async function prepareBillingAccountDeletion(userId: string): Promise<boolean> {
  const account = await accountForUser(userId);
  if (!account) return false;
  try {
    return await prepareBillingAccountDeletionByAccount(account.id);
  } catch {
    return false;
  }
}
export async function prepareBillingAccountDeletionByAccount(
  accountId: string,
  task?: TaskRow,
): Promise<boolean> {
  // The OTP transaction has been submitted, and the provider is executing an action outside of this transaction.
  const account = await accountById(accountId);
  if (!account.deleting || !account.deletion_accepted_at) return false;
  if (account.deletion_cleanup_confirmed_at) return true;
  const orders = await getPool().query<OrderRow>(
    `SELECT * FROM billing_orders WHERE billing_account_id=$1 AND kind='initial' AND status='pending'`,
    [accountId],
  );
  for (const order of orders.rows) {
    const attempt = await attemptForOrder(order.id);
    if (!attempt) throw new BillingError('upstream_unavailable');
    if (!(await closeDeletionCheckout(account, order, attempt, task))) return false;
  }
  const subs = await getPool().query<SubscriptionRow>(
    'SELECT * FROM billing_subscriptions WHERE billing_account_id=$1',
    [accountId],
  );
  for (const sub of subs.rows)
    if (!terminalSubscription(sub.status)) {
      await processSubscription(sub.provider_subscription_id, task);
      const cancelled = await billingProvider().cancel(sub.provider_subscription_id);
      if (!terminalSubscription(cancelled.status)) return false;
      await saveSubscription(cancelled, undefined, undefined, task);
    }
  await withTransaction(async (db) => {
    await accountById(accountId, db, true);
    if (task) await assertLease(task, db);
    await db.query(
      `UPDATE billing_accounts SET deletion_cleanup_confirmed_at=now(), updated_at=now()
        WHERE id=$1 AND deletion_accepted_at IS NOT NULL AND deletion_cleanup_confirmed_at IS NULL`,
      [accountId],
    );
  });
  return true;
}
export async function reconcileOrder(userId: string, id: string) {
  await findOrder(id, userId);
  await enqueue('order', id);
  return orderView(id, userId);
}
