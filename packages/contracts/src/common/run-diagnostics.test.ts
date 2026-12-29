import { expect, it, vi } from 'vitest';
import { safeDiagnostics, RunMetrics, feedbackWithDiagnostics } from './run-diagnostics.js';
import { CLIENT_ASR_DIAGNOSTICS_SCHEMA } from '../http/v1/events.contract.js';

it('bounds extension data and keeps only safe values', () => {
  expect(
    safeDiagnostics(
      JSON.parse(
        '{"schemaVersion":2,"future":{"sensorMs":12,"ready":true,"transcript":"secret","apiKey":234,"value":"secret","__proto__":{"x":1}}}',
      ),
    ),
  ).toEqual({ schemaVersion: 2, future: { sensorMs: 12, ready: true } });
  expect(safeDiagnostics({ schemaVersion: 1, deep: [[[[[[[[[[1]]]]]]]]]] })).toBeUndefined();
  expect(
    safeDiagnostics({
      schemaVersion: 1,
      groups: Array(100).fill(
        Object.fromEntries(Array.from({ length: 50 }, (_, i) => ['a'.repeat(39) + i, 12345])),
      ),
    }),
  ).toBeUndefined();
  const body = { entry: { id: 'test' } };
  expect(feedbackWithDiagnostics(body, false, { schemaVersion: 1 })).toBe(body);
  expect(
    feedbackWithDiagnostics({ entry: { text: '你'.repeat(360000) } }, true, { schemaVersion: 1 })
      .entry,
  ).not.toHaveProperty('diagnostics');
  expect(
    CLIENT_ASR_DIAGNOSTICS_SCHEMA.parse({ runDiagnostics: { schemaVersion: 1, secret: 'no' } })
      .runDiagnostics,
  ).toBeUndefined();
});
it('keeps automatic and manual attempts independent even after retry truncation', () => {
  vi.useFakeTimers();
  try {
    const metrics = new RunMetrics();
    metrics.stopAt();
    vi.advanceTimersByTime(1000);
    metrics.begin(false, 'race');
    metrics.report('grant');
    vi.advanceTimersByTime(40);
    metrics.report('request');
    vi.advanceTimersByTime(2982);
    metrics.report('request', 'error');
    for (let n = 0; n < 15; n++) {
      metrics.begin(true, 'manual');
      vi.advanceTimersByTime(5);
      metrics.report('request', n === 14 ? 'succeeded' : 'timeout');
    }
    const snapshot = metrics.snapshot()!;
    expect(snapshot.attempts).toHaveLength(12);
    expect(snapshot.attempts![0]).toMatchObject({
      atMs: 1000,
      grantMs: 40,
      requestMs: 2982,
      durationMs: 3022,
      manual: false,
      result: 'error',
    });
    expect(snapshot).toMatchObject({ retryCount: 15, retrySuccessCount: 1, trigger: 'race' });
  } finally {
    vi.useRealTimers();
  }
});
