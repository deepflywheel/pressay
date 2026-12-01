import { describe, expect, it, vi } from 'vitest';

import { PaymentReconciliationError, reconcilePendingPayment } from '../src/index.js';

const NOW = new Date('2028-01-01T00:00:00.000Z');
const CONTEXT = {
  reference: 'payment-1',
  status: 'pending',
  expiresAt: new Date('2027-12-31T23:59:00.000Z'),
};

const ACTIVE_CONTEXT = {
  ...CONTEXT,
  expiresAt: new Date('2028-01-01T00:01:00.000Z'),
};

function workflow(input: {
  readonly query: () => Promise<{
    reference: string;
    status:
      | 'succeeded'
      | 'not_found'
      | 'not_paid'
      | 'user_paying'
      | 'closed'
      | 'revoked'
      | 'failed';
  }>;
  readonly close?: () => Promise<void>;
}) {
  const settle = vi.fn(async () => undefined);
  const expire = vi.fn(async () => undefined);
  const close = input.close ?? vi.fn(async () => undefined);
  return {
    close,
    settle,
    expire,
    result: reconcilePendingPayment({
      context: CONTEXT,
      now: NOW,
      isPending: (context) => context.status === 'pending',
      expiresAt: (context) => context.expiresAt,
      referenceOfContext: (context) => context.reference,
      query: input.query,
      close,
      statusOf: (observation) => observation.status,
      referenceOfObservation: (observation) => observation.reference,
      settle,
      expire,
    }),
  };
}

describe('payment reconciliation workflow', () => {
  it('actively observes an unexpired payment and leaves it retryable', async () => {
    const query = vi.fn(async () => ({
      reference: 'payment-1',
      status: 'user_paying' as const,
    }));
    const settle = vi.fn(async () => undefined);
    const expire = vi.fn(async () => undefined);

    await expect(
      reconcilePendingPayment({
        context: ACTIVE_CONTEXT,
        now: NOW,
        isPending: (context) => context.status === 'pending',
        expiresAt: (context) => context.expiresAt,
        referenceOfContext: (context) => context.reference,
        query,
        close: async () => undefined,
        statusOf: (observation) => observation.status,
        referenceOfObservation: (observation) => observation.reference,
        settle,
        expire,
      }),
    ).resolves.toBe('retry');

    expect(query).toHaveBeenCalledOnce();
    expect(settle).not.toHaveBeenCalled();
    expect(expire).not.toHaveBeenCalled();
  });

  it('closes an expired payment that was still reported as user paying', async () => {
    const task = workflow({
      query: async () => ({
        reference: 'payment-1',
        status: 'user_paying',
      }),
    });

    await expect(task.result).resolves.toBe('complete');
    expect(task.close).toHaveBeenCalledOnce();
    expect(task.settle).not.toHaveBeenCalled();
    expect(task.expire).toHaveBeenCalledOnce();
  });

  it('settles a trusted successful observation', async () => {
    const task = workflow({
      query: async () => ({ reference: 'payment-1', status: 'succeeded' }),
    });
    await expect(task.result).resolves.toBe('complete');
    expect(task.settle).toHaveBeenCalledOnce();
    expect(task.expire).not.toHaveBeenCalled();
  });

  it('queries after an ambiguous close and then expires', async () => {
    const query = vi
      .fn()
      .mockResolvedValueOnce({ reference: 'payment-1', status: 'not_found' })
      .mockResolvedValueOnce({ reference: 'payment-1', status: 'closed' });
    const task = workflow({
      query,
      close: async () => {
        throw new Error('unknown close result');
      },
    });
    await expect(task.result).resolves.toBe('complete');
    expect(query).toHaveBeenCalledTimes(2);
    expect(task.expire).toHaveBeenCalledOnce();
  });

  it.each(['closed', 'revoked'] as const)(
    'expires an initially %s payment without closing it again',
    async (status) => {
      const task = workflow({
        query: async () => ({ reference: 'payment-1', status }),
      });

      await expect(task.result).resolves.toBe('complete');
      expect(task.close).not.toHaveBeenCalled();
      expect(task.settle).not.toHaveBeenCalled();
      expect(task.expire).toHaveBeenCalledOnce();
    },
  );

  it('settles when an ambiguous close is followed by success', async () => {
    const query = vi
      .fn()
      .mockResolvedValueOnce({ reference: 'payment-1', status: 'not_paid' })
      .mockResolvedValueOnce({ reference: 'payment-1', status: 'succeeded' });
    const task = workflow({
      query,
      close: async () => {
        throw new Error('unknown close result');
      },
    });

    await expect(task.result).resolves.toBe('complete');
    expect(query).toHaveBeenCalledTimes(2);
    expect(task.settle).toHaveBeenCalledOnce();
    expect(task.expire).not.toHaveBeenCalled();
  });

  it('rejects when the observation after an ambiguous close is uncertain', async () => {
    const query = vi
      .fn()
      .mockResolvedValueOnce({ reference: 'payment-1', status: 'not_found' })
      .mockResolvedValueOnce({ reference: 'payment-1', status: 'user_paying' });
    const task = workflow({
      query,
      close: async () => {
        throw new Error('unknown close result');
      },
    });

    await expect(task.result).rejects.toBeInstanceOf(PaymentReconciliationError);
    expect(query).toHaveBeenCalledTimes(2);
    expect(task.settle).not.toHaveBeenCalled();
    expect(task.expire).not.toHaveBeenCalled();
  });

  it('rejects an observation for another stable reference', async () => {
    const task = workflow({
      query: async () => ({ reference: 'payment-2', status: 'succeeded' }),
    });
    await expect(task.result).rejects.toBeInstanceOf(PaymentReconciliationError);
    expect(task.close).not.toHaveBeenCalled();
    expect(task.settle).not.toHaveBeenCalled();
    expect(task.expire).not.toHaveBeenCalled();
  });
});
