import { afterEach, describe, expect, it, vi } from 'vitest';

import type { LlmRequest } from '../src/contract.js';
import {
  createStreamCallSignal,
  nextStreamEvent,
} from '../src/providers/protocol.js';

const REQUEST: LlmRequest = {
  messages: [{ role: 'user', content: 'test' }],
};

describe('stream call timeout', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('limits each provider-silent interval instead of total stream duration', () => {
    vi.useFakeTimers();
    const call = createStreamCallSignal(REQUEST, 30);

    call.arm();
    vi.advanceTimersByTime(20);
    call.disarm();
    call.arm();
    vi.advanceTimersByTime(20);
    call.disarm();

    expect(call.signal.aborted).toBe(false);

    call.arm();
    vi.advanceTimersByTime(30);

    expect(call.signal.aborted).toBe(true);
    expect(call.abortError()).toMatchObject({
      code: 'timeout',
      retryable: true,
    });
  });

  it('does not count consumer processing time after an event arrives', async () => {
    vi.useFakeTimers();
    const call = createStreamCallSignal(REQUEST, 30);
    const iterator: AsyncIterator<string> = {
      next: async () => ({ done: false, value: 'delta' }),
    };

    await expect(nextStreamEvent(iterator, call)).resolves.toEqual({
      done: false,
      value: 'delta',
    });
    vi.advanceTimersByTime(60);

    expect(call.signal.aborted).toBe(false);
  });

  it('keeps caller cancellation distinct from provider silence', () => {
    const controller = new AbortController();
    const call = createStreamCallSignal(
      { ...REQUEST, signal: controller.signal },
      30,
    );

    call.arm();
    controller.abort();

    expect(call.signal.aborted).toBe(true);
    expect(call.abortError()).toMatchObject({
      code: 'aborted',
      retryable: false,
    });
    call.dispose();
  });
});
