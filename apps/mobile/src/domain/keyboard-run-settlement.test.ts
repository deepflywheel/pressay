import { describe, expect, it, vi } from 'vitest';

import { settleCancelledKeyboardRequest } from './keyboard-run-settlement';

describe('键盘取消终态', () => {
  it('system abort 也产生空终态，键盘无需等轮询超时', async () => {
    const updatePhase = vi.fn(async () => undefined);
    const complete = vi.fn(async () => undefined);

    await settleCancelledKeyboardRequest({ requestId: 'run-1', updatePhase, complete });

    expect(updatePhase).toHaveBeenCalledWith('run-1', 'idle');
    expect(complete).toHaveBeenCalledWith('run-1', '', null);
    expect(updatePhase.mock.invocationCallOrder[0]).toBeLessThan(
      complete.mock.invocationCallOrder[0]!,
    );
  });
});
