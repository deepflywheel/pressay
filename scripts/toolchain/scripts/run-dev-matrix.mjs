#!/usr/bin/env node
import {
  publicEnvironmentDirectory,
  productProcessEnvironment,
  codeRoot,
} from './product-integration.mjs';
import { loadProductCapability } from './product-integration.mjs';

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseEnv } from 'node:util';
import { fileURLToPath } from 'node:url';

import {
  claimDevMatrixLock,
  DETACHED_CHILDREN,
  signalProcessGroup,
  stopDevMatrix,
} from './dev-matrix-runtime.mjs';

const repositoryRoot = path.resolve(import.meta.dirname, '../../..');
const helper = path.join(repositoryRoot, 'scripts/toolchain/scripts/sops-env.mjs');
const control = path.join(repositoryRoot, 'scripts/toolchain/scripts/run-control-command.mjs');

const node = process.execPath;
const controlCommand = (product, document, command) => [node, control, product, document, command];
const packageCommand = (productRoot, command) => ['pnpm', '--dir', productRoot, 'run', command];
const withEnv = (product, app, command) => [
  node,
  helper,
  'run',
  product,
  app,
  'dev',
  '--',
  ...command,
];
const withEnvSet = (product, apps, command) => [
  node,
  helper,
  'run-set',
  product,
  apps.join(','),
  'dev',
  '--',
  ...command,
];
const withPublicEnvs = (product, apps, command) => {
  const assignments = apps.flatMap((app) => {
    const envFile = path.join(
      repositoryRoot,
      publicEnvironmentDirectory(product, repositoryRoot),
      app,
      'dev.public.env',
    );
    return Object.entries(parseEnv(fs.readFileSync(envFile, 'utf8'))).map(
      ([name, value]) => `${name}=${value}`,
    );
  });
  return ['env', ...assignments, ...command];
};

const product = process.argv[2];
const matrix = loadProductCapability(product, 'dev');
if (!matrix) throw new Error(`未知 dev matrix：${product ?? '<empty>'}`);
const flags = new Set(process.argv.slice(3));
if (flags.has('--stop')) {
  const result = await stopDevMatrix(repositoryRoot, product);
  const message =
    result.status === 'not-running'
      ? `${product} 开发环境当前没有运行。`
      : `${product} 开发环境已停止。`;
  process.stdout.write(`${message}\n`);
  process.exit(0);
}
const commands = matrix(
  { controlCommand, packageCommand, withEnv, withEnvSet, withPublicEnvs },
  { stream: flags.has('--stream') || !process.stdout.isTTY },
);
let lock;
try {
  lock = claimDevMatrixLock(repositoryRoot, product);
} catch (error) {
  if (error?.code === 'DEV_MATRIX_ALREADY_RUNNING') {
    process.stdout.write(`${error.message}\n没有重复启动新的服务。\n`);
    process.exit(0);
  }
  throw error;
}
let children = [];
let stopping = false;
let parentMonitor = null;

function releaseLock() {
  if (parentMonitor) clearInterval(parentMonitor);
  parentMonitor = null;
  lock.release();
}

function stop(signal = 'SIGTERM') {
  if (stopping) return;
  stopping = true;
  if (parentMonitor) clearInterval(parentMonitor);
  parentMonitor = null;
  for (const child of children) signalProcessGroup(child.pid, signal);
}

process.once('exit', () => {
  for (const child of children) signalProcessGroup(child.pid, 'SIGTERM');
  releaseLock();
});

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.once(signal, () => stop(signal));
}

const originalParentPid = process.ppid;
parentMonitor = setInterval(() => {
  try {
    process.kill(originalParentPid, 0);
  } catch (error) {
    if (error?.code === 'ESRCH') stop('SIGHUP');
  }
}, 1_000);
parentMonitor.unref();

try {
  const sessionEnvironment = productProcessEnvironment(
    product,
    { ...process.env, DF_DEV_SESSION_PID: String(process.pid) },
    repositoryRoot,
  );
  await loadProductCapability(
    product,
    'session',
  )?.({ ownerPid: process.pid, environment: sessionEnvironment });
  for (const [command, ...args] of loadProductCapability(
    product,
    'setup',
  )?.({ withEnv, packageCommand }) ?? []) {
    const result = spawnSync(command, args, {
      cwd: codeRoot,
      env: sessionEnvironment,
      stdio: 'inherit',
    });
    if (result.error) throw result.error;
    if (result.status !== 0) {
      process.exitCode = result.status ?? 1;
      stop();
      break;
    }
  }

  if (!stopping) {
    for (const [command, ...args] of commands) {
      const child = spawn(command, args, {
        cwd: codeRoot,
        env: sessionEnvironment,
        stdio: 'inherit',
        detached: DETACHED_CHILDREN,
      });
      children.push(child);
    }
    lock.updateChildren(children.map((child) => child.pid));
  }

  await Promise.all(
    children.map(
      (child) =>
        new Promise((resolve) => {
          child.on('exit', (code, signal) => {
            if (!stopping && (code !== 0 || signal)) {
              process.exitCode = code ?? 1;
              stop();
            }
            resolve();
          });
        }),
    ),
  );
} finally {
  releaseLock();
}
