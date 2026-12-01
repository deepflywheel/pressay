import { test } from 'vitest';
import assert from 'node:assert/strict';
import { benchmarkUsage, retryOverheadMs } from '../../apps/server/scripts/full-race-metrics.mjs';

test('取消分支的估算与实报占比分开记账，缺失用量不能伪装为零成本', () => {
  const calls = [
    { inputTokens: 100, outputTokens: 20 },
    { inputTokens: null, outputTokens: null },
  ];
  assert.deepEqual(benchmarkUsage(calls, [{ inputTokens: 100, outputTokens: 20 }]), {
    reportedCalls: 1,
    totalCalls: 2,
    estimatedTokens: 240,
  });
  assert.equal(benchmarkUsage(calls, []).estimatedTokens, null);
  assert.deepEqual(benchmarkUsage([{ inputTokens: 0, outputTokens: 0 }], []), {
    reportedCalls: 1,
    totalCalls: 1,
    estimatedTokens: 0,
  });
  assert.equal(benchmarkUsage([], []).estimatedTokens, null);
});

test('最后一轮耗时只扣除产出结果的重试轮之前的时间', () => {
  const call = (attempt, outcome, startMs, endMs) => ({ attempt, outcome, startMs, endMs });
  // Pass the first round: no deduction, including the construction time of the prompt words before the call.
  assert.equal(retryOverheadMs([call(1, 'completed', 105, 1100)], 100), 0);
  // Single model rejected in the first round, then passed in the repair round: Start from the repair round.
  assert.equal(
    retryOverheadMs([call(1, 'completed', 100, 1500), call(2, 'completed', 1501, 2900)], 100),
    1401,
  );
  // In the racing, the first round was rejected, and the repair round was cancelled before completion. In another race, the first round was won: no deduction.
  assert.equal(
    retryOverheadMs(
      [
        call(1, 'completed', 100, 1400),
        call(2, 'cancelled', 1401, 1440),
        call(1, 'completed', 100, 1440),
      ],
      100,
    ),
    0,
  );
  // All teams in the race have entered the repair round: starting from the winning repair round.
  assert.equal(
    retryOverheadMs(
      [
        call(1, 'completed', 100, 1400),
        call(1, 'completed', 100, 1500),
        call(2, 'cancelled', 1401, 2700),
        call(2, 'completed', 1501, 2600),
      ],
      100,
    ),
    1401,
  );
  assert.equal(retryOverheadMs([], 100), 0);
});
