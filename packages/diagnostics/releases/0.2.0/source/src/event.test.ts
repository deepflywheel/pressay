import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createDiagnosticsRecord,
  normalizeDiagnosticsEventName,
  sanitizeDiagnosticsRecord,
} from './event.js';
import { decodeDiagnosticsRecord, isDiagnosticsRecord } from './schema.js';
import { createTraceContext } from './trace.js';

test('creates the canonical serialized record with safe scalars', () => {
  const trace = createTraceContext({
    traceId: '0123456789abcdef0123456789abcdef',
    spanId: '0123456789abcdef',
  });
  const record = createDiagnosticsRecord(
    {
      eventName: 'Sync.Entity.Pull.Completed',
      msg: 'untrusted dynamic message',
      entityType: 'chat',
      entityId: 'thread-1',
      operationId: 'op-1',
      traceContext: trace,
      attrs: { safe_count: 2, utterance: '用户正文' },
    },
    {
      runtime: 'desktop-render',
      serviceName: 'df-a0002-other-product-desktop',
      serviceVersion: '0.8.0',
      time: '2026-04-14T00:00:00.000Z',
    }
  );

  assert.equal(record.msg, 'sync.entity.pull.completed');
  assert.equal(record['event.name'], 'sync.entity.pull.completed');
  assert.equal(record['entity.id'], 'thread-1');
  assert.equal(record.trace_id, trace.traceId);
  assert.deepEqual(record.attributes, { safe_count: 2 });
  assert.equal(isDiagnosticsRecord(record), true);
});

test('normalizes builder names and strictly rejects non-canonical names', () => {
  assert.equal(
    normalizeDiagnosticsEventName('[Outbox Push] Operation Failed'),
    'outbox.push.operation.failed'
  );
  assert.equal(normalizeDiagnosticsEventName('alpha..beta'), 'alpha.beta');
  const record = createDiagnosticsRecord(
    { eventName: 'trace.valid' },
    { runtime: 'test', serviceName: 'diagnostics-test' }
  );
  for (const eventName of ['Trace.Valid', '.trace.valid', 'trace..valid', 'trace.']) {
    assert.equal(
      decodeDiagnosticsRecord({ ...record, msg: eventName, 'event.name': eventName }).ok,
      false
    );
  }
});

test('keeps only a stable exception type', () => {
  const record = createDiagnosticsRecord(
    {
      eventName: 'runtime.failed',
      error: new Error('database row user-42'),
      attrs: {
        'exception.message': 'dynamic detail',
        'exception.stacktrace': 'private stack',
      },
    },
    { runtime: 'server', serviceName: 'test-server' }
  );
  const serialized = JSON.stringify(record);

  assert.equal(record['exception.type'], 'Error');
  assert.doesNotMatch(serialized, /database row|dynamic detail|private stack/);
  assert.equal(
    decodeDiagnosticsRecord({ ...record, 'exception.message': 'forbidden' }).ok,
    false
  );
  assert.equal(
    decodeDiagnosticsRecord({ ...record, 'exception.stacktrace': 'forbidden' }).ok,
    false
  );
});

test('removes credentials, query, and hash from http summaries', () => {
  const record = createDiagnosticsRecord(
    {
      eventName: 'http.client.request.completed',
      http: {
        method: 'get',
        route: '/api/v1/meetings?cursor=opaque#fragment',
        target:
          'https://user:secret@example.com/api/v1/meetings?cursor=opaque#fragment',
        statusCode: 200,
      },
    },
    { runtime: 'server', serviceName: 'df-a0002-other-product-server' }
  );

  assert.equal(record['http.request.method'], 'GET');
  assert.equal(record['url.path'], '/api/v1/meetings');
  assert.equal(record['url.full'], 'https://example.com/api/v1/meetings');
  assert.equal(isDiagnosticsRecord(record), true);
});

test('rebuild is idempotent for strict canonical records', () => {
  const record = createDiagnosticsRecord(
    {
      eventName: 'admin.http.finish',
      attrs: {
        'http.request.method': 'GET',
        'url.path': '/admin/v1/users?token=secret',
        'http.response.status_code': 200,
        'exception.type': 'RequestError',
        safe_count: 1,
      },
    },
    { runtime: 'admin', serviceName: 'df-a0001-example-product-admin' }
  );

  assert.deepEqual(sanitizeDiagnosticsRecord(record), record);
  assert.equal(record['exception.type'], 'RequestError');
  assert.deepEqual(record.attributes, { safe_count: 1 });
});

test('rejects malformed trace identifiers and unsafe serialized attributes', () => {
  const record = createDiagnosticsRecord(
    { eventName: 'trace.valid' },
    { runtime: 'test', serviceName: 'diagnostics-test' }
  );
  assert.equal(
    isDiagnosticsRecord({
      ...record,
      trace_id: 'friendly-trace-name',
      span_id: 'friendly-span-name',
    }),
    false
  );
  assert.equal(
    isDiagnosticsRecord({ ...record, attributes: { utterance: 'hello' } }),
    false
  );
});
