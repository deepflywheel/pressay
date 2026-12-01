import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createNodeDevlogLogger, resolveNodeDevlogConfig } from './logger.js';

test('writes NDJSON entries to the configured dev log file', async () => {
  const logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'other-product-devlog-node-'));
  const logger = createNodeDevlogLogger({
    appName: 'server',
    runtime: 'server',
    serviceName: 'df-a0002-other-product-server',
    serviceVersion: '1.0.0',
    env: {
      DEV_LOG_ENABLED: '1',
      DEV_LOG_CONSOLE: '0',
      DEV_LOG_DIR: logDir,
      DEV_LOG_LEVEL: 'info',
    },
  });

  logger.emit({
    eventName: 'sync.entity.pull.completed',
    msg: 'sync.entity.pull.completed',
    entityType: 'chat',
    entityId: 'thread-1',
  });

  await logger.flush();

  const filePath = path.join(logDir, 'server.ndjson');
  const contents = fs.readFileSync(filePath, 'utf8').trim();
  const record = JSON.parse(contents) as Record<string, unknown>;

  assert.equal(record.msg, 'sync.entity.pull.completed');
  assert.equal(record.runtime, 'server');
  assert.equal(record['service.name'], 'df-a0002-other-product-server');
  assert.equal(record['entity.type'], 'chat');
  assert.equal(record['entity.id'], 'thread-1');
});

test('defaults to the shared artifacts devlogs directory', () => {
  const config = resolveNodeDevlogConfig({
    appName: 'server',
    runtime: 'server',
    serviceName: 'df-a0002-other-product-server',
    serviceVersion: '1.0.0',
    env: {
      DEV_LOG_ENABLED: '1',
    },
  });

  const expectedRootDir = path.resolve(
    process.cwd(),
    '../../..',
    '_artifacts/shared/devlogs'
  );
  assert.equal(config.dir, expectedRootDir);
  assert.equal(config.filePath, path.join(expectedRootDir, 'server.ndjson'));
  assert.equal(config.console, false);
});

test('defaults enabled outside production and respects explicit opt-out', () => {
  const developmentConfig = resolveNodeDevlogConfig({
    appName: 'server',
    runtime: 'server',
    serviceName: 'df-a0002-other-product-server',
    serviceVersion: '1.0.0',
    env: {
      NODE_ENV: 'development',
    },
  });
  const testConfig = resolveNodeDevlogConfig({
    appName: 'server',
    runtime: 'server',
    serviceName: 'df-a0002-other-product-server',
    serviceVersion: '1.0.0',
    env: {
      NODE_ENV: 'test',
    },
  });
  const productionConfig = resolveNodeDevlogConfig({
    appName: 'server',
    runtime: 'server',
    serviceName: 'df-a0002-other-product-server',
    serviceVersion: '1.0.0',
    env: {
      NODE_ENV: 'production',
    },
  });
  const optOutConfig = resolveNodeDevlogConfig({
    appName: 'server',
    runtime: 'server',
    serviceName: 'df-a0002-other-product-server',
    serviceVersion: '1.0.0',
    env: {
      DEV_LOG_ENABLED: '0',
      NODE_ENV: 'development',
    },
  });

  assert.equal(developmentConfig.enabled, true);
  assert.equal(testConfig.enabled, true);
  assert.equal(productionConfig.enabled, false);
  assert.equal(optOutConfig.enabled, false);
});

test('allows opting in to console output explicitly', () => {
  const config = resolveNodeDevlogConfig({
    appName: 'server',
    runtime: 'server',
    serviceName: 'df-a0002-other-product-server',
    serviceVersion: '1.0.0',
    env: {
      DEV_LOG_ENABLED: '1',
      DEV_LOG_CONSOLE: '1',
    },
  });

  assert.equal(config.console, true);
});

test('exposes the configured sampling rate', () => {
  const config = resolveNodeDevlogConfig({
    appName: 'server',
    runtime: 'server',
    serviceName: 'df-a0002-other-product-server',
    serviceVersion: '1.0.0',
    env: {
      DEV_LOG_ENABLED: '1',
      DEV_LOG_SAMPLING_RATE: '0.25',
    },
  });

  assert.equal(config.samplingRate, 0.25);
});

test('promotes a sampled-out trace with its buffered context on warning', async () => {
    const logDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'other-product-devlog-node-sampling-')
    );
    const logger = createNodeDevlogLogger({
      appName: 'server',
      runtime: 'server',
      serviceName: 'df-a0002-other-product-server',
      serviceVersion: '1.0.0',
      env: {
        DEV_LOG_ENABLED: '1',
        DEV_LOG_CONSOLE: '0',
        DEV_LOG_DIR: logDir,
        DEV_LOG_LEVEL: 'info',
        DEV_LOG_SAMPLING_RATE: '0',
      },
    });

    logger.emit({
      eventName: 'sync.entity.pull.started',
      msg: 'sync.entity.pull.started',
      traceContext: {
        traceId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        spanId: 'bbbbbbbbbbbbbbbb',
      },
    });
    logger.emit({
      eventName: 'sync.entity.pull.warned',
      msg: 'sync.entity.pull.warned',
      level: 'warn',
      traceContext: {
        traceId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        spanId: 'cccccccccccccccc',
        parentSpanId: 'bbbbbbbbbbbbbbbb',
      },
    });

    await logger.flush();

    const filePath = path.join(logDir, 'server.ndjson');
    const lines = fs
      .readFileSync(filePath, 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean);

    assert.equal(lines.length, 2);
    assert.deepEqual(
      lines.map((line) => JSON.parse(line)['event.name']),
      ['sync.entity.pull.started', 'sync.entity.pull.warned']
    );
    assert.equal(logger.getSamplingStats().promotedTraces, 1);
});
