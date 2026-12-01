import { describe, expect, it, vi } from 'vitest';

import {
  runReconciliationClaim,
  startReconciliationRunner,
  type BillingRuntimePort,
} from '../src/index.js';

const NOW = new Date('2028-01-01T00:00:00.000Z');

interface Claim {
  readonly id: string;
  readonly leaseToken: string;
}

function controlledRuntime() {
  let intervalOperation: (() => void) | undefined;
  const stopInterval = vi.fn();
  const runtime: BillingRuntimePort = {
    now: () => NOW,
    randomUuid: vi.fn(() => '11111111-1111-4111-8111-111111111111'),
    startInterval: vi.fn((operation) => {
      intervalOperation = operation;
      return { stop: stopInterval };
    }),
  };
  return {
    runtime,
    stopInterval,
    sweep: () => {
      if (!intervalOperation) throw new Error('runner interval not started');
      intervalOperation();
    },
  };
}

describe('reconciliation runner', () => {
  it('uses the same claim processor for an explicit subject reconciliation', async () => {
    const claim = { id: 'claim-1', leaseToken: 'lease-1' };
    const release = vi.fn(async () => undefined);
    const processor = {
      reconcile: vi.fn(async () => 'complete' as const),
    };

    await expect(
      runReconciliationClaim({
        claim: async () => claim,
        now: NOW,
        processor,
        release,
      }),
    ).resolves.toBe('complete');

    expect(processor.reconcile).toHaveBeenCalledWith(claim, NOW);
    expect(release).toHaveBeenCalledWith(claim);
  });

  it('durably defers an explicit subject after processor failure', async () => {
    const claim = { id: 'claim-1', leaseToken: 'lease-1' };
    const failure = new Error('provider unavailable');
    const defer = vi.fn(async () => undefined);

    await expect(
      runReconciliationClaim({
        claim: async () => claim,
        now: NOW,
        processor: { reconcile: async () => Promise.reject(failure) },
        release: async () => undefined,
        defer,
      }),
    ).rejects.toBe(failure);

    expect(defer).toHaveBeenCalledWith(claim);
  });

  it('reports a release failure while keeping claim infrastructure healthy', async () => {
    const controlled = controlledRuntime();
    const release = vi.fn(async () => {
      throw new Error('database unavailable');
    });
    const onFailure = vi.fn();
    const runner = await startReconciliationRunner<Claim>({
      claims: {
        claim: async (input) => [{ id: 'claim-1', leaseToken: input.leaseToken }],
        release,
      },
      processor: { reconcile: async () => 'complete' },
      runtime: controlled.runtime,
      intervalMs: 1_000,
      leaseMs: 2_000,
      batchSize: 5,
      failureThreshold: 3,
      onFailure,
    });

    expect(runner.isHealthy()).toBe(true);
    expect(release).toHaveBeenCalledOnce();
    expect(onFailure).toHaveBeenCalledOnce();
    await runner.stop();
  });

  it('stops scheduling immediately and waits for the active sweep', async () => {
    const controlled = controlledRuntime();
    let sweepCount = 0;
    let finishProcessing: (() => void) | undefined;
    let markProcessingStarted: (() => void) | undefined;
    const processingStarted = new Promise<void>((resolve) => {
      markProcessingStarted = resolve;
    });
    const processing = new Promise<void>((resolve) => {
      finishProcessing = resolve;
    });
    const claim = vi.fn(async (input) => {
      sweepCount += 1;
      return sweepCount === 1 ? [] : [{ id: 'claim-1', leaseToken: input.leaseToken }];
    });
    const release = vi.fn(async () => undefined);
    const runner = await startReconciliationRunner<Claim>({
      claims: { claim, release },
      processor: {
        async reconcile() {
          markProcessingStarted?.();
          await processing;
          return 'complete';
        },
      },
      runtime: controlled.runtime,
      intervalMs: 1_000,
      leaseMs: 2_000,
      batchSize: 5,
      failureThreshold: 3,
    });

    controlled.sweep();
    await processingStarted;
    const stopped = runner.stop();
    const stopCompleted = vi.fn();
    void stopped.then(stopCompleted);
    await Promise.resolve();

    expect(controlled.stopInterval).toHaveBeenCalledOnce();
    expect(stopCompleted).not.toHaveBeenCalled();
    controlled.sweep();
    expect(claim).toHaveBeenCalledTimes(2);

    finishProcessing?.();
    await stopped;
    expect(stopCompleted).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();

    controlled.sweep();
    await Promise.resolve();
    expect(claim).toHaveBeenCalledTimes(2);
  });

  it('fails at the claim threshold and recovers on a later claim sweep', async () => {
    const controlled = controlledRuntime();
    let sweeps = 0;
    const claim = vi.fn(async () => {
      sweeps += 1;
      if (sweeps >= 2 && sweeps <= 4) {
        throw new Error('database unavailable');
      }
      return [];
    });
    const onFailure = vi.fn();
    const runner = await startReconciliationRunner<Claim>({
      claims: { claim, release: async () => undefined },
      processor: { reconcile: async () => 'complete' },
      runtime: controlled.runtime,
      intervalMs: 1_000,
      leaseMs: 2_000,
      batchSize: 5,
      failureThreshold: 3,
      onFailure,
    });

    expect(runner.isHealthy()).toBe(true);
    controlled.sweep();
    await vi.waitFor(() => expect(onFailure).toHaveBeenCalledTimes(1));
    expect(runner.isHealthy()).toBe(true);

    controlled.sweep();
    await vi.waitFor(() => expect(onFailure).toHaveBeenCalledTimes(2));
    expect(runner.isHealthy()).toBe(true);

    controlled.sweep();
    await vi.waitFor(() => expect(onFailure).toHaveBeenCalledTimes(3));
    expect(runner.isHealthy()).toBe(false);

    controlled.sweep();
    await vi.waitFor(() => expect(claim).toHaveBeenCalledTimes(5));
    await vi.waitFor(() => expect(runner.isHealthy()).toBe(true));
    await runner.stop();
  });
});
