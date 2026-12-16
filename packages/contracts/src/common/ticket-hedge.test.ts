import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SPEECH_TICKET } from './run-phase.generated.js';
import { hedgeTicketRequest } from './ticket-hedge.js';

type Result = { ok: true; attempt: number } | { ok: false; transport: boolean; attempt: number };

const classify = (result: Result) =>
  result.ok || !result.transport ? ('settle' as const) : ('transport' as const);

interface Attempt {
  readonly timeoutMs: number;
  readonly signal: AbortSignal;
  resolve(result: Result): void;
}

function harness() {
  const attempts: Attempt[] = [];
  const send = (attempt: number, timeoutMs: number, signal: AbortSignal) =>
    new Promise<Result>((resolve) => {
      attempts.push({ timeoutMs, signal, resolve });
      signal.addEventListener('abort', () => resolve({ ok: false, transport: true, attempt }));
    });
  return { attempts, send };
}

describe('hedgeTicketRequest', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('uses the shared budget by default', () => {
    expect(SPEECH_TICKET).toEqual({
      connectTimeoutMs: 10_000,
      sonioxPrimaryConnectTimeoutMs: 2_000,
      providerCooldownMs: 60_000,
      accountWarmMs: 15_000,
      timeoutMs: 10_000,
      hedgeDelayMs: 2_500,
      maxAttempts: 3,
    });
  });

  it('returns the first answer without hedging when it is fast', async () => {
    const { attempts, send } = harness();
    const result = hedgeTicketRequest(send, { classify });
    attempts[0]!.resolve({ ok: true, attempt: 0 });
    await expect(result).resolves.toEqual({ ok: true, attempt: 0 });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(attempts).toHaveLength(1);
  });

  it('[speech.client-ticket-hedge] sends again after the hedge delay and takes the first answer, aborting the other', async () => {
    const { attempts, send } = harness();
    const result = hedgeTicketRequest(send, { classify });
    await vi.advanceTimersByTimeAsync(2_499);
    expect(attempts).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(attempts).toHaveLength(2);
    expect(attempts[1]!.timeoutMs).toBe(7_500);
    attempts[1]!.resolve({ ok: true, attempt: 1 });
    await expect(result).resolves.toEqual({ ok: true, attempt: 1 });
    expect(attempts[0]!.signal.aborted).toBe(true);
  });

  it('reports requests sent and the wait to the settled answer', async () => {
    const { attempts, send } = harness();
    const onSettled = vi.fn();
    const result = hedgeTicketRequest(send, { classify, onSettled });
    await vi.advanceTimersByTimeAsync(3_000);
    attempts[1]!.resolve({ ok: true, attempt: 1 });
    await result;

    expect(onSettled).toHaveBeenCalledExactlyOnceWith({ attempts: 2, elapsedMs: 3_000 });
  });

  it('caps attempts and shares one budget', async () => {
    const { attempts, send } = harness();
    const result = hedgeTicketRequest(send, { classify });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(attempts.map((attempt) => attempt.timeoutMs)).toEqual([10_000, 7_500, 5_000]);
    for (const [index, attempt] of attempts.entries())
      attempt.resolve({ ok: false, transport: true, attempt: index });
    await expect(result).resolves.toMatchObject({ ok: false, transport: true });
  });

  it('moves to the next attempt at once on a transport failure', async () => {
    const { attempts, send } = harness();
    const result = hedgeTicketRequest(send, { classify });
    attempts[0]!.resolve({ ok: false, transport: true, attempt: 0 });
    await vi.advanceTimersByTimeAsync(0);
    expect(attempts).toHaveLength(2);
    attempts[1]!.resolve({ ok: true, attempt: 1 });
    await expect(result).resolves.toEqual({ ok: true, attempt: 1 });
  });

  it('settles on a server rejection without retrying', async () => {
    const { attempts, send } = harness();
    const result = hedgeTicketRequest(send, { classify });
    attempts[0]!.resolve({ ok: false, transport: false, attempt: 0 });
    await expect(result).resolves.toEqual({ ok: false, transport: false, attempt: 0 });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(attempts).toHaveLength(1);
  });

  it('stops hedging once the caller cancels', async () => {
    const { attempts, send } = harness();
    const caller = new AbortController();
    const result = hedgeTicketRequest(send, { classify, signal: caller.signal });
    caller.abort();
    await expect(result).resolves.toMatchObject({ ok: false, transport: true });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(attempts).toHaveLength(1);
  });
});
