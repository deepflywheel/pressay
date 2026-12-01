import { afterAll, beforeEach } from 'vitest';

import { setAlarmMetricSinkForTesting } from '../../src/platform/alarm-metrics.js';

interface EmfRecord {
  readonly _aws: {
    readonly CloudWatchMetrics: readonly [
      {
        readonly Dimensions: readonly [readonly string[]];
        readonly Metrics: readonly [{ readonly Name: string }];
      },
    ];
  };
  readonly [key: string]: unknown;
}

/** Capture production alert metrics in this test file; clear them before each scenario and restore production behavior after completion. */
export function captureAlarmMetrics(): {
  readonly lines: () => readonly EmfRecord[];
  readonly counts: () => readonly (readonly [string, Record<string, string>])[];
} {
  const lines: EmfRecord[] = [];
  beforeEach(() => {
    lines.length = 0;
    setAlarmMetricSinkForTesting((line) => {
      lines.push(JSON.parse(line) as EmfRecord);
    });
  });
  afterAll(() => setAlarmMetricSinkForTesting(null));
  return {
    lines: () => lines,
    counts: () =>
      lines.map((record) => {
        const directive = record._aws.CloudWatchMetrics[0];
        const name = directive.Metrics[0].Name;
        const dimensions = Object.fromEntries(
          directive.Dimensions[0].map((key) => [key, String(record[key])]),
        );
        return [name, dimensions] as const;
      }),
  };
}
