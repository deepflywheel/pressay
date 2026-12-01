import { describe, expect, it } from 'vitest';

import { createKeyedRateLimiter } from '../../../src/platform/http/keyed-rate-limit.js';

describe('公开写端点固定窗口限流', () => {
  it('同一 key 前 20 次放行，第 21 次拒绝，并在精确 60 秒边界恢复', () => {
    let now = 5_000_000;
    const limiter = createKeyedRateLimiter({ now: () => now });
    for (let index = 0; index < 20; index += 1) {
      expect(limiter.consume('203.0.113.1')).toEqual({ allowed: true });
    }

    expect(limiter.consume('203.0.113.1')).toEqual({
      allowed: false,
      retryAfterSeconds: 60,
    });
    now += 59_001;

    expect(limiter.consume('203.0.113.1')).toEqual({
      allowed: false,
      retryAfterSeconds: 1,
    });
    now -= 58_001;

    expect(limiter.consume('203.0.113.1')).toEqual({
      allowed: false,
      retryAfterSeconds: 1,
    });
    now += 59_000;

    expect(limiter.consume('203.0.113.1')).toEqual({ allowed: true });
  });

  it('key 之间互不影响，时钟回拨也不会扩大重试时间', () => {
    let now = 100_000;
    const limiter = createKeyedRateLimiter({ maxPerMinute: 1, now: () => now });

    expect(limiter.consume('first')).toEqual({ allowed: true });
    expect(limiter.consume('first')).toEqual({ allowed: false, retryAfterSeconds: 60 });
    expect(limiter.consume('second')).toEqual({ allowed: true });
    now -= 30_000;

    expect(limiter.consume('first')).toEqual({ allowed: false, retryAfterSeconds: 60 });
  });
});
