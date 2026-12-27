/**
 * Generate CloudWatch metrics.
 *
 * Write a line of CloudWatch Embedded Metric Format JSON for each release count to stdout, driven by container logs.
 * CloudWatch automatically generates metrics; no AWS API calls are made on the request path. The metric names and dimensions are only derived from the following closed set.
 * No account, request, address, or dynamic error text carried. Not for production use; alerts only for production scenarios.
 */

export const ALARM_METRIC_NAMESPACE = 'DeepFlywheel/Pressay';

export const ALARM_METRICS = {
  MailDelivery: { Outcome: ['attempted', 'fallback', 'failed'] },
  LlmRegionFallback: { Outcome: ['succeeded', 'failed'] },
  LlmRaceCall: {
    Side: ['primary', 'race', 'bailian', 'additional'],
    Outcome: ['completed', 'failed'],
  },
  SpeechGrant: { Outcome: ['issued', 'failed'] },
  SpeechFileGrant: { Outcome: ['failed'] },
  TranscriptRejected: {},
  VoiceFlow: { Outcome: ['completed', 'degraded', 'failed'] },
  SpeechConnectFailed: { Provider: ['soniox', 'bailian', 'other'] },
  RunFailed: { Stage: ['file_asr', 'realtime_asr', 'other'] },
  SpeechFileFailed: { Provider: ['elevenlabs'] },
  RealtimeAsrFailed: { Outcome: ['recovered', 'failed', 'other'] },
  WebsitePageViews: {},
  WebsiteDownloadClicks: {},
} as const satisfies Record<string, Record<string, readonly string[]>>;

export type AlarmMetricName = keyof typeof ALARM_METRICS;
export type AlarmMetricDimensions<N extends AlarmMetricName> = {
  readonly [K in keyof (typeof ALARM_METRICS)[N]]: (typeof ALARM_METRICS)[N][K] extends readonly (infer V)[]
    ? V
    : never;
};

type AlarmMetricSink = (line: string) => void;

let testSink: AlarmMetricSink | null = null;

function currentSink(): AlarmMetricSink | null {
  if (testSink) return testSink;
  if (process.env.NODE_ENV !== 'production') return null;
  return (line) => {
    process.stdout.write(line);
  };
}

/** Release count; if the dimension is not within the closed set, it will be discarded. The failure to write to stdout should not affect the business results. */
export function recordAlarmMetric<N extends AlarmMetricName>(
  name: N,
  dimensions: AlarmMetricDimensions<N>,
  now: number = Date.now(),
  count: number = 1,
): void {
  const sink = currentSink();
  if (!sink || !Number.isSafeInteger(count) || count < 1) return;
  const allowed = ALARM_METRICS[name] as Record<string, readonly string[]>;
  const keys = Object.keys(allowed);
  const values = dimensions as Record<string, string>;
  if (Object.keys(values).length !== keys.length) return;
  if (!keys.every((key) => allowed[key]!.includes(values[key]!))) return;
  const record = {
    _aws: {
      Timestamp: now,
      CloudWatchMetrics: [
        {
          Namespace: ALARM_METRIC_NAMESPACE,
          Dimensions: [keys],
          Metrics: [{ Name: name, Unit: 'Count' }],
        },
      ],
    },
    ...Object.fromEntries(keys.map((key) => [key, values[key]])),
    [name]: count,
  };
  try {
    sink(`${JSON.stringify(record)}\n`);
  } catch {
    // If the pipeline is broken or the stdout is unwriteable, discard this item, with an alert for data processing deficiency.
  }
}

/** For testing only: captures the written EMF lines; reverts to production behavior by passing null. */
export function setAlarmMetricSinkForTesting(sink: AlarmMetricSink | null): void {
  testSink = sink;
}
