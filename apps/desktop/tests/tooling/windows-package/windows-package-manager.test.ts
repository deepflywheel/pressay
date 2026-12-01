import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { windowsBuilderEnvironment } from '../../../scripts/windows-package/windows-native-steps.mjs';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const require = createRequire(import.meta.url);

it('真实 electron-builder 识别 workspace pnpm，覆盖调用方包管理器且依赖收集不隐式重装', () => {
  const environment = windowsBuilderEnvironment({
    ...process.env,
    npm_config_user_agent: 'npm/10',
    NPM_CONFIG_USER_AGENT: 'yarn/1',
    PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN: 'install',
    pnpm_config_verify_deps_before_run: 'install',
  });
  const manager = (
    JSON.parse(readFileSync(path.resolve(appRoot, '../../package.json'), 'utf8')) as {
      packageManager: string;
    }
  ).packageManager;

  expect(environment.npm_config_user_agent).toBe(manager.split('+')[0]?.replace('@', '/'));
  expect(environment.PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN).toBe('false');
  expect(environment.NPM_CONFIG_USER_AGENT).toBeUndefined();
  expect(environment.pnpm_config_verify_deps_before_run).toBeUndefined();
  const builderRequire = createRequire(require.resolve('electron-builder/package.json'));
  const root = path.dirname(builderRequire.resolve('app-builder-lib/package.json'));
  const result = spawnSync(
    process.execPath,
    [
      '--input-type=commonjs',
      '-e',
      `
const {detectPackageManager}=require(${JSON.stringify(path.join(root, 'out/node-module-collector/packageManager.js'))});
const {getCollectorByPackageManager}=require(${JSON.stringify(path.join(root, 'out/node-module-collector/index.js'))});
detectPackageManager([process.cwd()]).then(({pm})=>{
  const collector=getCollectorByPackageManager(pm,process.cwd(),{});
  console.log('COLLECTOR:'+JSON.stringify({pm,type:collector.constructor.name}));
}).catch(error=>{console.error(error);process.exitCode=1;});`,
    ],
    {
      cwd: appRoot,
      env: environment,
      encoding: 'utf8',
      timeout: 15_000,
    },
  );

  expect(result.status, result.stdout + result.stderr).toBe(0);
  expect(result.stdout).toContain('COLLECTOR:{"pm":"pnpm","type":"PnpmNodeModulesCollector"}');
});
