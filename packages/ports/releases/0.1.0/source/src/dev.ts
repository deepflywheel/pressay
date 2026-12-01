/**
 * Dev 端口自适应解析：foundations/ports/runtime.md 的 Dev 规则与
 * packages/ports/leases.md 的租约语义。仅供 Dev 启动器与构建期配置调用。
 */
import { connect, createServer } from 'node:net';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, parse } from 'node:path';

export interface DevPortOptions {
  /** 租约身份之一；产品传自己的 AppKey，公司级服务传 `DF`。不参与端口计算。 */
  readonly appKey: string;
  /** 租约身份之二；同一 App 内区分服务，如 `web`、`embed`、`devlog-bridge`。 */
  readonly service: string;
  /** 规范端口，由调用方用 `canonicalPort`/`companyPort` 派生后传入。 */
  readonly port: number;
  /** 缺省探测通配地址（覆盖 0.0.0.0/:: 与 loopback 绑定）；服务确定只绑特定地址时可显式传入。 */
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

/** 规范端口空闲即返回它；被占用时向操作系统申请动态端口并登记租约。 */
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

/** 依赖方查询同会话实际端口：存活租约优先，否则回落传入的规范端口。 */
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
  return join(findRepoRoot(), '_artifacts', 'platform', 'ports', 'dev', 'leases.json');
}

function findRepoRoot(): string {
  let current = process.cwd();
  const { root } = parse(current);
  while (true) {
    if (existsSync(join(current, '.git'))) return current;
    if (current === root) {
      throw new Error('未找到仓库根（沿工作目录向上无 .git）；可用 DF_PORTS_LEASE_FILE 显式指定租约路径');
    }
    current = dirname(current);
  }
}

// SO_REUSEADDR 下 bind 探测无法区分 wildcard 与特定地址的交叉占用（macOS 尤甚），
// 因此先用 TCP connect 探活已监听者，再用 bind 兜底探测未 accept 的占用。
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
  const remaining = existing.filter((entry) => !(entry.appKey === appKey && entry.service === service));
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
      // 退出路径尽力而为；残留租约由下次读写的陈旧清理兜底。
    }
  });
}
