import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { decodeDevlogRecord } from '@deepflywheel/devlog';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  ServerStartupFailure,
  createPostgresStartupTarget,
  describeServerStartupFailure,
  getServerStartupCause,
  serverStartupDiagnosticAttributes,
} from '../../src/platform/startup-diagnostics.js';

let temporaryDirectory: string | null = null;

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
  if (temporaryDirectory) rmSync(temporaryDirectory, { recursive: true, force: true });
  temporaryDirectory = null;
});

describe('Pressay Server Devlog', () => {
  it('只写 canonical 安全字段：msg 恒为 eventName，attrs 与 error 内容不落盘', async () => {
    temporaryDirectory = mkdtempSync(path.join(tmpdir(), 'pressay-server-devlog-'));
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('DEV_LOG_ENABLED', '1');
    vi.stubEnv('DEV_LOG_DIR', temporaryDirectory);
    const { flushServerDevlog, logServerEvent } = await import('../../src/platform/logger.js');

    logServerEvent('error', {
      eventName: 'auth.session.create_failed',
      attrs: { email: 'secret@example.com', 'auth.outcome': 'failed' },
      error: new Error('database password leaked'),
    });
    await flushServerDevlog();

    const line = readFileSync(path.join(temporaryDirectory, 'server.ndjson'), 'utf8').trim();

    expect(line).not.toContain('secret@example.com');
    expect(line).not.toContain('database password leaked');
    const decoded = decodeDevlogRecord(JSON.parse(line) as unknown);

    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;

    expect(decoded.record.msg).toBe('auth.session.create_failed');
    expect(decoded.record['exception.type']).toBe('Error');
    expect(decoded.record.attributes).toEqual({
      'pressay.app': 'server',
      'auth.outcome': 'failed',
    });
  });

  it('启动失败保留阶段、稳定错误类别、目标类型与端口，但不落连接串或异常正文', async () => {
    temporaryDirectory = mkdtempSync(path.join(tmpdir(), 'pressay-server-devlog-'));
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('DEV_LOG_ENABLED', '1');
    vi.stubEnv('DEV_LOG_DIR', temporaryDirectory);
    const { flushServerDevlog, logServerEvent } = await import('../../src/platform/logger.js');
    const databaseUrl =
      'postgres://pressay:secret-password@127.0.0.1:5437/pressay?sslkey=/private/key';
    const cause = Object.assign(new Error(`connect ${databaseUrl}`), {
      code: 'ECONNREFUSED',
    });
    const failure = new ServerStartupFailure(
      'database',
      createPostgresStartupTarget(databaseUrl),
      cause,
    );
    const diagnostic = describeServerStartupFailure(failure);

    logServerEvent('error', {
      eventName: 'server.start_failed',
      attrs: serverStartupDiagnosticAttributes(diagnostic),
      error: getServerStartupCause(failure),
    });
    await flushServerDevlog();

    const line = readFileSync(path.join(temporaryDirectory, 'server.ndjson'), 'utf8').trim();

    expect(line).not.toContain('secret-password');
    expect(line).not.toContain('127.0.0.1');
    expect(line).not.toContain('/pressay');
    expect(line).not.toContain('/private/key');
    const decoded = decodeDevlogRecord(JSON.parse(line) as unknown);

    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;

    expect(decoded.record.msg).toBe('server.start_failed');
    expect(decoded.record['exception.type']).toBe('Error');
    expect(decoded.record.attributes).toEqual({
      'pressay.app': 'server',
      'startup.phase': 'database',
      'error.code': 'connection_refused',
      'target.type': 'postgres',
      'target.port': 5437,
    });
  });
});
