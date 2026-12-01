import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TRACE_HEADERS,
  createChildTraceContext,
  createTraceContext,
  extractTraceContext,
  injectTraceContext,
} from './trace.js';

test('injects and extracts W3C trace headers', () => {
  const traceContext = createTraceContext();
  const headers = injectTraceContext(traceContext);
  const extracted = extractTraceContext(headers);

  assert.ok(extracted);
  assert.ok(headers[TRACE_HEADERS.traceparent]);
  assert.equal(headers[TRACE_HEADERS.traceparent]?.length, 55);
  assert.equal(extracted?.traceId, traceContext.traceId);
  assert.equal(extracted?.spanId, traceContext.spanId);
});

test('creates child trace context with same trace id and parent span id', () => {
  const parent = createTraceContext();
  const child = createChildTraceContext(parent);

  assert.equal(child.traceId, parent.traceId);
  assert.equal(child.parentSpanId, parent.spanId);
  assert.notEqual(child.spanId, parent.spanId);
});
