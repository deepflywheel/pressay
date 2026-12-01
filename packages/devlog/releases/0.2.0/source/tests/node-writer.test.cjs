const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { createNodeDevlogWriter, ingestNodeDevlogRequest } = require('../dist/cjs/node');

const token = 'dev-token';
const headers = { 'x-deepflywheel-devlog-token': token };
const sampleEvent = {
  'schema.version': 1,
  time: '2026-05-01T00:00:00.000Z',
  level: 'info',
  msg: 'writer.test',
  'event.name': 'writer.test',
  runtime: 'test',
  'service.name': 'test-service',
  trace_id: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  span_id: 'bbbbbbbbbbbbbbbb',
};

test('writes only strict rebuilt NDJSON events', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'devlog-writer-'));
  const writer = createNodeDevlogWriter({ dir, fileName: 'test.ndjson' });
  writer(sampleEvent);
  writer({ ...sampleEvent, msg: 'unsafe dynamic message' });
  const lines = fs.readFileSync(path.join(dir, 'test.ndjson'), 'utf8').trim().split('\n');
  assert.equal(lines.length, 1);
  assert.equal(JSON.parse(lines[0])['event.name'], 'writer.test');
});

test('ingests authorized constrained records', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'devlog-ingest-'));
  const event = {
    ...sampleEvent,
    runtime: 'browser-extension-background',
    attributes: { 'ingest.source': 'browser-extension' },
  };
  const result = ingestNodeDevlogRequest(
    { body: `${JSON.stringify(event)}\n`, headers, method: 'POST' },
    {
      allowedRuntimePrefix: 'browser-extension-',
      dir,
      fileName: 'browser-extension.ndjson',
      requiredAttribute: { key: 'ingest.source', value: 'browser-extension' },
      token,
    }
  );
  assert.deepEqual(result, { ok: true, status: 202, accepted: 1 });
});

test('ingest requires a configured matching header token', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'devlog-ingest-'));
  for (const options of [
    { dir, fileName: 'events.ndjson' },
    { dir, fileName: 'events.ndjson', token },
  ]) {
    const result = ingestNodeDevlogRequest(
      { body: `${JSON.stringify(sampleEvent)}\n`, method: 'POST' },
      options
    );
    assert.deepEqual(result, { ok: false, status: 401, error: 'unauthorized' });
  }
});

test('ingest rejects runtime, app, and unknown field mismatches', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'devlog-ingest-'));
  const options = {
    allowedRuntimePrefix: 'browser-extension-',
    dir,
    fileName: 'events.ndjson',
    requiredAttribute: { key: 'ingest.source', value: 'browser-extension' },
    token,
  };
  for (const event of [
    sampleEvent,
    {
      ...sampleEvent,
      runtime: 'browser-extension-content',
      attributes: { 'ingest.source': 'mobile' },
    },
    { ...sampleEvent, token: 'top-level-secret' },
  ]) {
    const result = ingestNodeDevlogRequest(
      { body: `${JSON.stringify(event)}\n`, headers, method: 'POST' },
      options
    );
    assert.deepEqual(result, {
      ok: false,
      status: 400,
      error: 'invalid_devlog_event',
    });
  }
});

test('ingest rejects unsafe attributes rather than laundering them', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'devlog-ingest-'));
  const event = {
    ...sampleEvent,
    runtime: 'browser-extension-content',
    attributes: {
      'ingest.source': 'browser-extension',
      utterance: '用户正文',
    },
  };
  const result = ingestNodeDevlogRequest(
    { body: `${JSON.stringify(event)}\n`, headers, method: 'POST' },
    {
      dir,
      fileName: 'events.ndjson',
      requiredAttribute: { key: 'ingest.source', value: 'browser-extension' },
      token,
    }
  );
  assert.deepEqual(result, {
    ok: false,
    status: 400,
    error: 'invalid_devlog_event',
  });
  assert.equal(fs.existsSync(path.join(dir, 'events.ndjson')), false);
});

test('rotates bounded files', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'devlog-rotate-'));
  const writer = createNodeDevlogWriter({
    dir,
    fileName: 'server.ndjson',
    maxFileBytes: 1,
    maxFiles: 2,
  });
  for (const index of [1, 2, 3]) {
    writer({
      ...sampleEvent,
      'event.name': `writer.rotate.${index}`,
      msg: `writer.rotate.${index}`,
    });
  }
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(dir, 'server.ndjson'), 'utf8'))['event.name'],
    'writer.rotate.3'
  );
  assert.equal(fs.existsSync(path.join(dir, 'server.2.ndjson')), false);
});
