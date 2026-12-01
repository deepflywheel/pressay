/**
 * Dev Port Adaptive Parsing: Dev rules for the port lease rules
 * Lease semantics for packages/ports/docs/port-resolution.md. Only for use by the Dev launcher and during build configuration.
 */
import { connect, createServer } from 'node:net';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, parse } from 'node:path';

export interface DevPortOptions {
  /** One of the lease identities; the product sends its own AppKey, and company-level services send `DF`. Does not participate in port calculation. */
  readonly appKey: string;
  /** Lease Identity II; differentiated services within the same app, such as `web`, `embed`, `devlog-bridge`. */
  readonly service: string;
  /** Specified port, passed in by the caller derived from `canonicalPort`/`companyPort`. */
  readonly port: number;
  /** Default probe wildcard address (overrides 0.0.0.0/:: and loopback bindings); can be explicitly provided when the service determines to bind only to specific addresses. */
  readonly host?: string;
}

interface PortLease {
  readonly appKey: string;
  readonly service: string;
  readonly port: number;
  readonly pid: number;
  readonly startedAt: string;
}

const registeredExitCleanups = new Set<string>();

/** The port will be returned when it is idle; when occupied, a dynamic port will be requested from the operating system and a lease will be registered. */
export async function resolveDevPort(options: DevPortOptions): Promise<number> {
  assertOptions(options);
  const host = options.host;
  const leaseFile = resolveLeaseFile();

  if (await isPortFree(options.port, host)) {
    removeLease(leaseFile, options.appKey, options.service);
    return options.port;
  }
  const adaptive = await allocateOsPort(host);
  writeLease(leaseFile, {
    appKey: options.appKey,
    service: options.service,
    port: adaptive,
    pid: process.pid,
    startedAt: new Date().toISOString(),
  });
  registerExitCleanup(leaseFile, options.appKey, options.service);
  return adaptive;
}

/** Dependency on actual port of the same session: Prioritize surviving leases; otherwise, fall back to the specified port. */
export function lookupDevPort(options: DevPortOptions): number {
  assertOptions(options);
  const leases = readLeases(resolveLeaseFile());
  const lease = leases.find(
    (entry) => entry.appKey === options.appKey && entry.service === options.service,
  );
  return lease?.port ?? options.port;
}

function assertOptions(options: DevPortOptions): void {
  if (!options.appKey) throw new Error('appKey 不能为空');
  if (!options.service) throw new Error('service 不能为空');
  if (!Number.isInteger(options.port) || options.port < 1 || options.port > 65_535) {
    throw new Error(`无效端口：${options.port}（允许 1–65535）`);
  }
}

function resolveLeaseFile(): string {
  const fromEnv = process.env['DF_PORTS_LEASE_FILE']?.trim();
  if (fromEnv) return fromEnv;
  return join(findRepoRoot(), 'packages', 'ports', 'artifacts', 'dev', 'leases.json');
}

function findRepoRoot(): string {
  let current = process.cwd();
  const { root } = parse(current);
  while (true) {
    if (existsSync(join(current, '.git'))) return current;
    if (current === root) {
      throw new Error(
        '未找到仓库根（沿工作目录向上无 .git）；可用 DF_PORTS_LEASE_FILE 显式指定租约路径',
      );
    }
    current = dirname(current);
  }
}

// The bind detection under SO_REUSEADDR cannot distinguish between the cross-occupation of wildcard and specific addresses (especially on macOS).
// Therefore, first use TCP connect to probe the listeners that are already listening, and then use bind to attempt to detect the occupied ports that have not accepted any connections.
async function isPortFree(port: number, host: string | undefined): Promise<boolean> {
  const connectTargets = host === undefined ? ['127.0.0.1', '::1'] : [host];
  for (const target of connectTargets) {
    if (await canConnect(port, target)) return false;
  }
  return canBind(port, host);
}

function canConnect(port: number, host: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ port, host });
    socket.unref();
    socket.setTimeout(300);
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('timeout', () => {
      socket.destroy();
      resolve(false);
    });
    socket.once('error', () => resolve(false));
  });
}

function canBind(port: number, host: string | undefined): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.unref();
    probe.once('error', () => resolve(false));
    const onListening = () => {
      probe.close(() => resolve(true));
    };
    if (host === undefined) {
      probe.listen(port, onListening);
    } else {
      probe.listen(port, host, onListening);
    }
  });
}

function allocateOsPort(host: string | undefined): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.unref();
    probe.once('error', reject);
    const onListening = () => {
      const address = probe.address();
      if (address === null || typeof address === 'string') {
        probe.close(() => reject(new Error('操作系统未返回可用端口')));
        return;
      }
      probe.close(() => resolve(address.port));
    };
    if (host === undefined) {
      probe.listen(0, onListening);
    } else {
      probe.listen(0, host, onListening);
    }
  });
}

function readLeases(leaseFile: string): PortLease[] {
  let raw: string;
  try {
    raw = readFileSync(leaseFile, 'utf8');
  } catch {
    return [];
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.filter(isLease).filter((lease) => isPidAlive(lease.pid));
}

function isLease(value: unknown): value is PortLease {
  if (typeof value !== 'object' || value === null) return false;
  const lease = value as Record<string, unknown>;
  return (
    typeof lease['appKey'] === 'string' &&
    typeof lease['service'] === 'string' &&
    typeof lease['port'] === 'number' &&
    typeof lease['pid'] === 'number' &&
    typeof lease['startedAt'] === 'string'
  );
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function writeLease(leaseFile: string, lease: PortLease): void {
  const others = readLeases(leaseFile).filter(
    (entry) => !(entry.appKey === lease.appKey && entry.service === lease.service),
  );
  persistLeases(leaseFile, [...others, lease]);
}

function removeLease(leaseFile: string, appKey: string, service: string): void {
  const existing = readLeases(leaseFile);
  const remaining = existing.filter(
    (entry) => !(entry.appKey === appKey && entry.service === service),
  );
  if (remaining.length !== existing.length || existsSync(leaseFile)) {
    persistLeases(leaseFile, remaining);
  }
}

function persistLeases(leaseFile: string, leases: PortLease[]): void {
  mkdirSync(dirname(leaseFile), { recursive: true });
  const temporary = `${leaseFile}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(leases, null, 2)}\n`, 'utf8');
  renameSync(temporary, leaseFile);
}

function registerExitCleanup(leaseFile: string, appKey: string, service: string): void {
  const key = `${leaseFile} ${appKey} ${service}`;
  if (registeredExitCleanups.has(key)) return;
  registeredExitCleanups.add(key);
  process.once('exit', () => {
    try {
      removeLease(leaseFile, appKey, service);
    } catch {
      // Exit path is done with best effort; any remaining leases will be handled by the stale cleanup at the next read/write operation.
    }
  });
}
