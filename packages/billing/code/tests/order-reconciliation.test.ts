import { describe, expect, it, vi } from 'vitest';

import { reconcileOrderProjection } from '../src/index.js';

describe('order reconciliation workflow', () => {
  it('reconciles a pending projection once and reloads local state', async () => {
    const load = vi
      .fn()
      .mockResolvedValueOnce({ status: 'pending' })
      .mockResolvedValueOnce({ status: 'paid' });
    const reconcile = vi.fn(async () => undefined);

    await expect(
      reconcileOrderProjection({
        load,
        shouldReconcile: (projection) => projection.status === 'pending',
        reconcile,
      }),
    ).resolves.toEqual({ status: 'paid' });

    expect(reconcile).toHaveBeenCalledOnce();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('returns the current local projection when active reconciliation fails', async () => {
    const pending = { status: 'pending' };
    const load = vi.fn(async () => pending);

    await expect(
      reconcileOrderProjection({
        load,
        shouldReconcile: () => true,
        reconcile: async () => {
          throw new Error('provider unavailable');
        },
      }),
    ).resolves.toBe(pending);

    expect(load).toHaveBeenCalledOnce();
  });

  it('does not reconcile a terminal local projection', async () => {
    const reconcile = vi.fn(async () => undefined);
    await expect(
      reconcileOrderProjection({
        load: async () => ({ status: 'paid' }),
        shouldReconcile: (projection) => projection.status === 'pending',
        reconcile,
      }),
    ).resolves.toEqual({ status: 'paid' });
    expect(reconcile).not.toHaveBeenCalled();
  });
});
