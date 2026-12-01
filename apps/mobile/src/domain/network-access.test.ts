import { describe, expect, it } from 'vitest';

import { networkAccessBlocked } from './network-access';

describe('联网许可判据', () => {
  it('系统说受限且请求出不去才拦', () => {
    expect(networkAccessBlocked('restricted', 'no-response')).toBe(true);
  });

  it('选了「WLAN」又连着 WLAN：受限但能联网，不拦', () => {
    expect(networkAccessBlocked('restricted', 'reachable')).toBe(false);
  });

  it('系统询问框还没答（读数未知）且请求出不去：同样拦，垫在询问框后面的是本页', () => {
    expect(networkAccessBlocked('unknown', 'no-response')).toBe(true);
    expect(networkAccessBlocked('unknown', 'reachable')).toBe(false);
  });

  it('没有许可限制的断网不归这一页管', () => {
    expect(networkAccessBlocked('allowed', 'no-response')).toBe(false);
    expect(networkAccessBlocked(undefined, 'no-response')).toBe(false);
    expect(networkAccessBlocked('pending', 'no-response')).toBe(false);
  });
});
