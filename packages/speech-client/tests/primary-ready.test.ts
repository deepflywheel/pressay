import { expect, it, vi } from 'vitest';
import { awaitPrimarySpeechReady } from '../src/primary-ready.js';

it.each([
  ['soniox', 10_000, 2_000],
  ['bailian', 10_000, 5_000],
  ['soniox', 600, 300],
  ['bailian', 600, 300],
] as const)(
  '%s 主通道剩余 %i 毫秒预算时在 %i 毫秒超时，为备用连接留出时间',
  async (provider, remaining, limit) => {
    vi.useFakeTimers();
    try {
      const ready = new Promise<void>(() => {});
      const failed = vi.fn();
      const attempt = awaitPrimarySpeechReady(ready, remaining, provider).catch(failed);
      await vi.advanceTimersByTimeAsync(limit - 1);
      expect(failed).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      await attempt;
      expect(failed).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ name: 'TimeoutError' }),
      );
    } finally {
      vi.useRealTimers();
    }
  },
);
