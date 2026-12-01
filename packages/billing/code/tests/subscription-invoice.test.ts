import { describe, expect, it, vi } from 'vitest';

import {
  reconcileSubscriptionInvoice,
  SubscriptionInvoiceReconciliationError,
  type SubscriptionInvoiceSequence,
} from '../src/index.js';

interface Invoice {
  readonly id: string;
  readonly subscriptionId: string;
  readonly billingReason: string;
  readonly paidAt: Date;
}

const CREATE: Invoice = {
  id: 'in-create',
  subscriptionId: 'sub-1',
  billingReason: 'subscription_create',
  paidAt: new Date('2028-01-01T00:00:00.000Z'),
};
const CYCLE: Invoice = {
  id: 'in-cycle',
  subscriptionId: 'sub-1',
  billingReason: 'subscription_cycle',
  paidAt: new Date('2028-02-01T00:00:00.000Z'),
};

function workflow(input: {
  readonly invoice: Invoice;
  readonly state: {
    initialOrderPending: boolean;
    initialInvoiceId: string | null;
  };
  readonly invoices?: readonly Invoice[];
  readonly complete?: boolean;
  readonly settle?: (invoice: Invoice, sequence: SubscriptionInvoiceSequence) => Promise<boolean>;
}) {
  let state = input.state;
  const settle = vi.fn(
    input.settle ??
      (async (invoice, sequence) => {
        if (sequence.kind === 'initial') {
          state = { initialOrderPending: false, initialInvoiceId: invoice.id };
        }
        return true;
      }),
  );
  return {
    settle,
    result: reconcileSubscriptionInvoice({
      invoice: input.invoice,
      invoiceId: (invoice) => invoice.id,
      subscriptionId: (invoice) => invoice.subscriptionId,
      billingReason: (invoice) => invoice.billingReason,
      paidAt: (invoice) => invoice.paidAt,
      isPaid: () => true,
      loadState: async () => state,
      ensureSubscription: async () => undefined,
      listInvoices: async () => ({
        invoices: input.invoices ?? [input.invoice],
        complete: input.complete ?? true,
      }),
      readInvoice: async (id) => {
        const invoice = (input.invoices ?? []).find((item) => item.id === id);
        if (!invoice) throw new Error('missing fixture invoice');
        return invoice;
      },
      settle,
    }),
  };
}

describe('subscription invoice workflow', () => {
  it('settles subscription_create as the initial order', async () => {
    const task = workflow({
      invoice: CREATE,
      state: { initialOrderPending: true, initialInvoiceId: null },
    });
    await expect(task.result).resolves.toBe(true);
    expect(task.settle).toHaveBeenCalledWith(CREATE, {
      kind: 'initial',
      fallbackInitial: false,
      sequenceMismatch: false,
    });
  });

  it('converges a late create invoice before the observed cycle invoice', async () => {
    const task = workflow({
      invoice: CYCLE,
      state: { initialOrderPending: true, initialInvoiceId: null },
      invoices: [CYCLE, CREATE],
    });
    await expect(task.result).resolves.toBe(true);
    expect(task.settle).toHaveBeenNthCalledWith(1, CREATE, {
      kind: 'initial',
      fallbackInitial: false,
      sequenceMismatch: false,
    });
    expect(task.settle).toHaveBeenNthCalledWith(2, CYCLE, {
      kind: 'renewal',
      fallbackInitial: false,
      sequenceMismatch: false,
    });
  });

  it('uses the earliest paid invoice as an explicit fallback', async () => {
    const earliest = { ...CYCLE, id: 'in-earliest', paidAt: CREATE.paidAt };
    const task = workflow({
      invoice: CYCLE,
      state: { initialOrderPending: true, initialInvoiceId: null },
      invoices: [CYCLE, earliest],
    });
    await expect(task.result).resolves.toBe(true);
    expect(task.settle).toHaveBeenNthCalledWith(1, earliest, {
      kind: 'initial',
      fallbackInitial: true,
      sequenceMismatch: true,
    });
    expect(task.settle).toHaveBeenNthCalledWith(2, CYCLE, {
      kind: 'renewal',
      fallbackInitial: false,
      sequenceMismatch: false,
    });
  });

  it('refuses fallback while provider history is incomplete', async () => {
    const task = workflow({
      invoice: CYCLE,
      state: { initialOrderPending: true, initialInvoiceId: null },
      complete: false,
    });
    await expect(task.result).rejects.toMatchObject<
      Partial<SubscriptionInvoiceReconciliationError>
    >({ reason: 'history_incomplete' });
    expect(task.settle).not.toHaveBeenCalled();
  });
});
