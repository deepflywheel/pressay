import { describe, expect, it, vi } from 'vitest';

import {
  convergeEntitlementActivation,
  decideEntitlementActivation,
  EntitlementActivationError,
} from '../src/revenuecat.js';

describe('entitlement activation workflow', () => {
  it('waits without touching product state while receipt evidence is pending', () => {
    expect(
      decideEntitlementActivation({
        waiting: true,
        candidates: [],
      }),
    ).toEqual({ kind: 'wait' });
  });

  it('classifies zero and multiple candidates explicitly', () => {
    expect(
      decideEntitlementActivation({
        waiting: false,
        candidates: [],
      }),
    ).toEqual({ kind: 'attention', reason: 'no_matching_purchase' });
    expect(
      decideEntitlementActivation({
        waiting: false,
        candidates: ['one', 'two'],
      }),
    ).toEqual({ kind: 'attention', reason: 'ambiguous_purchase' });
  });

  it('prepares provider evidence before committing the unique candidate', async () => {
    const prepare = vi.fn(async () => undefined);
    const commit = vi.fn(async () => 'processed' as const);
    await expect(
      convergeEntitlementActivation({
        prepare,
        observe: async () => ({ waiting: false, candidates: ['purchase-1'] }),
        markAttention: async () => undefined,
        commit,
      }),
    ).resolves.toBe('complete');
    expect(prepare).toHaveBeenCalledOnce();
    expect(commit).toHaveBeenCalledWith('purchase-1');
  });

  it('records attention and leaves the durable task retryable', async () => {
    const markAttention = vi.fn(async () => undefined);
    await expect(
      convergeEntitlementActivation({
        observe: async () => ({ waiting: false, candidates: [] }),
        markAttention,
        commit: async () => 'processed',
      }),
    ).resolves.toBe('retry');
    expect(markAttention).toHaveBeenCalledWith('no_matching_purchase');
  });

  it('rejects a conflicting product grant transaction', async () => {
    await expect(
      convergeEntitlementActivation({
        observe: async () => ({ waiting: false, candidates: ['purchase-1'] }),
        markAttention: async () => undefined,
        commit: async () => 'rejected',
      }),
    ).rejects.toBeInstanceOf(EntitlementActivationError);
  });
});
