import { describe, expect, it } from 'vitest';

import { createSpeechSessionRateLimiter } from '../../src/modules/speech-runs/session-rate-limit.js';

describe('实时会话固定窗口限流', () => {
  it('前 120 次放行，第 121 次拒绝，retry-after 随时间下降并在 60 秒边界复位', () => {
    let now = 1_000_000;
    const limiter = createSpeechSessionRateLimiter({ now: () => now });
    for (let index = 0; index < 120; index += 1) {
      expect(limiter.consume()).toEqual({ allowed: true });
    }

    expect(limiter.consume()).toEqual({ allowed: false, retryAfterSeconds: 60 });
    now += 59_001;

    expect(limiter.consume()).toEqual({ allowed: false, retryAfterSeconds: 1 });
    now -= 58_001;

    expect(limiter.consume()).toEqual({ allowed: false, retryAfterSeconds: 1 });
    now += 59_000;

    expect(limiter.consume()).toEqual({ allowed: true });
  });

  it('不同 limiter 状态隔离，reset 清零；系统时钟回拨不会产生超过 60 秒的重试', () => {
    let now = 100_000;
    const first = createSpeechSessionRateLimiter({ maxPerMinute: 1, now: () => now });
    const second = createSpeechSessionRateLimiter({ maxPerMinute: 1, now: () => now });

    expect(first.consume()).toEqual({ allowed: true });
    expect(first.consume()).toEqual({ allowed: false, retryAfterSeconds: 60 });
    expect(second.consume()).toEqual({ allowed: true });
    now -= 30_000;

    expect(first.consume()).toEqual({ allowed: false, retryAfterSeconds: 60 });
    first.reset();

    expect(first.consume()).toEqual({ allowed: true });
  });
});
