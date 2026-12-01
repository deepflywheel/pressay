import type { DevlogAttributes } from '@deepflywheel/devlog';

export type ServerStartupPhase =
  | 'configuration'
  | 'database'
  | 'session_cleanup'
  | 'application'
  | 'listener'
  | 'unknown';

export type ServerStartupErrorCode =
  | 'invalid_configuration'
  | 'connection_refused'
  | 'connection_timeout'
  | 'name_resolution_failed'
  | 'network_unreachable'
  | 'authentication_failed'
  | 'database_missing'
  | 'database_schema_incompatible'
  | 'database_start_failed'
  | 'session_cleanup_failed'
  | 'application_start_failed'
  | 'address_in_use'
  | 'permission_denied'
  | 'listener_start_failed'
  | 'startup_failed';

export type ServerStartupTargetType =
  | 'environment'
  | 'postgres'
  | 'server_runtime'
  | 'http_listener';

export interface ServerStartupTarget {
  readonly type: ServerStartupTargetType;
  readonly port?: number;
}

export interface ServerStartupDiagnostic {
  readonly phase: ServerStartupPhase;
  readonly code: ServerStartupErrorCode;
  readonly targetType: ServerStartupTargetType;
  readonly targetPort?: number;
}

/** Carry only controlled startup context; the original cause never participates in formatting. */
export class ServerStartupFailure extends Error {
  readonly phase: ServerStartupPhase;
  readonly target: ServerStartupTarget;

  constructor(phase: ServerStartupPhase, target: ServerStartupTarget, cause: unknown) {
    super('Pressay Server startup failed', { cause });
    this.name = 'ServerStartupFailure';
    this.phase = phase;
    this.target = target;
  }
}

export async function runServerStartupPhase<TResult>(
  phase: ServerStartupPhase,
  target: ServerStartupTarget,
  operation: () => TResult | Promise<TResult>,
): Promise<TResult> {
  try {
    return await operation();
  } catch (cause: unknown) {
    throw new ServerStartupFailure(phase, target, cause);
  }
}

export function createPostgresStartupTarget(databaseUrl: string): ServerStartupTarget {
  const port = postgresPort(databaseUrl);
  return port === undefined ? { type: 'postgres' } : { type: 'postgres', port };
}

export function describeServerStartupFailure(error: unknown): ServerStartupDiagnostic {
  const failure =
    error instanceof ServerStartupFailure
      ? error
      : new ServerStartupFailure('unknown', { type: 'server_runtime' }, error);
  const port = normalizePort(failure.target.port);
  return {
    phase: failure.phase,
    code: classifyErrorCode(failure.phase, failure.cause),
    targetType: failure.target.type,
    ...(port === undefined ? {} : { targetPort: port }),
  };
}

export function getServerStartupCause(error: unknown): unknown {
  return error instanceof ServerStartupFailure ? error.cause : error;
}

export function serverStartupDiagnosticAttributes(
  diagnostic: ServerStartupDiagnostic,
): DevlogAttributes {
  return {
    'startup.phase': diagnostic.phase,
    'error.code': diagnostic.code,
    'target.type': diagnostic.targetType,
    ...(diagnostic.targetPort === undefined ? {} : { 'target.port': diagnostic.targetPort }),
  };
}

/** Development: Only fixed-controlled prompts are allowed; dynamic exception data must not enter the stderr. */
export function formatServerStartupDiagnostic(diagnostic: ServerStartupDiagnostic): string {
  const port = diagnostic.targetPort === undefined ? '' : ` port=${diagnostic.targetPort}`;
  const recovery =
    diagnostic.code === 'database_schema_incompatible'
      ? ' recovery="pnpm run pressay:db:reset --yes"'
      : '';
  return `[pressay-server] startup failed phase=${diagnostic.phase} code=${diagnostic.code} target=${diagnostic.targetType}${port}${recovery}`;
}

export function writeDevelopmentServerStartupDiagnostic(
  diagnostic: ServerStartupDiagnostic,
  nodeEnv: string | undefined = process.env.NODE_ENV,
  write: (line: string) => unknown = (line) => process.stderr.write(line),
): void {
  if (nodeEnv !== 'development') return;
  try {
    write(`${formatServerStartupDiagnostic(diagnostic)}\n`);
  } catch {
    // A diagnostic failure should not replace the original startup failure.
  }
}

/**
 * The return value of Fastify's listen is the actual listening address; it only accepts pure HTTP(S) origin and reconstructs the output from the parsed results.
 * Avoid allowing control characters, paths, credentials, or other dynamic content in the configuration to enter the development environment.
 */
export function canonicalizeServerListenerAddress(address: string): string | null {
  if (address.length === 0 || address.length > 512 || !/^[!-~]+$/u.test(address)) {
    return null;
  }

  try {
    const parsed = new URL(address);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (parsed.username !== '' || parsed.password !== '') return null;
    if (parsed.pathname !== '/' || parsed.search !== '' || parsed.hash !== '') return null;
    if (!/^[a-z0-9.:[\]-]+$/iu.test(parsed.hostname)) return null;

    const defaultPort = parsed.protocol === 'https:' ? 443 : 80;
    const port = normalizePort(parsed.port === '' ? defaultPort : Number(parsed.port));
    if (port === undefined) return null;
    return `${parsed.protocol}//${parsed.hostname}:${port}`;
  } catch {
    return null;
  }
}

export function formatServerListeningDiagnostic(address: string): string | null {
  const canonicalAddress = canonicalizeServerListenerAddress(address);
  return canonicalAddress === null ? null : `[pressay-server] listening ${canonicalAddress}`;
}

/** Development: Only output a concise summary of the safe actual return address from Fastify; failure to write does not affect the already started service. */
export function writeDevelopmentServerListeningDiagnostic(
  address: string,
  nodeEnv: string | undefined = process.env.NODE_ENV,
  write: (line: string) => unknown = (line) => process.stdout.write(line),
): void {
  if (nodeEnv !== 'development') return;
  const diagnostic = formatServerListeningDiagnostic(address);
  if (diagnostic === null) return;
  try {
    write(`${diagnostic}\n`);
  } catch {
    // The results of the initiated service cannot be changed due to a failed terminal diagnosis.
  }
}

function classifyErrorCode(phase: ServerStartupPhase, error: unknown): ServerStartupErrorCode {
  const code = readControlledErrorCode(error);
  if (phase === 'configuration') return 'invalid_configuration';
  if (phase === 'database' || phase === 'session_cleanup') {
    const dependencyCode = classifyDependencyErrorCode(code);
    if (dependencyCode) return dependencyCode;
    return phase === 'database' ? 'database_start_failed' : 'session_cleanup_failed';
  }
  if (phase === 'application') return 'application_start_failed';
  if (phase === 'listener') {
    if (code === 'EADDRINUSE') return 'address_in_use';
    if (code === 'EACCES') return 'permission_denied';
    return 'listener_start_failed';
  }
  return 'startup_failed';
}

function classifyDependencyErrorCode(code: string | null): ServerStartupErrorCode | null {
  switch (code) {
    case 'DF_PRESSAY_SCHEMA_INCOMPATIBLE':
      return 'database_schema_incompatible';
    case 'ECONNREFUSED':
      return 'connection_refused';
    case 'ETIMEDOUT':
      return 'connection_timeout';
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
      return 'name_resolution_failed';
    case 'EHOSTUNREACH':
    case 'ENETUNREACH':
      return 'network_unreachable';
    case '28P01':
    case '28000':
      return 'authentication_failed';
    case '3D000':
      return 'database_missing';
    default:
      return null;
  }
}

function readControlledErrorCode(error: unknown): string | null {
  try {
    if ((typeof error !== 'object' || error === null) && typeof error !== 'function') return null;
    const code = Reflect.get(error, 'code');
    if (typeof code !== 'string' || code.length === 0 || code.length > 32) return null;
    return code.toUpperCase();
  } catch {
    return null;
  }
}

function postgresPort(databaseUrl: string): number | undefined {
  try {
    const parsed = new URL(databaseUrl);
    if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') return undefined;
    return normalizePort(parsed.port === '' ? 5432 : Number(parsed.port));
  } catch {
    return undefined;
  }
}

function normalizePort(port: number | undefined): number | undefined {
  return typeof port === 'number' && Number.isInteger(port) && port > 0 && port <= 65_535
    ? port
    : undefined;
}
