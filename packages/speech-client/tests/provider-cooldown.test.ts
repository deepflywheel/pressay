import { expect, it, vi } from 'vitest';
import { ProviderCooldown } from '../src/provider-cooldown.js';

it('首选失败后仅同账户自动路由避让，手选、换号、超时或清场不受影响', () => {
  vi.useFakeTimers();
  try {
    const hint = new ProviderCooldown(60000);
    hint.remember('a', 'soniox');
    expect(hint.current('a')).toBe('soniox');
    expect(hint.current('a', 'soniox')).toBeUndefined();
    expect(hint.current('b')).toBeUndefined();
    vi.advanceTimersByTime(60000);
    expect(hint.current('a')).toBeUndefined();
    hint.remember('a', 'bailian');
    hint.clear();
    expect(hint.current('a')).toBeUndefined();
  } finally {
    vi.useRealTimers();
  }
});
