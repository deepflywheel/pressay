import { describe, expect, it } from 'vitest';
import { format as formatHelp } from '../../src/content/help';
import { interpolate as interpolatePricing } from '../../src/content/pricing';

describe('文案模板生产函数', () => {
  it('替换已知占位符并显式保留未知占位符', () => {
    expect(formatHelp('{known}/{unknown}', { known: 'help' })).toBe('help/{unknown}');
    expect(interpolatePricing('{known}/{unknown}', { known: 'pricing' })).toBe('pricing/{unknown}');
  });
});
