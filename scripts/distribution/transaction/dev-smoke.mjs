#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { closeSync, mkdirSync, mkdtempSync, openSync, realpathSync, rmSync } from 'node:fs';
import { createConnection } from 'node:net';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { assertDistributionVersion } from '../distribution-version.mjs';
import { gitRoot, productRoot, readJSON } from './state.mjs';

/**
 * Pre-upload dev smoke test: Start the server, website, and Admin in dev mode using the candidate source code on local machine.
 * Run them in production smoke testing. The database is a one-time container, not reading from or writing to the development library; the standard ports occupied by the dev stack must be idle.
 * The running development environment is not a candidate and cannot be used as such.
 */
export const devSmokePorts = Object.freeze({ server: 10040, web: 10041, admin: 10042 });
const container = `pressay-dev-smoke-${process.pid}`;

export function desktopProbeHeaders(version) {
  return {
    'X-DF-Client': `pressay-${process.platform === 'win32' ? 'windows' : 'macos'}/${assertDistributionVersion(version)}`,
  };
}

export function devSmokeEnvironment(ports = devSmokePorts) {
  return {
    PROBE_TARGET: 'dev',
    PROBE_CLIENT_VERSION: readJSON(path.join(productRoot, 'apps/desktop/package.json')).version,
    PROBE_BASE_URL: `http://127.0.0.1:${ports.web}`,
    PROBE_ADMIN_URL: `http://127.0.0.1:${ports.admin}`,
    PROBE_SOCKET_URL: `http://127.0.0.1:${ports.server}`,
  };
}

/** Direct failure when port is occupied: Adaptive port switching will cause the /api proxy on the website and the smoke test address to point to different processes. */
export async function assertPortsFree(ports = devSmokePorts) {
  const busy = [];
  for (const [name, port] of Object.entries(ports)) {
    const open = await new Promise((resolve) => {
      const socket = createConnection({ host: '127.0.0.1', port });
      socket.once('connect', () => {
        socket.destroy();
        resolve(true);
      });
      socket.once('error', () => resolve(false));
    });
    if (open) busy.push(`${name}:${port}`);
  }
  if (busy.length)
    throw new Error(
      `dev 冒烟需要的端口已被占用（${busy.join('、')}）；先停止本机 dev 栈（pnpm run pressay:dev:stop）`,
    );
}

/**
 * The tsx creates the IPC socket under TMPDIR. The path length of the Unix socket is limited to 104 bytes (including the NUL character at the end).
 * The temporary product directory exceeds the limit under deep checkout, and neither the server nor the probe can start up.
 */
const socketPathLimit = 103;
export const socketFits = (directory) =>
  Buffer.byteLength(path.join(directory, `tsx-${process.getuid?.() ?? 0}`, '9999999.pipe')) <=
  socketPathLimit;
export function ensureSocketSafeTemporaryDirectory(
  env = process.env,
  create = () => mkdtempSync(path.join(realpathSync('/tmp'), 'pressay-release-')),
) {
  return resolveSocketDirectory(env, create, process.platform);
}

export function resolveSocketDirectory(env, create, platform) {
  if (platform === 'win32' || (env.TMPDIR && socketFits(env.TMPDIR))) return env.TMPDIR;
  const directory = create();
  if (!socketFits(directory))
    throw new Error(`发布事务的临时目录仍超过 unix socket 路径上限：${directory}`);
  // Nested product entries will reset the temporary directory (scripts/runtime/local-environment.mjs): Explicitly declare to let them use this directory.
  env.TMPDIR = env.TMP = env.TEMP = env.PRESSAY_SOCKET_SAFE_TMPDIR = directory;
  if (env === process.env)
    process.once('exit', () => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function docker(args) {
  const result = spawnSync('docker', args, { encoding: 'utf8', timeout: 120_000 });
  if (result.status !== 0)
    throw new Error(`docker ${args[0]} 失败：${(result.stderr ?? '').trim()}`);
  return result.stdout.trim();
}

function startDatabase() {
  const password = randomBytes(24).toString('hex');
  docker([
    'run',
    '--rm',
    '--detach',
    '--name',
    container,
    '--env',
    `POSTGRES_PASSWORD=${password}`,
    '--env',
    'POSTGRES_DB=pressay',
    '--publish',
    '127.0.0.1::5432',
    '--tmpfs',
    '/var/lib/postgresql/data:rw,nosuid,size=256m',
    'postgres:16',
  ]);
  const port = Number(docker(['port', container, '5432/tcp']).split(':').at(-1));
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (
      spawnSync('docker', ['exec', container, 'pg_isready', '-U', 'postgres', '-d', 'pressay'], {
        stdio: 'ignore',
      }).status === 0
    ) {
      return `postgres://postgres:${password}@127.0.0.1:${port}/pressay`;
    }
    spawnSync('sleep', ['1']);
  }
  throw new Error('dev 冒烟的一次性数据库没有就绪');
}

/** Each service forms its own process group: the dev commands are layered and packaged (sops, pnpm, tsx watch). Only the top-level process is killed, leaving behind the child processes that listen on the listening ports. */
function startService(name, command, args, logDirectory) {
  const log = openSync(path.join(logDirectory, `${name}.log`), 'w', 0o600);
  const child = spawn(command, args, {
    cwd: gitRoot,
    detached: true,
    windowsHide: true,
    stdio: ['ignore', log, log],
    env:
      process.platform === 'win32' && name === 'web'
        ? { ...process.env, ASTRO_DEV_BACKGROUND: '1' }
        : process.env,
  });
  closeSync(log);
  return { name, child };
}

export async function waitReady(services, ports, timeoutMs, version) {
  const deadline = Date.now() + timeoutMs;
  const probes = [
    {
      name: 'server',
      url: `http://127.0.0.1:${ports.server}/api/v1/me`,
      headers: desktopProbeHeaders(version),
      ok: (status) => status === 401,
    },
    { name: 'web', url: `http://127.0.0.1:${ports.web}/`, ok: (status) => status === 200 },
    {
      name: 'admin',
      url: `http://127.0.0.1:${ports.admin}/admin/`,
      ok: (status) => status === 200,
    },
  ];
  const pending = new Set(probes.map((probe) => probe.name));
  while (pending.size) {
    const exited = services.find((service) => service.child.exitCode !== null);
    if (exited)
      throw new Error(
        `dev 冒烟的 ${exited.name} 在就绪前退出（exit=${exited.child.exitCode}），见日志`,
      );
    for (const probe of probes.filter((item) => pending.has(item.name))) {
      const status = await fetch(probe.url, { redirect: 'manual', headers: probe.headers }).then(
        (response) => response.status,
        () => 0,
      );
      if (probe.ok(status)) pending.delete(probe.name);
    }
    if (!pending.size) return;
    if (Date.now() > deadline) throw new Error(`dev 冒烟服务未就绪：${[...pending].join('、')}`);
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
}

async function stopServices(services) {
  if (process.platform === 'win32') {
    for (const { child } of services) {
      if (child.pid && child.exitCode === null)
        spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {
          windowsHide: true,
          timeout: 30000,
          stdio: 'ignore',
        });
    }
    return;
  }
  for (const { child } of services) {
    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch {}
  }
  const deadline = Date.now() + 10_000;
  while (services.some(({ child }) => child.exitCode === null) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  for (const { child } of services) {
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {}
  }
}

export async function runDevSmoke({
  logDirectory,
  ports = devSmokePorts,
  readyTimeoutMs = 180_000,
} = {}) {
  if (!logDirectory) throw new Error('dev 冒烟需要日志目录');
  ensureSocketSafeTemporaryDirectory();
  mkdirSync(logDirectory, { recursive: true, mode: 0o700 });
  await assertPortsFree(ports);
  const services = [];
  let databaseStarted = false;
  try {
    const databaseUrl = startDatabase();
    databaseStarted = true;
    const app = (name) => path.join(path.relative(gitRoot, productRoot), 'apps', name);
    // The product's Private ENV is injected by sops at the outer layer; DATABASE_URL covers it at the inner layer as a one-time database.
    services.push(
      startService(
        'server',
        process.execPath,
        [
          'scripts/toolchain/scripts/sops-env.mjs',
          'run',
          'pressay',
          'server',
          'dev',
          '--',
          'env',
          `DATABASE_URL=${databaseUrl}`,
          'pnpm',
          '--dir',
          app('server'),
          'run',
          'dev',
        ],
        logDirectory,
      ),
    );
    services.push(startService('web', 'pnpm', ['--dir', app('web'), 'run', 'dev'], logDirectory));
    services.push(
      startService('admin', 'pnpm', ['--dir', app('admin'), 'run', 'dev'], logDirectory),
    );
    const smokeEnvironment = devSmokeEnvironment(ports);
    await waitReady(services, ports, readyTimeoutMs, smokeEnvironment.PROBE_CLIENT_VERSION);
    const smoke = spawnSync(
      'pnpm',
      ['--dir', productRoot, '--filter', '@pressay/server', 'run', 'smoke:prod'],
      {
        cwd: gitRoot,
        encoding: 'utf8',
        timeout: 120_000,
        env: { ...process.env, ...smokeEnvironment },
      },
    );
    process.stdout.write(smoke.stdout ?? '');
    process.stderr.write(smoke.stderr ?? '');
    if (smoke.status !== 0)
      throw new Error('候选在 dev 模式的生产冒烟失败；修复后重新冻结候选，版本号未被占用');
    return { status: 'passed', target: 'dev' };
  } finally {
    await stopServices(services);
    if (databaseStarted)
      spawnSync('docker', ['rm', '--force', container], { stdio: 'ignore', timeout: 30_000 });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const logDirectory = path.resolve(
    process.argv[2] ?? path.join(gitRoot, 'artifacts/commands/smoke/dev'),
  );
  const result = await runDevSmoke({ logDirectory });
  process.stdout.write(
    `dev 冒烟通过；日志：${path.relative(gitRoot, logDirectory)}\n${JSON.stringify(result)}\n`,
  );
}
