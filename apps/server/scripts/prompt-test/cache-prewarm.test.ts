import { describe, expect, it } from 'vitest';
import { isolatedSystem, summary, usageCost } from './cache-prewarm.mjs';
import type { PriceRow } from '../../src/data-access/model-price.repository.js';
const price: PriceRow = {
  id: 'test',
  capability: 'llm',
  model: 'test',
  unit: 'token',
  inputUsdMicrosPerMillion: 2200000,
  cacheReadInputUsdMicrosPerMillion: 110000,
  cacheWriteInputUsdMicrosPerMillion: 2750000,
  outputUsdMicrosPerMillion: 11000000,
  usdMicrosPerUnit: null,
  effectiveAt: '2026-10-29T00:00:00Z',
};
describe('固定前缀预热实验统计', () => {
  it('普通输入、缓存读写及输出分别计费，缺失用量不能冒充零', () => {
    expect(
      usageCost(
        { inputTokens: 2, cacheReadInputTokens: 0, cacheWriteInputTokens: 6511, outputTokens: 21 },
        price,
      ),
    ).toBe(0.018141);
    expect(
      usageCost(
        { inputTokens: 2, cacheReadInputTokens: 6511, cacheWriteInputTokens: 0, outputTokens: 21 },
        price,
      ),
    ).toBe(0.000952);
    expect(usageCost({ inputTokens: 2, outputTokens: 21 }, price)).toBeNull();
    expect(usageCost(null, price)).toBeNull();
  });
  it('偶数中位数取平均，小样本 P95 不插值，空样本不伪造零', () => {
    expect(summary([10, 40, 20, 30])).toEqual({ count: 4, medianMs: 25, p95Ms: 40 });
    expect(summary([])).toEqual({ count: 0, medianMs: null, p95Ms: null });
  });
  it('同臂前缀完全一致，跨臂在第一个缓存块之前隔离', () => {
    const content = '固定规则'.repeat(3000);

    expect(isolatedSystem(content, 'one')).toBe(isolatedSystem(content, 'one'));
    expect(isolatedSystem(content, 'one').slice(0, 100)).not.toBe(
      isolatedSystem(content, 'two').slice(0, 100),
    );
    expect(isolatedSystem(content, 'one').endsWith(content)).toBe(true);
  });
});
