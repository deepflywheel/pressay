#!/usr/bin/env node
import {
  loadProductCapability,
  productPaths,
  productProcessEnvironment,
  codeRoot,
} from './product-integration.mjs';

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repositoryRoot = path.resolve(import.meta.dirname, '../../..');
const helper = path.join(repositoryRoot, 'scripts/toolchain/scripts/sops-env.mjs');
const control = path.join(repositoryRoot, 'scripts/toolchain/scripts/run-control-command.mjs');
const artifactLayout = path.join(repositoryRoot, 'scripts/toolchain/scripts/artifact-layout.mjs');
const node = process.execPath;

function workspaceBuild(packageName) {
  return [
    'pnpm',
    '--dir',
    path.join(repositoryRoot, productPaths(product, repositoryRoot).code),
    '--filter',
    `${packageName}...`,
    '--sort',
    '--workspace-concurrency=1',
    '--if-present',
    'run',
    'build',
  ];
}

function withEnv(product, app, command) {
  return [node, helper, 'run', product, app, 'prod', '--', ...command];
}

function run([command, ...args]) {
  const result = spawnSync(command, args, {
    cwd: codeRoot,
    env: productProcessEnvironment(product, { ...process.env, CI: 'true' }, repositoryRoot),
    stdio: 'inherit',
  });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

const product = process.argv[2];
const scope = process.argv[3] ?? 'all';

const definition = loadProductCapability(product, 'build');
const commands = definition?.({ workspaceBuild, withEnv, node, control }, { scope });
if (!commands) throw new Error(`未知 build matrix：${product ?? '<empty>'}`);
run([node, artifactLayout, product, 'prepare']);
for (const command of commands) run(command);
