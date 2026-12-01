import { describe, expect, it, vi } from 'vitest';

import { FinancialSettlementError, settleFinancialObservation } from '../src/index.js';

describe('financial settlement workflow', () => {
  it('commits an observation bound to the same stable reference', async () => {
    const commit = vi.fn(async () => 'processed' as const);
    await expect(
      settleFinancialObservation({
        context: { checkoutId: 'checkout-1' },
        observation: { checkoutId: 'checkout-1' },
        referenceOfContext: (value) => value.checkoutId,
        referenceOfObservation: (value) => value.checkoutId,
        commit,
      }),
    ).resolves.toBe('processed');
    expect(commit).toHaveBeenCalledOnce();
  });

  it('rejects a mismatched observation before the product transaction', async () => {
    const commit = vi.fn(async () => 'processed' as const);
    await expect(
      settleFinancialObservation({
        context: { checkoutId: 'checkout-1' },
        observation: { checkoutId: 'checkout-2' },
        referenceOfContext: (value) => value.checkoutId,
        referenceOfObservation: (value) => value.checkoutId,
        commit,
      }),
    ).rejects.toMatchObject<Partial<FinancialSettlementError>>({
      reason: 'reference_mismatch',
    });
    expect(commit).not.toHaveBeenCalled();
  });

  it('turns a product-side conflict into a closed workflow error', async () => {
    await expect(
      settleFinancialObservation({
        context: { checkoutId: 'checkout-1' },
        observation: { checkoutId: 'checkout-1' },
        referenceOfContext: (value) => value.checkoutId,
        referenceOfObservation: (value) => value.checkoutId,
        commit: async () => 'rejected',
      }),
    ).rejects.toMatchObject<Partial<FinancialSettlementError>>({
      reason: 'commit_rejected',
    });
  });
});
