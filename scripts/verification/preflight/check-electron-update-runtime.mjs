import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import semver from 'semver';
import { parse } from 'yaml';

const scriptRoot = path.dirname(fileURLToPath(import.meta.url));
const productRoot = path.resolve(scriptRoot, '../../..');
const desktopImporter = 'apps/desktop';

export const PRESSAY_MINIMUM_SAFE_ELECTRON_VERSION = '42.0.0';
export const PRESSAY_ELECTRON_SUPPORT_END = '2027-01-05';

export function validatePressayElectronUpdateRuntime({
  specifier,
  resolvedVersion,
  now = new Date(),
}) {
  const range = semver.validRange(specifier);
  if (!range) {
    throw new Error(`Pressay Electron 声明不是有效 semver 范围：${String(specifier)}`);
  }
  if (semver.intersects(range, `<${PRESSAY_MINIMUM_SAFE_ELECTRON_VERSION}`)) {
    throw new Error(
      `Pressay Electron 声明仍允许 ShipIt 缺陷版本：${specifier}；` +
        `必须 >=${PRESSAY_MINIMUM_SAFE_ELECTRON_VERSION}`,
    );
  }

  const resolved = semver.parse(String(resolvedVersion).split('(', 1)[0]);
  if (!resolved) {
    throw new Error(`Pressay Electron lock 解析值无效：${String(resolvedVersion)}`);
  }
  if (!semver.satisfies(resolved, range)) {
    throw new Error(`Pressay Electron 声明与 lock 漂移：${specifier} -> ${resolved.version}`);
  }
  if (semver.lt(resolved, PRESSAY_MINIMUM_SAFE_ELECTRON_VERSION)) {
    throw new Error(
      `Pressay Electron lock 仍解析到 ShipIt 缺陷版本：${resolved.version}；` +
        `必须 >=${PRESSAY_MINIMUM_SAFE_ELECTRON_VERSION}`,
    );
  }
  const supportEnd = new Date(`${PRESSAY_ELECTRON_SUPPORT_END}T00:00:00Z`);
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
    throw new Error('Pressay Electron 支持期检查收到无效时间');
  }
  if (now >= supportEnd) {
    throw new Error(
      `Pressay Electron ${resolved.version} 所在线已于 ` +
        `${PRESSAY_ELECTRON_SUPPORT_END} 结束上游支持，必须升级并更新门禁`,
    );
  }
  return {
    specifier,
    resolvedVersion: resolved.version,
    supportEndsOn: PRESSAY_ELECTRON_SUPPORT_END,
  };
}

export function assertPressayElectronUpdateRuntime({
  packageJsonPath = path.join(productRoot, desktopImporter, 'package.json'),
  lockfilePath = path.join(productRoot, 'pnpm-lock.yaml'),
} = {}) {
  const packageJson = JSON.parse(readFileSync(packageJsonPath, 'utf8'));
  const lockfile = parse(readFileSync(lockfilePath, 'utf8'));
  const specifier = packageJson.devDependencies?.electron;
  const resolvedVersion = lockfile.importers?.[desktopImporter]?.devDependencies?.electron?.version;
  if (typeof specifier !== 'string' || typeof resolvedVersion !== 'string') {
    throw new Error('Pressay Desktop Electron 必须同时存在于 package.json 与 pnpm lock importer');
  }
  return validatePressayElectronUpdateRuntime({ specifier, resolvedVersion });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 2) throw new Error('运行时有效性校验不接受参数');
  console.log(JSON.stringify(assertPressayElectronUpdateRuntime()));
}
