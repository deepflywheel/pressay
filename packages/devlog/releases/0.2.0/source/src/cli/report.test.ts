import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDevlogRecord, type DevlogRecord } from '../index.js';
import {
  DevlogReadError,
  readDevlogDataset,
  readDevlogEntries,
  resolveDevlogDir,
} from './io.js';
import {
  buildTraceReport,
  filterEntriesByEntity,
  filterEntriesByTrace,
  formatTraceReport,
  formatTraceTimeline,
} from './report.js';
import { loadDevlogReporter } from './reporter.js';

const TRACE_ID = '0123456789abcdef0123456789abcdef';
const SPAN_ID = '0123456789abcdef';

function record(
  eventName: string,
  time: string,
  patch: Partial<Parameters<typeof createDevlogRecord>[0]> = {}
): DevlogRecord {
  return createDevlogRecord(
    {
      eventName,
      traceContext: { traceId: TRACE_ID, spanId: SPAN_ID },
      ...patch,
    },
    {
      runtime: eventName.startsWith('http.') ? 'server' : 'desktop-render',
      serviceName: eventName.startsWith('http.')
        ? 'df-a0002-other-product-server'
        : 'df-a0002-other-product-desktop',
      time,
    }
  );
}

test('builds a generic trace report without product diagnostic sections', () => {
  const entries = [
    record('sync.entity.push.retry', '2026-04-14T10:00:00.000Z', {
      level: 'warn',
      entityType: 'asset',
      entityId: 'asset-1',
      operationId: 'op-1',
      decision: 'retry',
      decisionReason: 'network_timeout',
      retryable: true,
    }),
    record('http.request.completed', '2026-04-14T10:00:01.000Z'),
  ].map((entry) => ({ ...entry, __file: 'test.ndjson' }));

  const formatted = formatTraceReport(buildTraceReport(entries));
  assert.match(formatted, /runtimes=desktop-render=1, server=1/);
  assert.match(formatted, /asset\/asset-1/);
  assert.match(formatted, /decision=retry\(network_timeout\)/);
  assert.doesNotMatch(formatted, /chat diagnostics/);
  assert.doesNotMatch(formatted, /recording diagnostics/);
});

test('keeps trace timeline distinct from aggregated reports', () => {
  const entries = [
    record('sync.entity.push.failed', '2026-04-14T10:00:00.000Z', {
      level: 'error',
    }),
  ].map((entry) => ({ ...entry, __file: 'test.ndjson' }));
  const timeline = formatTraceTimeline(entries);
  assert.match(timeline, /timeline:/);
  assert.doesNotMatch(timeline, /key failures:/);
  assert.doesNotMatch(timeline, /final state:/);
});

test('filters canonical records by trace and entity', () => {
  const entries = [
    record('asset.sync.started', '2026-04-14T10:00:00.000Z', {
      entityType: 'asset',
      entityId: 'asset-1',
    }),
    record('asset.sync.completed', '2026-04-14T10:00:01.000Z', {
      entityType: 'asset',
      entityId: 'asset-2',
      traceContext: {
        traceId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        spanId: SPAN_ID,
      },
    }),
  ].map((entry) => ({ ...entry, __file: 'test.ndjson' }));

  assert.equal(filterEntriesByTrace(entries, TRACE_ID).length, 1);
  assert.equal(filterEntriesByEntity(entries, 'asset', 'asset-2').length, 1);
});

test('reads strict canonical NDJSON and rejects unsafe attribute aliases', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'devlog-cli-'));
  const records = [
    {
      ...record('asset.sync.started', '2026-04-14T10:00:00.000Z'),
      attributes: { safe_count: 1 },
    },
    {
      ...record('asset.sync.unsafe', '2026-04-14T10:00:01.000Z'),
      attributes: { utterance: '用户正文' },
    },
    { time: 'legacy', level: 'info', msg: 'missing canonical fields' },
  ];
  fs.writeFileSync(
    path.join(dir, 'events.ndjson'),
    `${records.map((value) => JSON.stringify(value)).join('\n')}\n`
  );
  const loaded = await readDevlogEntries(dir);
  assert.equal(loaded.length, 1);
  assert.equal(loaded[0]?.['event.name'], 'asset.sync.started');
  assert.deepEqual(loaded[0]?.attributes, { safe_count: 1 });
});

test('loads product reporters only when explicitly configured', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'devlog-reporter-'));
  const reporterPath = path.join(dir, 'reporter.mjs');
  fs.writeFileSync(
    reporterPath,
    'export default () => [{ title: "product diagnostics", lines: ["- ok"] }];\n'
  );
  assert.equal(await loadDevlogReporter(undefined), null);
  const reporter = await loadDevlogReporter(reporterPath);
  assert.deepEqual(await reporter?.([]), [
    { title: 'product diagnostics', lines: ['- ok'] },
  ]);
});

test('defaults to the shared artifacts devlogs directory', () => {
  const resolved = resolveDevlogDir();
  const expected = path.resolve(
    process.cwd(),
    '../../..',
    '_artifacts/shared/devlogs'
  );
  assert.equal(resolved, expected);
});

test('reports invalid json and unsupported schemas and supports strict mode', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'devlog-cli-strict-'));
  fs.writeFileSync(
    path.join(dir, 'events.ndjson'),
    [
      JSON.stringify(record('asset.sync.started', '2026-04-14T10:00:00.000Z')),
      '{invalid',
      JSON.stringify({ 'schema.version': 2 }),
    ].join('\n')
  );
  const result = await readDevlogDataset({ dir });
  assert.deepEqual(result.diagnostics, {
    accepted: 1,
    invalidJson: 1,
    invalidRecord: 0,
    unsupportedSchema: 1,
  });
  await assert.rejects(
    readDevlogDataset({ dir, strict: true }),
    DevlogReadError
  );
});

test('strict reader rejects forbidden exception fields and event casing', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'devlog-cli-boundary-'));
  const valid = record('asset.sync.started', '2026-04-14T10:00:00.000Z');
  fs.writeFileSync(
    path.join(dir, 'events.ndjson'),
    [
      JSON.stringify(valid),
      JSON.stringify({ ...valid, 'exception.message': 'private failure' }),
      JSON.stringify({ ...valid, msg: 'Asset.Sync.Started', 'event.name': 'Asset.Sync.Started' }),
    ].join('\n')
  );
  const result = await readDevlogDataset({ dir });
  assert.deepEqual(result.diagnostics, {
    accepted: 1,
    invalidJson: 0,
    invalidRecord: 2,
    unsupportedSchema: 0,
  });
});

test('CLI resolves a product path through the shared marker-based path resolver', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'devlog-cli-path-'));
  const start = path.join(root, 'products', 'sample-product', 'code', 'apps', 'server');
  const previousCwd = process.cwd();
  fs.mkdirSync(start, { recursive: true });
  fs.mkdirSync(path.join(root, '_impl'), { recursive: true });
  fs.writeFileSync(path.join(root, '_impl', 'pnpm-workspace.yaml'), 'packages: []\n');
  fs.writeFileSync(path.join(root, 'products', 'sample-product', 'code', '.product-root'), 'sample-product\n');
  try {
    process.chdir(start);
    assert.equal(
      resolveDevlogDir(),
      path.join(fs.realpathSync(root), '_artifacts', 'sample-product', 'devlogs')
    );
  } finally {
    process.chdir(previousCwd);
    fs.rmSync(root, { recursive: true, force: true });
  }
});
