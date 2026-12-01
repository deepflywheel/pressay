// Production alert metric channel
// EMF structure, dimension closure, non-production silence, write failure without overflow.

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  recordAlarmMetric,
  setAlarmMetricSinkForTesting,
} from '../../src/platform/alarm-metrics.js';

afterEach(() => {
  setAlarmMetricSinkForTesting(null);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('EMF 单行记录', () => {
  it('按 CloudWatch Embedded Metric Format 写一行：命名空间、维度集、计数单位与值 1', () => {
    const lines: string[] = [];
    setAlarmMetricSinkForTesting((line) => lines.push(line));
    recordAlarmMetric('LlmRaceCall', { Side: 'race', Outcome: 'failed' }, 1_700_000_000_000);

    expect(lines).toHaveLength(1);
    expect(lines[0]!.endsWith('\n')).toBe(true);
    expect(lines[0]!.trimEnd().includes('\n')).toBe(false);
    expect(JSON.parse(lines[0]!)).toEqual({
      _aws: {
        Timestamp: 1_700_000_000_000,
        CloudWatchMetrics: [
          {
            Namespace: 'DeepFlywheel/Pressay',
            Dimensions: [['Side', 'Outcome']],
            Metrics: [{ Name: 'LlmRaceCall', Unit: 'Count' }],
          },
        ],
      },
      Side: 'race',
      Outcome: 'failed',
      LlmRaceCall: 1,
    });
  });

  it('维度值不在闭集内或缺维度即丢弃，不写出任何动态文本', () => {
    const lines: string[] = [];
    setAlarmMetricSinkForTesting((line) => lines.push(line));
    recordAlarmMetric('MailDelivery', { Outcome: 'user@example.com' as never });
    recordAlarmMetric('LlmRaceCall', { Side: 'primary' } as never);

    expect(lines).toEqual([]);
  });

  it('非生产不输出；生产写 stdout，写失败不外溢到业务', () => {
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    vi.stubEnv('NODE_ENV', 'test');
    recordAlarmMetric('VoiceFlow', { Outcome: 'completed' });

    expect(write).not.toHaveBeenCalled();

    vi.stubEnv('NODE_ENV', 'production');
    recordAlarmMetric('VoiceFlow', { Outcome: 'completed' });

    expect(write).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(write.mock.calls[0]![0]))).toMatchObject({
      VoiceFlow: 1,
      Outcome: 'completed',
    });

    write.mockImplementation(() => {
      throw new Error('EPIPE');
    });

    expect(() => recordAlarmMetric('VoiceFlow', { Outcome: 'failed' })).not.toThrow();
  });
});

it('百炼第三路写出独立指标', () => {
  const lines: string[] = [];
  setAlarmMetricSinkForTesting((line) => lines.push(line));
  recordAlarmMetric('LlmRaceCall', { Side: 'bailian', Outcome: 'failed' });

  expect(JSON.parse(lines[0]!)).toMatchObject({
    Side: 'bailian',
    Outcome: 'failed',
    LlmRaceCall: 1,
  });
});
