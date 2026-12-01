export interface SubscriptionInvoiceSettlementState {
  readonly initialOrderPending: boolean;
  readonly initialInvoiceId: string | null;
}

export interface SubscriptionInvoiceSequence {
  readonly kind: 'initial' | 'renewal';
  readonly fallbackInitial: boolean;
  readonly sequenceMismatch: boolean;
}

export class SubscriptionInvoiceReconciliationError extends Error {
  readonly reason:
    | 'history_incomplete'
    | 'paid_invoice_missing'
    | 'initial_invoice_not_committed';

  constructor(
    reason:
      | 'history_incomplete'
      | 'paid_invoice_missing'
      | 'initial_invoice_not_committed',
  ) {
    super(`subscription invoice reconciliation ${reason}`);
    this.name = 'SubscriptionInvoiceReconciliationError';
    this.reason = reason;
  }
}

export async function reconcileSubscriptionInvoice<Invoice>(input: {
  readonly invoice: Invoice;
  readonly invoiceId: (invoice: Invoice) => string;
  readonly subscriptionId: (invoice: Invoice) => string | null;
  readonly billingReason: (invoice: Invoice) => string | null;
  readonly paidAt: (invoice: Invoice) => Date | null;
  readonly isPaid: (invoice: Invoice) => boolean;
  readonly loadState: (
    subscriptionId: string,
  ) => Promise<SubscriptionInvoiceSettlementState | null>;
  readonly ensureSubscription: (subscriptionId: string) => Promise<void>;
  readonly listInvoices: (subscriptionId: string) => Promise<{
    readonly invoices: readonly Invoice[];
    readonly complete: boolean;
  }>;
  readonly readInvoice: (invoiceId: string) => Promise<Invoice>;
  readonly settle: (
    invoice: Invoice,
    sequence: SubscriptionInvoiceSequence,
  ) => Promise<boolean>;
}): Promise<boolean> {
  const subscriptionId = input.subscriptionId(input.invoice);
  if (subscriptionId === null || !input.isPaid(input.invoice)) return false;

  let state = await input.loadState(subscriptionId);
  if (state === null) {
    await input.ensureSubscription(subscriptionId);
    state = await input.loadState(subscriptionId);
  }
  if (state === null) return false;

  const currentReason = input.billingReason(input.invoice);
  let fallbackInitial = false;
  if (
    state.initialOrderPending &&
    state.initialInvoiceId === null &&
    currentReason !== 'subscription_create'
  ) {
    const listed = await input.listInvoices(subscriptionId);
    const byId = new Map(
      listed.invoices.map((invoice) => [input.invoiceId(invoice), invoice]),
    );
    byId.set(input.invoiceId(input.invoice), input.invoice);
    const observedPaid = [...byId.values()]
      .filter((invoice) => input.isPaid(invoice))
      .sort((left, right) => {
        const leftPaidAt = input.paidAt(left);
        const rightPaidAt = input.paidAt(right);
        if (leftPaidAt === null || rightPaidAt === null) return 0;
        return leftPaidAt.getTime() - rightPaidAt.getTime() ||
          input.invoiceId(left).localeCompare(input.invoiceId(right));
      });
    const createInvoice = observedPaid.find(
      (invoice) => input.billingReason(invoice) === 'subscription_create',
    );
    if (createInvoice === undefined && !listed.complete) {
      throw new SubscriptionInvoiceReconciliationError('history_incomplete');
    }
    const preferred = createInvoice ?? observedPaid[0];
    if (preferred === undefined) {
      throw new SubscriptionInvoiceReconciliationError('paid_invoice_missing');
    }
    fallbackInitial = createInvoice === undefined;
    if (input.invoiceId(preferred) !== input.invoiceId(input.invoice)) {
      const preferredInvoice = await input.readInvoice(
        input.invoiceId(preferred),
      );
      await input.settle(preferredInvoice, {
        kind: 'initial',
        fallbackInitial,
        sequenceMismatch:
          input.billingReason(preferredInvoice) !== 'subscription_create',
      });
      state = await input.loadState(subscriptionId);
      if (state?.initialInvoiceId === null || state === null) {
        throw new SubscriptionInvoiceReconciliationError(
          'initial_invoice_not_committed',
        );
      }
      fallbackInitial = false;
    }
  }

  const useInitial =
    state.initialOrderPending &&
    state.initialInvoiceId === null &&
    (currentReason === 'subscription_create' || fallbackInitial);
  return input.settle(input.invoice, {
    kind: useInitial ? 'initial' : 'renewal',
    fallbackInitial,
    sequenceMismatch:
      (useInitial && currentReason !== 'subscription_create') ||
      (!useInitial && currentReason !== 'subscription_cycle') ||
      (!useInitial && state.initialInvoiceId === null),
  });
}
