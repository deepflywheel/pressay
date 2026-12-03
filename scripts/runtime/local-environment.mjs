import { sourceCacheRoot } from '../development/cache/native-source-cache.mjs';
import { prepareBundlerDownloadCache } from '../development/cache/bundler-download-cache.mjs';
import { nativeDependencyCaches } from '../development/cache/native-dependency-cache.mjs';
import { prepareGradleDownloadCaches } from '../development/cache/gradle-download-cache.mjs';
import { electronToolCaches } from '../development/cache/electron-cache.mjs';
import { playwrightCacheDirectory } from '../development/cache/playwright-cache.mjs';
import { packageManagerCaches } from '../development/cache/package-manager-cache.mjs';
import fs from 'node:fs';
import { databaseEnvironment } from '../development/development-database.mjs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { turboCacheDirectory } from '../../scripts/toolchain/scripts/turbo.mjs';

export const codeRoot = fileURLToPath(new URL('../../', import.meta.url));

// sops looks for the age key under %AppData% on Windows rather than ~/.config; keep the
// ~/.config location when it exists there so a shared setup keeps working.
function defaultAgeKeyFile(source) {
  const unix = path.join(os.homedir(), '.config/sops/age/keys.txt');
  if (process.platform !== 'win32' || !source.APPDATA || fs.existsSync(unix)) return unix;
  return path.join(source.APPDATA, 'sops/age/keys.txt');
}
export function localEnvironment(source = process.env, cwd = process.cwd()) {
  const directory = fs.realpathSync.native(cwd);
  if (
    directory !== path.resolve(codeRoot) &&
    !directory.startsWith(path.resolve(codeRoot) + path.sep)
  )
    throw new Error('本地状态入口必须在 Pressay 工作区内执行');
  const state = path.join(codeRoot, 'node_modules/.cache/pressay');
  // Short path temporary directory explicitly declared for release transactions: Product internal paths exceed the unix socket limit under deep checkout.
  const declared = source.PRESSAY_SOCKET_SAFE_TMPDIR;
  if (declared && !path.isAbsolute(declared))
    throw new Error('PRESSAY_SOCKET_SAFE_TMPDIR 必须是绝对路径');
  const temporary = declared || path.resolve(codeRoot, 'artifacts/commands/verify/tmp');
  const directories = {
    TMPDIR: temporary,
    TMP: temporary,
    TEMP: temporary,
    XDG_CACHE_HOME: path.join(state, 'cache'),
    XDG_CONFIG_HOME: path.join(state, 'config'),
    XDG_DATA_HOME: path.join(state, 'data'),
    XDG_STATE_HOME: path.join(state, 'state'),
    NODE_COMPILE_CACHE: path.join(state, 'node-compile'),
    GRADLE_USER_HOME: path.join(state, 'gradle'),
    ANDROID_USER_HOME: path.join(state, 'android'),
    DOTNET_CLI_HOME: path.join(state, 'dotnet'),
    NUGET_PLUGINS_CACHE_PATH: path.join(state, 'nuget-plugins'),
    CP_HOME_DIR: path.join(state, 'cocoapods'),
    BUNDLE_USER_HOME: path.join(state, 'bundler'),
    SWIFTPM_MODULECACHE_OVERRIDE: path.join(state, 'swift'),
    CLANG_MODULE_CACHE_PATH: path.join(state, 'clang'),
  };
  for (const value of Object.values(directories)) fs.mkdirSync(value, { recursive: true });
  const bundlerDownloads = prepareBundlerDownloadCache(directories.BUNDLE_USER_HOME, source);
  const gradleDownloads = prepareGradleDownloadCaches(directories.GRADLE_USER_HOME, source);
  const jvmState = {
    'java.io.tmpdir': directories.TMPDIR,
    'java.util.prefs.userRoot': path.join(state, 'java-preferences'),
    'kotlin.daemon.options': `runFilesPath=${path.join(state, 'kotlin/daemon')}`,
  };
  for (const value of [jvmState['java.util.prefs.userRoot'], path.join(state, 'kotlin/daemon')])
    fs.mkdirSync(value, { recursive: true });
  const jvmOptions = Object.entries(jvmState)
    .map(([key, value]) => `-D${key}="${value.replaceAll('\\', '/')}"`)
    .join(' ');
  const inheritedJvmOptions = source.JAVA_TOOL_OPTIONS?.trim() || '';
  const javaToolOptions = inheritedJvmOptions.endsWith(jvmOptions)
    ? inheritedJvmOptions
    : [inheritedJvmOptions, jvmOptions].filter(Boolean).join(' ');
  const globalConfig = path.join(state, 'config/global.npmrc');
  if (!fs.existsSync(globalConfig)) fs.writeFileSync(globalConfig, '');
  return {
    ...databaseEnvironment(source),
    ...directories,
    DF_SOURCE_DOWNLOAD_CACHE_ROOT: sourceCacheRoot(source),
    ...packageManagerCaches(source),
    ...nativeDependencyCaches(source),
    ...bundlerDownloads,
    RestoreConfigFile: path.join(codeRoot, 'scripts/development/cache/NuGet.Config'),
    ...gradleDownloads,
    ...electronToolCaches(source),
    PLAYWRIGHT_BROWSERS_PATH: playwrightCacheDirectory(source),
    PLAYWRIGHT_SKIP_BROWSER_GC: '1',
    JAVA_TOOL_OPTIONS: javaToolOptions,
    ...(process.platform === 'darwin' ? { WATCHPACK_POLLING: '100' } : {}),
    BROWSERSLIST_ROOT_PATH: path.resolve(codeRoot),
    npm_config_userconfig: path.join(codeRoot, '.npmrc'),
    npm_config_globalconfig: globalConfig,
    RCT_SKIP_CACHES: '1',
    TURBO_CACHE_DIR: turboCacheDirectory(source, { cwd: source.INIT_CWD || directory }),
    SOPS_AGE_KEY_FILE: source.SOPS_AGE_KEY_FILE || defaultAgeKeyFile(source),
    TART_HOME: path.resolve(codeRoot, 'artifacts/tart'),
    ...(fs.existsSync(path.join(os.homedir(), '.config/deepflywheel/host-vm/id_ed25519'))
      ? {
          DF_HOST_VM_SSH_KEY:
            source.DF_HOST_VM_SSH_KEY ||
            path.join(os.homedir(), '.config/deepflywheel/host-vm/id_ed25519'),
        }
      : {}),
    DF_PORTS_LEASE_FILE: path.resolve(codeRoot, 'artifacts/commands/dev/port-leases.json'),
    DEV_LOG_DIR: path.resolve(codeRoot, 'artifacts/devlogs'),
  };
}
