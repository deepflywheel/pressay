import fs from 'node:fs';
import path from 'node:path';

export async function writeDevlogReplayFixture(directory) {
  const { createDevlogRecord } = await import('@deepflywheel/devlog');
  const traceId = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  const operationId = 'voice-replay-1';
  const specs = [
    {
      time: '2026-08-12T01:00:00.000Z',
      runtime: 'desktop-main',
      serviceName: 'pressay-desktop',
      eventName: 'voice.run.phase.changed',
      spanId: '1000000000000001',
      attrs: { 'voice.previous_phase': 'idle', 'voice.current_phase': 'starting' },
    },
    {
      time: '2026-08-12T01:00:00.120Z',
      runtime: 'desktop-main',
      serviceName: 'pressay-desktop',
      eventName: 'voice.runtime.connections_ready',
      spanId: '1000000000000002',
      parentSpanId: '1000000000000001',
      durationMs: 120,
      attrs: { 'voice.queued_count': 4, 'voice.stop_before_ready': false },
    },
    {
      time: '2026-08-12T01:00:00.180Z',
      runtime: 'server',
      serviceName: 'pressay-server',
      eventName: 'voice.flow.started',
      spanId: '1000000000000003',
      parentSpanId: '1000000000000002',
      attrs: { 'voice.provider': 'soniox' },
    },
    {
      time: '2026-08-12T01:00:02.400Z',
      runtime: 'server',
      serviceName: 'pressay-server',
      eventName: 'voice.flow.completed',
      spanId: '1000000000000003',
      parentSpanId: '1000000000000002',
      durationMs: 2220,
      attrs: { 'voice.word_count': 8 },
    },
    {
      time: '2026-08-12T01:00:02.520Z',
      runtime: 'desktop-main',
      serviceName: 'pressay-desktop',
      eventName: 'voice.delivery.completed',
      spanId: '1000000000000004',
      parentSpanId: '1000000000000003',
      durationMs: 120,
      decision: 'inserted',
      attrs: { 'voice.delivery_outcome': 'inserted' },
    },
  ];
  const records = specs.map(({ time, runtime, serviceName, spanId, parentSpanId, ...event }) =>
    createDevlogRecord(
      {
        ...event,
        msg: event.eventName,
        operationId,
        traceContext: { traceId, spanId, ...(parentSpanId ? { parentSpanId } : {}) },
      },
      { runtime, serviceName, serviceVersion: 'qa', time },
    ),
  );

  fs.rmSync(directory, { recursive: true, force: true });
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(
    path.join(directory, 'voice.ndjson'),
    `${records.map((record) => JSON.stringify(record)).join('\n')}\n`,
  );
}
