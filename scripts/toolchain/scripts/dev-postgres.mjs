#!/usr/bin/env node
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolveProduct, loadProductCapability } from './product-integration.mjs';
import {
  run,
  fail,
  assertResetConfirmed,
  buildComposeActionArgs,
  startComposeProduct,
} from './dev-postgres-core.mjs';
export { assertResetConfirmed, buildComposeActionArgs } from './dev-postgres-core.mjs';
const repositoryRoot = path.resolve(import.meta.dirname, '../../..');
const scriptPath = fileURLToPath(import.meta.url);
const ACTIONS = new Set(['reset', 'start', 'status', 'stop']);
export function normalizeProduct(value) {
  try {
    const product = resolveProduct(value?.trim().toLowerCase());
    if (product.config.database) return product.id;
  } catch {}
  fail('未知 PostgreSQL 产品：' + String(value));
}
export function parseInvocation(argv) {
  const [action, productValue, ...flags] = argv;
  if (!ACTIONS.has(action)) {
    fail('用法：pnpm run <product-id>:db:<start|stop|status|reset> [-- --yes]');
  }
  return {
    action,
    flags,
    product: normalizeProduct(productValue),
  };
}
export function runDevPostgresCommand(action, value, flags = [], source = process.env) {
  const product = normalizeProduct(value);
  if (!ACTIONS.has(action)) fail('未知数据库动作：' + action);
  assertResetConfirmed(action, flags);
  const owner = resolveProduct(product);
  const adapter = loadProductCapability(product, 'database')?.() ?? {};
  if (source.DF_DEV_POSTGRES_ENV_READY !== product && adapter.needsEnvironment?.(action, source)) {
    const result = spawnSync(
      process.execPath,
      [
        path.join(repositoryRoot, 'scripts/toolchain/scripts/sops-env.mjs'),
        'run',
        product,
        'server',
        'dev',
        '--',
        process.execPath,
        scriptPath,
        action,
        product,
        ...flags,
      ],
      {
        cwd: repositoryRoot,
        env: { ...source, DF_DEV_POSTGRES_ENV_READY: product },
        stdio: 'inherit',
      },
    );
    if (result.error) throw result.error;
    process.exit(result.status ?? 1);
  }
  const config = {
    ...owner.config.database,
    productRoot: path.join(repositoryRoot, owner.directory),
  };
  if (adapter.run) return adapter.run(action, source, config);
  const environment = adapter.environment?.(action, source) ?? source;
  run('docker', buildComposeActionArgs(config, action), {
    cwd: config.productRoot,
    env: environment,
  });
  if (action === 'reset') startComposeProduct(config, environment);
  if (action === 'start' || action === 'reset') adapter.afterStart?.(config, environment);
}
if (process.argv[1] && path.resolve(process.argv[1]) === scriptPath) {
  try {
    const { action, product, flags } = parseInvocation(process.argv.slice(2));
    await runDevPostgresCommand(action, product, flags);
  } catch (error) {
    console.error('[db] ' + error.message);
    process.exitCode = 1;
  }
}
