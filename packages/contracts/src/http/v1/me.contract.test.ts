import { expect, it } from 'vitest';

import { USAGE_STATS_SCHEMA } from './me.contract.js';

it('账户统计兼容旧响应，缺少累计口述时长时保留未知，不能补成零', () => {
  const legacy = { totalRuns: 1, totalWords: 45, secondsSaved: 30, averageWordsPerMinute: 89.7 };

  expect(USAGE_STATS_SCHEMA.parse(legacy)).toEqual(legacy);
  expect(USAGE_STATS_SCHEMA.parse({ ...legacy, totalDurationMs: 30_100 })).toEqual({
    ...legacy,
    totalDurationMs: 30_100,
  });
  expect(USAGE_STATS_SCHEMA.parse({ ...legacy, totalDurationMs: 0 }).totalDurationMs).toBe(0);
  for (const totalDurationMs of [-1, 1.5, null, '30100']) {
    expect(USAGE_STATS_SCHEMA.safeParse({ ...legacy, totalDurationMs }).success).toBe(false);
  }
});
