import type {
  LeasedBillingClaim,
  ReconciliationClaimPort,
  ReconciliationProcessorPort,
  ReconciliationRunner,
} from '../ports/reconciliation.js';
import type { BillingRuntimePort } from '../ports/runtime.js';

export interface ProcessReconciliationClaimInput<Claim> {
  readonly claim: Claim;
  readonly now: Date;
  readonly processor: ReconciliationProcessorPort<Claim>;
  readonly release: (claim: Claim) => Promise<void>;
  readonly defer?: (claim: Claim) => Promise<void>;
}

export async function processReconciliationClaim<Claim>(
  input: ProcessReconciliationClaimInput<Claim>,
): Promise<'complete' | 'retry'> {
  let result: 'complete' | 'retry';
  try {
    result = await input.processor.reconcile(input.claim, input.now);
  } catch (error) {
    if (input.defer) {
      try {
        await input.defer(input.claim);
      } catch (deferError) {
        throw new AggregateError(
          [error, deferError],
          'billing reconciliation and durable deferral both failed',
        );
      }
    }
    throw error;
  }
  if (result === 'complete') {
    await input.release(input.claim);
  } else if (input.defer) {
    await input.defer(input.claim);
  }
  return result;
}

export async function runReconciliationClaim<Claim>(input: {
  readonly claim: () => Promise<Claim | null>;
  readonly now: Date;
  readonly processor: ReconciliationProcessorPort<Claim>;
  readonly release: (claim: Claim) => Promise<void>;
  readonly defer?: (claim: Claim) => Promise<void>;
}): Promise<'not_claimed' | 'complete' | 'retry'> {
  const claim = await input.claim();
  if (claim === null) return 'not_claimed';
  return processReconciliationClaim({
    claim,
    now: input.now,
    processor: input.processor,
    release: input.release,
    ...(input.defer === undefined ? {} : { defer: input.defer }),
  });
}

export async function startReconciliationRunner<
  Claim extends LeasedBillingClaim,
>(input: {
  readonly claims: ReconciliationClaimPort<Claim>;
  readonly processor: ReconciliationProcessorPort<Claim>;
  readonly runtime: BillingRuntimePort;
  readonly intervalMs: number;
  readonly leaseMs: number;
  readonly batchSize: number;
  readonly failureThreshold: number;
  readonly onFailure?: () => void;
}): Promise<ReconciliationRunner> {
  if (
    !Number.isSafeInteger(input.intervalMs) || input.intervalMs < 1 ||
    !Number.isSafeInteger(input.leaseMs) || input.leaseMs < 1 ||
    !Number.isSafeInteger(input.batchSize) || input.batchSize < 1 ||
    !Number.isSafeInteger(input.failureThreshold) || input.failureThreshold < 1
  ) {
    throw new TypeError('invalid reconciliation runner configuration');
  }
  let healthy = false;
  let consecutiveClaimFailures = 0;
  let stopped = false;
  let active: Promise<void> | null = null;

  const reportFailure = (): void => {
    try {
      input.onFailure?.();
    } catch {
      // The durable claim remains authoritative if the alert sink fails.
    }
  };

  const processClaim = async (claim: Claim, now: Date): Promise<boolean> => {
    try {
      await processReconciliationClaim({
        claim,
        now,
        processor: input.processor,
        release: input.claims.release,
      });
      return true;
    } catch {
      return false;
    }
  };

  const run = (failStartup: boolean): Promise<void> => {
    if (stopped) return Promise.resolve();
    if (active) return active;
    const task = (async () => {
      const now = input.runtime.now();
      let claims: readonly Claim[];
      try {
        claims = await input.claims.claim({
          leaseToken: input.runtime.randomUuid(),
          now,
          leaseExpiresAt: new Date(now.getTime() + input.leaseMs),
          limit: input.batchSize,
        });
      } catch (error) {
        consecutiveClaimFailures += 1;
        healthy = consecutiveClaimFailures < input.failureThreshold;
        reportFailure();
        if (failStartup) throw error;
        return;
      }
      consecutiveClaimFailures = 0;
      healthy = true;
      const results = await Promise.all(
        claims.map((claim) => processClaim(claim, now)),
      );
      if (!results.every(Boolean)) reportFailure();
    })();
    active = task;
    void task.then(
      () => {
        if (active === task) active = null;
      },
      () => {
        if (active === task) active = null;
      },
    );
    return task;
  };

  await run(true);
  const interval = input.runtime.startInterval(
    () => void run(false),
    input.intervalMs,
  );
  return {
    isHealthy: () => healthy,
    stop: async () => {
      stopped = true;
      interval.stop();
      await active?.catch(() => undefined);
    },
  };
}
