#!/usr/bin/env node

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { parseEnv } from 'node:util';
import {
  canonicalServerEnvironmentName,
  legacyServerEnvironmentName,
} from '../../../apps/server/src/config/environment-names.ts';
import { awsAccessKeyNames, resolvePersonalAwsAccess } from './aws-access.mjs';
import {
  discoverProducts,
  productPaths,
  productProcessEnvironment,
} from './product-integration.mjs';
import { launchPlan } from './sops-env-launch.mjs';
import {
  privateEnvironmentFile,
  privateInput,
  publicEnvironmentFile,
} from '../../runtime/private-inputs.mjs';

const repositoryRoot = path.resolve(import.meta.dirname, '../../..');
const products = Object.fromEntries(
  discoverProducts(repositoryRoot).flatMap((product) =>
    [product.id, ...(product.config.aliases ?? [])].map((alias) => [
      alias,
      {
        id: product.id,
        impl: product.directory,
        environment: productPaths(product.id, repositoryRoot).environment,
        publicApps: product.config.environments?.public ?? [],
        personalAws: product.config.environments?.personalAws,
      },
    ]),
  ),
);

const [action, product, app, stage, separator, ...command] = process.argv.slice(2);
const productConfig = products[product];
if (!productConfig || !app || !['dev', 'prod'].includes(stage)) {
  throw new Error(
    '用法：sops-env.mjs <edit|check|run|run-set> <product> <app[,app...]> <dev|prod> [-- command...]',
  );
}

function resolveEnvironment(appName) {
  const privateFile = privateEnvironmentFile(appName, stage);
  const publicFile = publicEnvironmentFile(appName, stage);
  if (!privateFile && appName === 'server' && stage === 'dev') {
    return {
      app: appName,
      isPrivate: false,
      values: { NODE_ENV: 'development' },
      inheritEnvironment: true,
    };
  }
  const candidates = [privateFile, publicFile].filter((file) => {
    if (!file) return false;
    try {
      readFileSync(file);
      return true;
    } catch {
      return false;
    }
  });
  if (
    candidates.length === 0 &&
    productConfig.publicApps.includes(appName) &&
    !existsSync(publicFile)
  ) {
    return { app: appName, isPrivate: false, values: {} };
  }
  if (candidates.length !== 1) {
    throw new Error(
      `${product}/${appName}/${stage} 必须且只能有一份 private 或 public ENV；找到 ${candidates.length} 份`,
    );
  }
  const [file] = candidates;
  return {
    app: appName,
    file,
    isPrivate: file.endsWith('.private.env'),
  };
}

const appNames =
  action === 'run-set'
    ? [
        ...new Set(
          app
            .split(',')
            .map((name) => name.trim())
            .filter(Boolean),
        ),
      ]
    : [app];
if (appNames.length === 0) {
  throw new Error('run-set 至少需要一个 App');
}
const environments = appNames.map(resolveEnvironment);
const [{ file: envFile, isPrivate }] = environments;

// Inject an optional SOPS credential file only for development.
// injected before the product ENV (POSIX is the outermost sops exec-env); the product Private ENV cannot hold keys with the same name, otherwise a rejection will occur instead of a silent overwrite.
const personalAwsAccess =
  (action === 'run' || action === 'run-set') &&
  process.env.DF_PRESSAY_PRIVATE_ROOT &&
  productConfig.personalAws !== false
    ? resolvePersonalAwsAccess({ stage })
    : null;
for (const selected of environments) {
  if (!selected.isPrivate) continue;
  const held = awsAccessKeyNames(readFileSync(selected.file, 'utf8'));
  if (held.length > 0) {
    throw new Error(
      `${path.relative(repositoryRoot, selected.file)} 不得持有长期 AWS Access Key（${held.join(', ')}）；` +
        '请通过独立的开发凭据文件注入',
    );
  }
}

function run(commandName, args, options = {}) {
  const result = spawnSync(commandName, args, {
    stdio: 'inherit',
    cwd: process.cwd(),
    ...options,
    env: productProcessEnvironment(
      productConfig.id,
      options.replaceEnv ? options.env : { ...process.env, ...options.env },
      repositoryRoot,
    ),
  });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

function sanitizedPublicEnvironment() {
  const environment = { ...process.env };
  const publicPrefix = /^(?:PUBLIC_|VITE_|NEXT_PUBLIC_|EXPO_PUBLIC_)/u;
  const secretName =
    /(?:SECRET|TOKEN|PASSWORD|PRIVATE|DATABASE_URL|ACCESS_KEY|API_KEY|SIGNING_KEY|ORIGIN_VERIFY_KEY|CREDENTIAL)/iu;
  for (const key of Object.keys(environment)) {
    if (publicPrefix.test(key) || secretName.test(key)) {
      delete environment[key];
    }
  }
  const envRoot = privateInput(productConfig.environment);
  const visit = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const candidate = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        visit(candidate);
      } else if (entry.name.endsWith('.private.env')) {
        for (const line of readFileSync(candidate, 'utf8').split('\n')) {
          const separator = line.indexOf('=');
          if (separator > 0 && !line.startsWith('sops_')) {
            const name = line.slice(0, separator);
            delete environment[name];
            const alias = legacyServerEnvironmentName(name) ?? canonicalServerEnvironmentName(name);
            if (alias) delete environment[alias];
          }
        }
      }
    }
  };
  if (envRoot && existsSync(envRoot)) visit(envRoot);
  return environment;
}

function mergedPublicEnvironment(selectedEnvironments) {
  const environment = sanitizedPublicEnvironment();
  const owners = new Map();
  for (const selected of selectedEnvironments) {
    if (selected.isPrivate) continue;
    const values = selected.values ?? parseEnv(readFileSync(selected.file, 'utf8'));
    for (const [key, value] of Object.entries(values)) {
      const previousOwner = owners.get(key);
      if (previousOwner && Object.hasOwn(environment, key) && environment[key] !== value) {
        throw new Error(`run-set ENV 冲突：${key} 同时由 ${previousOwner} 与 ${selected.app} 定义`);
      }
      environment[key] = value;
      owners.set(key, selected.app);
    }
  }
  return environment;
}

/** The ciphertext is only decrypted to the current process memory and then only incorporated into the sub-process environment; it is not displayed or saved. */
function decryptedEnvironment(file) {
  const result = spawnSync('sops', ['decrypt', '--output-type', 'json', file], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  if (result.status !== 0) process.exit(result.status ?? 1);
  return Object.fromEntries(
    Object.entries(JSON.parse(result.stdout)).map(([key, value]) => [key, String(value)]),
  );
}

/** Run the command after injecting `privateFiles` according to launchPlan; `options` is the same as run, providing the basic environment for the sub-process. */
function launch(privateFiles, options = {}) {
  const scopedCommand = command.map((value) =>
    /^(?:code|contracts|env|artifacts)\//u.test(value)
      ? path.resolve(repositoryRoot, value)
      : value,
  );
  const plan = launchPlan({ privateFiles, command: scopedCommand });
  const env = options.replaceEnv ? { ...options.env } : { ...process.env, ...options.env };
  for (const file of plan.decrypt) Object.assign(env, decryptedEnvironment(file));
  run(plan.program, plan.args, { env, replaceEnv: true, shell: plan.shell });
}

if (action === 'edit') {
  if (!envFile) throw new Error('请配置开发环境变量，或从内部工作区编辑加密配置');
  if (isPrivate) {
    const config = process.env.DF_PRESSAY_SOPS_CONFIG;
    if (!config) throw new Error('请通过 DF_PRESSAY_SOPS_CONFIG 指定公司统一 SOPS 配置');
    run('sops', ['--config', config, envFile]);
  } else {
    const editor = process.env.EDITOR || process.env.VISUAL;
    if (!editor) throw new Error('编辑 public ENV 前请设置 EDITOR 或 VISUAL');
    run(editor, [envFile]);
  }
} else if (action === 'check') {
  if (isPrivate) {
    run('sops', ['decrypt', envFile], { stdio: ['ignore', 'ignore', 'inherit'] });
  } else {
    if (envFile) parseEnv(readFileSync(envFile, 'utf8'));
  }
} else if (action === 'run') {
  if (separator !== '--' || command.length === 0) {
    throw new Error('run 用法：sops-env.mjs run <product> <app> <dev|prod> -- <command...>');
  }
  const awsFiles = personalAwsAccess ? [personalAwsAccess] : [];
  if (isPrivate) {
    launch([...awsFiles, envFile]);
  } else {
    const env = environments[0].inheritEnvironment
      ? { ...environments[0].values, ...process.env }
      : mergedPublicEnvironment(environments);
    launch(awsFiles, { env, replaceEnv: true });
  }
} else if (action === 'run-set') {
  if (separator !== '--' || command.length === 0) {
    throw new Error(
      'run-set 用法：sops-env.mjs run-set <product> <app[,app...]> <dev|prod> -- <command...>',
    );
  }
  const privateEnvironments = [
    ...(personalAwsAccess ? [{ app: 'aws-access', file: personalAwsAccess, isPrivate: true }] : []),
    ...environments.filter((environment) => environment.isPrivate),
  ];
  // Multiple Private ENVs are injected sequentially (POSIX: nested sops exec-envs; Windows: decrypted and merged individually).
  // The key name of the ciphertext file is readable. Reject keys with the same name to prevent silent overwriting by subsequent intruders.
  const privateKeyOwners = new Map();
  for (const selected of privateEnvironments) {
    for (const line of readFileSync(selected.file, 'utf8').split('\n')) {
      const separator = line.indexOf('=');
      if (separator < 1 || line.startsWith('sops_')) continue;
      const key = line.slice(0, separator);
      if (privateKeyOwners.has(key)) {
        throw new Error(
          `run-set Private ENV 冲突：${key} 同时由 ${privateKeyOwners.get(key)} 与 ${selected.app} 定义`,
        );
      }
      privateKeyOwners.set(key, selected.app);
    }
  }
  launch(
    privateEnvironments.map((selected) => selected.file),
    { env: mergedPublicEnvironment(environments), replaceEnv: true },
  );
} else {
  throw new Error(`未知操作：${action ?? '<empty>'}`);
}
