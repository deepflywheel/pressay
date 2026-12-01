import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createServer, type Server } from 'node:net';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { canonicalPort, lookupDevPort, resolveDevPort } from '../src/index.js';

const APP_KEY = 'DF-A1998';
const SERVICE = 'devtools';
const CANONICAL = canonicalPort(APP_KEY, 7);
const OPTIONS = { appKey: APP_KEY, service: SERVICE, port: CANONICAL };

let leaseDirectory: string;
let leaseFile: string;
let blocker: Server | undefined;

beforeEach(() => {
  leaseDirectory = mkdtempSync(join(tmpdir(), 'df-ports-'));
  leaseFile = join(leaseDirectory, 'leases.json');
  process.env['DF_PORTS_LEASE_FILE'] = leaseFile;
});

afterEach(async () => {
  if (blocker) {
    await new Promise((resolve) => blocker?.close(resolve));
    blocker = undefined;
  }
  vi.restoreAllMocks();
  delete process.env['DF_PORTS_LEASE_FILE'];
  rmSync(leaseDirectory, { recursive: true, force: true });
});

function occupy(port: number, host?: string): Promise<void> {
  return new Promise((resolve, reject) => {
    blocker = createServer();
    blocker.once('error', reject);
    if (host === undefined) {
      blocker.listen(port, () => resolve());
    } else {
      blocker.listen(port, host, () => resolve());
    }
  });
}

describe('resolveDevPort', () => {
  it('规范端口空闲时直接返回且不写租约', async () => {
    const port = await resolveDevPort(OPTIONS);
    expect(port).toBe(CANONICAL);
    expect(() => readFileSync(leaseFile, 'utf8')).toThrow();
  });

  it('识别仅绑定 loopback 的占用（通配探测覆盖特定接口）', async () => {
    await occupy(CANONICAL, '127.0.0.1');
    const port = await resolveDevPort(OPTIONS);
    expect(port).not.toBe(CANONICAL);
  });

  it('规范端口被占用时申请动态端口并登记租约', async () => {
    await occupy(CANONICAL);
    const port = await resolveDevPort(OPTIONS);
    expect(port).not.toBe(CANONICAL);
    expect(port).toBeGreaterThan(0);
    const leases = JSON.parse(readFileSync(leaseFile, 'utf8'));
    expect(leases).toHaveLength(1);
    expect(leases[0]).toMatchObject({ appKey: APP_KEY, service: SERVICE, port, pid: process.pid });
  });

  it('回到规范端口时清除自己的租约', async () => {
    await occupy(CANONICAL);
    await resolveDevPort(OPTIONS);
    await new Promise((resolve) => blocker?.close(resolve));
    blocker = undefined;
    const port = await resolveDevPort(OPTIONS);
    expect(port).toBe(CANONICAL);
    expect(JSON.parse(readFileSync(leaseFile, 'utf8'))).toHaveLength(0);
  });

  it('拒绝空身份与非法端口', async () => {
    await expect(resolveDevPort({ ...OPTIONS, appKey: '' })).rejects.toThrow();
    await expect(resolveDevPort({ ...OPTIONS, service: '' })).rejects.toThrow();
    await expect(resolveDevPort({ ...OPTIONS, port: 0 })).rejects.toThrow();
  });
});

describe('lookupDevPort', () => {
  it('无租约时回落传入的规范端口', () => {
    expect(lookupDevPort(OPTIONS)).toBe(CANONICAL);
  });

  it('存在存活租约时返回租约端口', async () => {
    await occupy(CANONICAL);
    const port = await resolveDevPort(OPTIONS);
    expect(lookupDevPort(OPTIONS)).toBe(port);
  });

  it('忽略死亡进程的陈旧租约与损坏文件', () => {
    writeFileSync(
      leaseFile,
      JSON.stringify([
        { appKey: APP_KEY, service: SERVICE, port: 12_345, pid: 2 ** 30, startedAt: 'x' },
      ]),
      'utf8',
    );
    expect(lookupDevPort(OPTIONS)).toBe(CANONICAL);
    writeFileSync(leaseFile, '{not json', 'utf8');
    expect(lookupDevPort(OPTIONS)).toBe(CANONICAL);
  });
});

it('默认租约归所属包，测试只使用自有虚构仓库', async () => {
  mkdirSync(join(leaseDirectory, '.git'));
  const start = join(leaseDirectory, 'packages/fixture/code');
  mkdirSync(start, { recursive: true });
  delete process.env['DF_PORTS_LEASE_FILE'];
  await occupy(CANONICAL);
  vi.spyOn(process, 'cwd').mockReturnValue(start);
  const port = await resolveDevPort(OPTIONS);
  const owned = join(leaseDirectory, 'packages/ports/artifacts/dev/leases.json');
  expect(JSON.parse(readFileSync(owned, 'utf8'))[0]).toMatchObject({ port, appKey: APP_KEY });
  expect(lookupDevPort(OPTIONS)).toBe(port);
});
