import { describe, expect, it, vi } from 'vitest';

import {
  ServerStartupFailure,
  canonicalizeServerListenerAddress,
  createPostgresStartupTarget,
  describeServerStartupFailure,
  formatServerListeningDiagnostic,
  formatServerStartupDiagnostic,
  getServerStartupCause,
  runServerStartupPhase,
  serverStartupDiagnosticAttributes,
  writeDevelopmentServerListeningDiagnostic,
  writeDevelopmentServerStartupDiagnostic,
  type ServerStartupErrorCode,
  type ServerStartupPhase,
  type ServerStartupTarget,
} from '../../src/platform/startup-diagnostics.js';

function errorWithCode(code: string, message = 'private dynamic error'): Error {
  return Object.assign(new Error(message), { code });
}

function diagnosticFor(phase: ServerStartupPhase, target: ServerStartupTarget, error: unknown) {
  return describeServerStartupFailure(new ServerStartupFailure(phase, target, error));
}

describe('Pressay Server startup diagnostics', () => {
  it.each([
    ['ECONNREFUSED', 'connection_refused'],
    ['ETIMEDOUT', 'connection_timeout'],
    ['ENOTFOUND', 'name_resolution_failed'],
    ['EAI_AGAIN', 'name_resolution_failed'],
    ['EHOSTUNREACH', 'network_unreachable'],
    ['ENETUNREACH', 'network_unreachable'],
    ['28P01', 'authentication_failed'],
    ['28000', 'authentication_failed'],
    ['3D000', 'database_missing'],
    ['DF_PRESSAY_SCHEMA_INCOMPATIBLE', 'database_schema_incompatible'],
  ] as const)('把数据库错误 %s 收敛为稳定类别 %s', (rawCode, expectedCode) => {
    expect(
      diagnosticFor('database', { type: 'postgres', port: 5437 }, errorWithCode(rawCode)),
    ).toEqual({
      phase: 'database',
      code: expectedCode,
      targetType: 'postgres',
      targetPort: 5437,
    });
  });

  it.each([
    ['configuration', { type: 'environment' }, 'invalid_configuration'],
    ['database', { type: 'postgres' }, 'database_start_failed'],
    ['session_cleanup', { type: 'postgres' }, 'session_cleanup_failed'],
    ['application', { type: 'server_runtime' }, 'application_start_failed'],
    ['listener', { type: 'http_listener', port: 10040 }, 'listener_start_failed'],
  ] as const)('阶段 %s 的未知异常只输出阶段级稳定类别', (phase, target, expectedCode) => {
    expect(diagnosticFor(phase, target, new Error('private'))).toMatchObject({
      phase,
      code: expectedCode,
      targetType: target.type,
    });
  });

  it.each([
    ['EADDRINUSE', 'address_in_use'],
    ['EACCES', 'permission_denied'],
  ] as const)('把监听错误 %s 收敛为 %s', (rawCode, expectedCode) => {
    expect(
      diagnosticFor('listener', { type: 'http_listener', port: 10040 }, errorWithCode(rawCode)),
    ).toEqual({
      phase: 'listener',
      code: expectedCode,
      targetType: 'http_listener',
      targetPort: 10040,
    });
  });

  it('不透传未知错误码、异常正文或数据库连接信息', () => {
    const databaseUrl =
      'postgres://pressay:secret-password@127.0.0.1:5437/pressay?sslkey=/private/key';
    const cause = errorWithCode('secret@example.com', `connect ${databaseUrl}`);
    const diagnostic = diagnosticFor('database', createPostgresStartupTarget(databaseUrl), cause);
    const rendered = JSON.stringify({
      attrs: serverStartupDiagnosticAttributes(diagnostic),
      stderr: formatServerStartupDiagnostic(diagnostic),
    });

    expect(diagnostic.code).toBe('database_start_failed');
    expect(rendered).toContain('"target.port":5437');
    expect(rendered).not.toContain('secret@example.com');
    expect(rendered).not.toContain('secret-password');
    expect(rendered).not.toContain('127.0.0.1');
    expect(rendered).not.toContain('/pressay');
    expect(rendered).not.toContain('/private/key');
  });

  it('异常 code getter 自身抛错时仍安全降级', () => {
    const cause = Object.defineProperty({}, 'code', {
      get(): never {
        throw new Error('secret getter failure');
      },
    });

    expect(() => diagnosticFor('database', { type: 'postgres' }, cause)).not.toThrow();
    expect(diagnosticFor('database', { type: 'postgres' }, cause).code).toBe(
      'database_start_failed',
    );
  });

  it('只从 PostgreSQL URL 派生数字端口', () => {
    expect(
      createPostgresStartupTarget('postgresql://user:password@db.internal:6543/private'),
    ).toEqual({ type: 'postgres', port: 6543 });
    expect(createPostgresStartupTarget('postgres://user:password@db.internal/private')).toEqual({
      type: 'postgres',
      port: 5432,
    });
    expect(createPostgresStartupTarget('not-a-url')).toEqual({ type: 'postgres' });
  });

  it('phase wrapper 保留原始 cause 供 canonical exception.type 使用', async () => {
    const cause = errorWithCode('ECONNREFUSED');
    let caught: unknown;
    try {
      await runServerStartupPhase('database', { type: 'postgres', port: 5437 }, async () => {
        throw cause;
      });
    } catch (error: unknown) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(ServerStartupFailure);
    expect(getServerStartupCause(caught)).toBe(cause);
    expect(describeServerStartupFailure(caught).code).toBe('connection_refused');
  });

  it('development 只写固定安全 stderr，其他环境不写且写失败不影响退出路径', () => {
    const diagnostic = {
      phase: 'database',
      code: 'connection_refused' as ServerStartupErrorCode,
      targetType: 'postgres',
      targetPort: 5437,
    } as const;
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);

    writeDevelopmentServerStartupDiagnostic(diagnostic, 'development');
    writeDevelopmentServerStartupDiagnostic(diagnostic, 'production');

    expect(stderr).toHaveBeenCalledTimes(1);
    expect(stderr).toHaveBeenCalledWith(
      '[pressay-server] startup failed phase=database code=connection_refused target=postgres port=5437\n',
    );
    stderr.mockRestore();

    expect(() =>
      writeDevelopmentServerStartupDiagnostic(diagnostic, 'development', () => {
        throw new Error('stderr unavailable');
      }),
    ).not.toThrow();
  });

  it('schema 不兼容只追加固定恢复命令，不透传动态异常内容', () => {
    const privateUrl = 'postgres://pressay:secret@db.internal:5437/pressay';
    const diagnostic = diagnosticFor(
      'database',
      { type: 'postgres', port: 5437 },
      errorWithCode('DF_PRESSAY_SCHEMA_INCOMPATIBLE', privateUrl),
    );

    expect(formatServerStartupDiagnostic(diagnostic)).toBe(
      '[pressay-server] startup failed phase=database code=database_schema_incompatible target=postgres port=5437 recovery="pnpm run pressay:db:reset --yes"',
    );
    expect(formatServerStartupDiagnostic(diagnostic)).not.toContain(privateUrl);
  });

  it('从 Fastify 实际监听地址重建安全 canonical origin', () => {
    expect(canonicalizeServerListenerAddress('http://127.0.0.1:10040')).toBe(
      'http://127.0.0.1:10040',
    );
    expect(canonicalizeServerListenerAddress('http://[::1]:10040')).toBe('http://[::1]:10040');
    expect(canonicalizeServerListenerAddress('https://pressay.local')).toBe(
      'https://pressay.local:443',
    );
    expect(formatServerListeningDiagnostic('http://127.0.0.1:10040')).toBe(
      '[pressay-server] listening http://127.0.0.1:10040',
    );
  });

  it.each([
    'http://127.0.0.1:10040\nsecret',
    'http://user:secret@127.0.0.1:10040',
    'http://127.0.0.1:10040/private',
    'http://127.0.0.1:10040?token=secret',
    'ftp://127.0.0.1:10040',
    'not-an-address',
  ])('拒绝含动态内容或非 HTTP origin 的监听地址：%s', (address) => {
    expect(canonicalizeServerListenerAddress(address)).toBeNull();
    expect(formatServerListeningDiagnostic(address)).toBeNull();
  });

  it('development 输出真实监听地址，production 静默且 writer 失败不影响服务', () => {
    const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

    writeDevelopmentServerListeningDiagnostic('http://127.0.0.1:10040', 'development');
    writeDevelopmentServerListeningDiagnostic('http://127.0.0.1:10040', 'production');
    writeDevelopmentServerListeningDiagnostic('http://127.0.0.1:10040\nprivate', 'development');

    expect(stdout).toHaveBeenCalledTimes(1);
    expect(stdout).toHaveBeenCalledWith('[pressay-server] listening http://127.0.0.1:10040\n');
    stdout.mockRestore();

    expect(() =>
      writeDevelopmentServerListeningDiagnostic('http://127.0.0.1:10040', 'development', () => {
        throw new Error('stdout unavailable');
      }),
    ).not.toThrow();
  });
});
