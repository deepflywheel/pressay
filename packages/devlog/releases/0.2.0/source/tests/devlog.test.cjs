const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const {
  createDevlogLogger,
  createDevlogRecord,
  createLocalDevlogBridgeWriter,
  createMemoryDevlogWriter,
  createRootTraceContext,
  formatTraceparent,
  parseTraceparent,
} = require('..');

function event(name = 'bridge.writer.test') {
  return createDevlogRecord(
    { eventName: name },
    {
      runtime: 'test',
      serviceName: 'devlog-test',
      time: '2026-05-01T00:00:00.000Z',
    }
  );
}

test('formats and parses W3C traceparent headers', () => {
  const trace = createRootTraceContext();
  const parsed = parseTraceparent(formatTraceparent(trace), 'vendor=value');
  assert.equal(parsed.traceId, trace.traceId);
  assert.equal(parsed.spanId, trace.spanId);
});

test('logger emits strict records and memory writer rejects unsafe records', () => {
  const memory = createMemoryDevlogWriter(1);
  const logger = createDevlogLogger({
    serviceName: 'test-service',
    runtime: 'test',
    writer: memory.writer,
  });
  const emitted = logger.info('Test.Event', 'private dynamic message', {
    result_count: 1,
    utterance: '用户正文',
  });
  memory.writer({ ...emitted, msg: 'not canonical' });

  assert.equal(emitted.msg, 'test.event');
  assert.deepEqual(emitted.attributes, { result_count: 1 });
  assert.equal(memory.getRecords().length, 1);
  assert.deepEqual(memory.getStats(), { accepted: 1, dropped: 0, rejected: 1 });
});

test('local bridge is disabled by default', async () => {
  let calls = 0;
  const bridge = createLocalDevlogBridgeWriter({
    fetchImpl: async () => {
      calls += 1;
    },
    url: 'http://127.0.0.1:10017/devlog',
  });
  bridge.writer(event());
  await bridge.flush();
  assert.equal(calls, 0);
  assert.equal(bridge.getQueueSize(), 0);
});

test('local bridge rebuilds strict records before sending', async () => {
  const requests = [];
  const bridge = createLocalDevlogBridgeWriter({
    enabled: true,
    fetchImpl: async (input, init) => requests.push({ input, init }),
    flushDelayMs: 10_000,
    token: 'dev-token',
    url: 'http://127.0.0.1:10017/devlog',
  });
  bridge.writer(event());
  bridge.writer({ ...event('bridge.writer.unsafe'), attributes: { utterance: 'hello' } });
  await bridge.flush();

  assert.equal(requests.length, 1);
  assert.equal(requests[0].input, 'http://127.0.0.1:10017/devlog');
  assert.equal(
    requests[0].init.headers['x-deepflywheel-devlog-token'],
    'dev-token'
  );
  assert.equal(JSON.parse(requests[0].init.body.trim()).msg, 'bridge.writer.test');
  assert.equal(bridge.getStats().accepted, 1);
  assert.equal(bridge.getStats().safetyRejected, 1);
});

test('local bridge rejects public destinations and LAN without a token', async () => {
  for (const url of [
    'https://telemetry.example.com/devlog',
    'http://192.168.1.20:10017/devlog',
    'http://127.0.0.1:10017/devlog?token=secret',
  ]) {
    let calls = 0;
    const bridge = createLocalDevlogBridgeWriter({
      enabled: true,
      fetchImpl: async () => {
        calls += 1;
      },
      url,
    });
    bridge.writer(event());
    await bridge.flush();
    assert.equal(calls, 0, url);
    assert.equal(bridge.getStats().configurationRejected, 1, url);
  }
});

test('local bridge permits private LAN only with a header token', async () => {
  const requests = [];
  const bridge = createLocalDevlogBridgeWriter({
    enabled: true,
    fetchImpl: async (input, init) => requests.push({ input, init }),
    flushDelayMs: 10_000,
    token: 'lan-token',
    tokenHeaderName: 'x-product-devlog-token',
    url: 'http://192.168.1.20:10017/devlog',
  });
  bridge.writer(event('bridge.lan.test'));
  await bridge.flush();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].init.headers['x-product-devlog-token'], 'lan-token');
});

test('local bridge keeps queue and retries bounded', async () => {
  let attempts = 0;
  const bridge = createLocalDevlogBridgeWriter({
    batchSize: 1,
    enabled: true,
    fetchImpl: async () => {
      attempts += 1;
      return attempts === 1 ? { ok: false, status: 503 } : { ok: true };
    },
    flushDelayMs: 10_000,
    maxQueueSize: 1,
    retryDelayMs: 10_000,
    url: 'http://127.0.0.1:10017/devlog',
  });
  bridge.writer(event('bridge.retry.first'));
  bridge.writer(event('bridge.retry.second'));
  await bridge.flush();
  assert.equal(bridge.getQueueSize(), 1);
  assert.equal(bridge.getStats().rejected, 1);
  assert.equal(bridge.getStats().retried, 1);
  await bridge.flush();
  assert.equal(bridge.getQueueSize(), 0);
  assert.equal(bridge.getStats().accepted, 1);
});

test('strict Control Plane invariants stay aligned with implementation', () => {
  const docsDir = path.resolve(process.cwd(), '../../../packages/diagnostics');
  const model = fs.readFileSync(path.join(docsDir, 'model.md'), 'utf8');
  const safety = fs.readFileSync(path.join(docsDir, 'safety.md'), 'utf8');
  const devlogProfile = fs.readFileSync(path.join(docsDir, '../devlog/devlog.md'), 'utf8');
  assert.match(model, /schema v1/);
  assert.match(model, /exception\.type/);
  assert.doesNotMatch(model, /exception\.message|exception\.stacktrace/);
  assert.match(safety, /受控 key 类别/);
  assert.match(devlogProfile, /公网目的地不在授权范围/);
});
