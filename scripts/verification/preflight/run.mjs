#!/usr/bin/env node
import { IOS_SIMULATOR_REQUIREMENTS } from '../../../apps/mobile/scripts/ios-test-requirements.mjs';
import { androidRequirements } from '../../../apps/mobile/scripts/android-toolchain.mjs';
import { assertDesktopTestCollection } from '../../../apps/desktop/scripts/verification/verify-test-collection.mjs';

import { availableParallelism, totalmem } from 'node:os';
import { promisify } from 'node:util';
import { spawnSync, execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import {
  resolveE2ERoute,
  resolveHostVmRoute,
} from '../../../scripts/toolchain/scripts/agent-delivery/macos-routing.mjs';
import {
  resolveAndroidRoute,
  resolveIosHostRoute,
  resolveWindowsHostRoute,
} from '../../../scripts/toolchain/scripts/agent-delivery/platform-routing.mjs';
import { windowsHostDependencyPowerShell } from '../../../scripts/toolchain/scripts/windows-host/powershell.mjs';
import {
  openWindowsHost,
  probeGuest,
  resolveWindowsHost,
} from '../../../scripts/toolchain/scripts/windows-host/channel.mjs';
import { assertPressayElectronUpdateRuntime } from './check-electron-update-runtime.mjs';
import {
  parsePressayReleasePlatforms,
  pressayPreflightResources,
  selectedPressayReleasePlatforms,
} from '../gates.mjs';
import {
  dependencyClosure,
  workspaceDependencyBuildArguments,
  workspacePackages,
} from '../../../scripts/toolchain/scripts/verification.mjs';
import { spawnWithResourceLocks } from '../../../scripts/toolchain/scripts/agent-delivery/resource-locks.mjs';
import {
  assertCurrentMacUpdatePackage,
  macUpdateManifestPath,
} from '../../../apps/desktop/scripts/mac-package/mac-update-provenance.mjs';
import {
  assertCurrentWindowsPackage,
  windowsInstaller,
  windowsPackageManifest,
  windowsTestInstaller,
  windowsTestPackageManifest,
  windowsTestX64PayloadArchive,
} from '../../../apps/desktop/scripts/windows-package/windows-package-provenance.mjs';
import {
  cleanupWindowsTestCertificatePowerShell,
  createWindowsTestCertificateIdentity,
  createWindowsTestCertificatePowerShell,
  ownedWindowsTestCertificatePaths,
} from '../../../apps/desktop/scripts/windows-package/windows-test-certificate.mjs';

const scriptPath = fileURLToPath(import.meta.url);
const scriptRoot = path.dirname(scriptPath);
const gitRoot = path.resolve(scriptRoot, '../../..');
const implementationRoot = path.join(gitRoot);
const pressayRoot = implementationRoot;
const desktopRoot = path.join(pressayRoot, 'apps', 'desktop');
const mobileRoot = path.join(pressayRoot, 'apps', 'mobile');
const adminRoot = path.join(pressayRoot, 'apps', 'admin');
const serverRoot = path.join(pressayRoot, 'apps', 'server');
const webRoot = path.join(pressayRoot, 'apps', 'web');
const resourceLockedArgument = '--resource-locked';

const preflightStages = new Map([
  ['dist-prerequisites', checkDistPrerequisites],
  ['product-inputs', checkProductInputsAndAssets],
  ['diagnostics-channels', checkDiagnosticsChannels],
  ['localization', checkLocalization],
  ['test-collection', checkTestCollection],
  ['script-syntax', checkScriptSyntax],
  ['platform-dependencies', checkPlatformDependencies],
  ['certificate-and-provenance', checkCertificateAndProvenance],
  ['windows-host', checkWindowsHost],
]);

const allApps = ['admin', 'desktop', 'docs', 'mobile', 'server', 'web'];
let scopedApps = null;
let combined = false;
let scopedPackages = [];
let workspaceDirectories = new Set();
let prPlatforms = null;
let scopedPurpose = 'pr';
const selectedApp = (app) => scopedApps === null || scopedApps.includes(app);
const executionPlatforms = () => prPlatforms ?? selectedPressayReleasePlatforms();
const selectedPlatform = (platform) => {
  const platforms = executionPlatforms();
  return platforms === null || platforms.includes(platform);
};
export function pressayPreflightPathSelected(file, directories, platforms = null) {
  if (
    file === 'scripts/artwork/generate-dmg-artwork.test.ts' &&
    platforms !== null &&
    !platforms.includes('macos')
  )
    return false;
  const match = /^((?:apps|packages)\/[^/]+)\/(.*)$/u.exec(file);
  if (!match) return true;
  if (directories !== null && !directories.has(match[1])) return false;
  if (platforms !== null && match[1] === 'apps/mobile') {
    const native = /^(android|ios)(?:\/|$)/u.exec(match[2]);
    if (native && !platforms.includes(native[1])) return false;
  }
  return true;
}
const scopedPath = (file) =>
  pressayPreflightPathSelected(
    file,
    scopedApps === null ? null : workspaceDirectories,
    process.platform === 'win32' ? executionPlatforms() : prPlatforms,
  );
export function pressayPreflightStages({
  apps = null,
  platforms = null,
  purpose = 'pr',
  prPlatforms = null,
  dependenciesPrepared = false,
} = {}) {
  if (!['pr', 'release'].includes(purpose)) throw new Error('未知预检用途');
  if (purpose === 'pr' && platforms !== null) throw new Error('PR 预检不接受发布平台筛选');
  if (prPlatforms !== null && (purpose !== 'pr' || apps === null))
    throw new Error('PR 平台范围要求局部 PR 预检');
  if (apps?.some((app) => !allApps.includes(app))) throw new Error('未知 Pressay App 范围');
  const selectedPlatforms = prPlatforms ?? platforms;
  return [...preflightStages.keys()].filter((stage) => {
    if (stage === 'dist-prerequisites' && dependenciesPrepared) return false;
    if (stage === 'certificate-and-provenance' && purpose !== 'release') return false;
    if (
      stage === 'windows-host' &&
      selectedPlatforms !== null &&
      !selectedPlatforms.includes('windows')
    )
      return false;
    if (!apps) return true;
    if (stage === 'platform-dependencies')
      return apps.some((app) => ['desktop', 'mobile'].includes(app));
    if (['certificate-and-provenance', 'windows-host'].includes(stage))
      return apps.includes('desktop');
    return true;
  });
}

export function pressayScriptPaths(repositoryPaths) {
  return repositoryPaths
    .filter((repositoryPath) => /\.(?:cjs|js|mjs)$/u.test(repositoryPath))
    .filter(
      (repositoryPath) =>
        repositoryPath.startsWith('scripts/toolchain/scripts/agent-delivery/') ||
        repositoryPath.startsWith('scripts/toolchain/scripts/host-vm/') ||
        repositoryPath.startsWith('scripts/toolchain/scripts/windows-host/') ||
        repositoryPath.startsWith('scripts/') ||
        /^(?:apps|packages)\/[^/]+\/scripts\//u.test(repositoryPath),
    )
    .sort();
}

// Standalone packages and immutable release snapshots have their own toolchains.
const isActiveProductTestPath = (file) =>
  /^(?:apps|packages|scripts|tests)\//u.test(file) &&
  !/^packages\/[^/]+\/(?:code|releases)\//u.test(file);

export function pressayVitestManifestPaths(repositoryPaths) {
  return repositoryPaths.filter(
    (file) =>
      file === 'package.json' || (isActiveProductTestPath(file) && file.endsWith('/package.json')),
  );
}

export function pressayPlaywrightConfigPaths(repositoryPaths) {
  return repositoryPaths
    .filter(
      (repositoryPath) =>
        isActiveProductTestPath(repositoryPath) &&
        /\/playwright(?:\.[^/]+)*\.config\.[cm]?[jt]s$/u.test(repositoryPath),
    )
    .sort();
}

/** Rules for identifying test files within the tree: Naming conventions for each runner, and the denominator of the difference between the collected sets. */
const PRESSAY_TEST_FILE_PATTERN =
  /(?:\.(?:test|spec)\.[cm]?[jt]sx?|\.test\.ps1|(?:Test|Tests)\.(?:kt|swift|cs))$/u;

export function pressayTestFilePaths(repositoryPaths) {
  return repositoryPaths
    .filter(isActiveProductTestPath)
    .filter((repositoryPath) => PRESSAY_TEST_FILE_PATTERN.test(repositoryPath))
    .sort();
}

/** Node tests are conducted against the actual acceptance script's single-layer glob, and are not included in the native test exemptions. */
export function pressayRepositoryTestPaths(repositoryPaths, manifest) {
  if (
    (manifest.dfLocalScripts ?? manifest.scripts)?.['verify:repository'] !==
    'node --test tests/repository/*.test.mjs'
  ) {
    throw new Error('Pressay 仓库测试入口与收集规则不一致');
  }
  const paths = repositoryPaths.filter((file) =>
    /^tests\/repository\/[^/]+\.test\.mjs$/u.test(file),
  );
  if (paths.length === 0) throw new Error('Pressay 仓库测试入口没有收集到文件');
  return paths.sort();
}

/**
 * Tests that are not collected by the JS runner must be registered here, and the entry point where they are actually executed must be specified.
 * Registered by the discovery granularity of execution entry. Gradle and XCTest automatically discover directories, and the Windows clipboard access explicitly calls the script.
 */
export const PRESSAY_NATIVE_TEST_ENTRIES = Object.freeze([
  Object.freeze({
    prefix: 'apps/desktop/tests/host/windows/OutputMuteTests.cs',
    entry: 'pnpm run verify --gate windows-helper',
    reason: 'The Windows helper gate runs the C# mute tests against simulated playback devices.',
  }),
  Object.freeze({
    prefix: 'apps/desktop/tests/host/windows/clipboard-guard.test.ps1',
    entry: 'pnpm run verify --gate windows-helper',
    reason: '剪贴板恢复测试征用 Windows 客机剪贴板，由 helper 门禁上传并显式调用',
  }),
  Object.freeze({
    prefix: 'apps/mobile/android/app/src/test/',
    entry: 'pnpm --dir apps/mobile run test:android',
    reason: 'Kotlin JVM 单测由 Gradle 单测任务按约定发现同目录用例，随默认验收执行',
  }),
  Object.freeze({
    prefix: 'apps/mobile/android/app/src/androidTest/',
    entry: 'pnpm --dir apps/mobile run test:android:instrumentation',
    reason: 'Android instrumentation 需要本轮临时 AVD clone，属派生独占，随默认验收执行',
  }),
  Object.freeze({
    prefix: 'apps/mobile/ios/PressayMobileTests/',
    entry: 'pnpm run verify --gate ios-host',
    reason: 'XCTest 征用宿主 CoreSimulator 与音频，属宿主独占，只在 ios-host 门禁执行',
  }),
]);

/**
 * Split the entire test file set into two parts: "to be collected by the JS runner" and "registered native entry".
 * No file matching any registration item was found, an error occurred: Invalid exclusion will silently expand the exemption scope.
 * The expanded manifestation is that "it has always been green".
 */
export function resolvePressayTestCoveragePlan(testPaths, entries = PRESSAY_NATIVE_TEST_ENTRIES) {
  const native = new Map();
  for (const entry of entries) {
    if (!entry?.prefix?.startsWith('apps/')) {
      throw new Error(`原生测试登记路径无效：${entry?.prefix ?? '(empty)'}`);
    }
    if (!entry.entry?.trim()) throw new Error(`原生测试登记缺少执行入口：${entry.prefix}`);
    if (!entry.reason?.trim()) throw new Error(`原生测试登记缺少理由：${entry.prefix}`);
    if (native.has(entry.prefix)) throw new Error(`原生测试登记重复：${entry.prefix}`);
    const matched = testPaths.filter((testPath) => testPath.startsWith(entry.prefix));
    if (matched.length === 0) throw new Error(`原生测试登记已失效或目录为空：${entry.prefix}`);
    native.set(entry.prefix, matched);
  }
  const nativePaths = new Set([...native.values()].flat());
  return {
    native: [...native.entries()].map(([prefix, paths]) => ({ prefix, paths })),
    collectable: testPaths.filter((testPath) => !nativePaths.has(testPath)),
  };
}
export function windowsCertificatePolicyPowerShell(thumbprint) {
  const paths = ownedWindowsTestCertificatePaths(thumbprint);
  return String.raw`
$ErrorActionPreference = 'Stop'
if (-not (Test-Path -LiteralPath '${paths[0]}')) { throw 'owned_certificate_missing_from_my' }
if (Test-Path -LiteralPath '${paths[1]}') { throw 'owned_certificate_must_not_enter_root' }
if (Test-Path -LiteralPath '${paths[2]}') { throw 'owned_certificate_must_not_enter_trusted_publisher' }
$certificate = Get-Item -LiteralPath '${paths[0]}'
$private = [Security.Cryptography.X509Certificates.RSACertificateExtensions]::GetRSAPrivateKey($certificate)
$public = [Security.Cryptography.X509Certificates.RSACertificateExtensions]::GetRSAPublicKey($certificate)
try {
  if ($private -isnot [Security.Cryptography.RSACng] -or $private.KeySize -ne 2048 -or
      $private.Key.Provider.Provider -ne 'Microsoft Software Key Storage Provider' -or
      $private.Key.ExportPolicy -ne [Security.Cryptography.CngExportPolicies]::None) { throw 'unexpected_test_private_key_policy' }
  $bytes = [Text.Encoding]::UTF8.GetBytes('Pressay offline signing preflight')
  $signature = $private.SignData($bytes, [Security.Cryptography.HashAlgorithmName]::SHA256, [Security.Cryptography.RSASignaturePadding]::Pkcs1)
  if (-not $public.VerifyData($bytes, $signature, [Security.Cryptography.HashAlgorithmName]::SHA256, [Security.Cryptography.RSASignaturePadding]::Pkcs1)) { throw 'test_private_key_signature_failed' }
} finally {
  if ($public) { $public.Dispose() }
  if ($private) { $private.Dispose() }
  $certificate.Dispose()
}
Write-Output 'PRESSAY_PREFLIGHT_CERTIFICATE_OK'
`;
}

export function windowsCertificateCleanupPowerShell(distinguishedName) {
  return (
    cleanupWindowsTestCertificatePowerShell({ distinguishedName }) +
    "\nWrite-Output 'PRESSAY_PREFLIGHT_CERTIFICATE_CLEAN'\n"
  );
}

function runChecked(command, args, { cwd = gitRoot, capture = false, timeout } = {}) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: capture ? 'utf8' : undefined,
    stdio: capture ? 'pipe' : 'inherit',
    timeout,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const detail = capture ? `${result.stdout ?? ''}${result.stderr ?? ''}`.trim() : '';
    throw new Error(
      `${command} ${args.join(' ')} 失败（exit=${String(result.status)}）${detail ? `\n${detail}` : ''}`,
    );
  }
  return capture ? String(result.stdout ?? '').trim() : '';
}

function runNode(relativeScript, args = [], cwd = gitRoot) {
  runChecked(process.execPath, [path.join(gitRoot, relativeScript), ...args], { cwd });
}

function runVitest(packageRoot, files, { capture = false } = {}) {
  const vitest = path.join(packageRoot, 'node_modules', 'vitest', 'vitest.mjs');
  if (!existsSync(vitest)) throw new Error(`缺少 Vitest 可执行文件：${vitest}`);
  return runChecked(process.execPath, [vitest, ...files], { cwd: packageRoot, capture });
}

function checkDistPrerequisites() {
  // The preflight loads the vitest/astro configuration and test cases, which will import the dist of the in-process workspace package.
  // (cold checkout)
  // No one built them first. Here are the dependency closures for five Pressay Apps using pnpm `^...`:
  // Build the dist for these libraries, instead of manually listing the package dependencies—manual lists will silently omit new dependencies.
  // Only build the workspace library: The building, packaging, and installation of the product app are still the responsibility of each access control system.
  const args = workspaceDependencyBuildArguments(scopedApps ?? allApps, scopedPackages);
  if (args) runChecked('pnpm', args);
}

function checkProductInputsAndAssets() {
  // Fail before collection and coverage if the actual probes cannot run.
  if (selectedApp('server')) {
    const encoders = runChecked('ffmpeg', ['-hide_banner', '-encoders'], { capture: true });
    if (!/\blibopus\b/u.test(encoders)) throw new Error('FFmpeg requires the libopus encoder');
  }
  if (scopedApps === null || prPlatforms === null) {
    runNode('scripts/verification/preflight/check-product-inputs.mjs');
  } else {
    runNode('scripts/verification/preflight/check-product-inputs.mjs', [
      '--components',
      ...workspaceDirectories,
    ]);
  }
}

function checkDiagnosticsChannels() {
  if (
    scopedApps === null ||
    prPlatforms === null ||
    selectedApp('desktop') ||
    selectedApp('server')
  ) {
    runNode('scripts/verification/preflight/check-diagnostics-events.mjs');
  }
  if (scopedApps === null || prPlatforms === null || selectedApp('mobile')) {
    runNode('scripts/verification/preflight/check-native-log-gating.mjs');
  }
}

function checkLocalization() {
  if (selectedApp('desktop'))
    runNode(
      'apps/desktop/scripts/localization/check-localizations.mjs',
      ['--release'],
      desktopRoot,
    );
  // In combined PR and Full plans these exact commands run in the app gates.
  // Standalone preflight and release still have to prove them here.
  if (!combined && selectedApp('admin'))
    runNode('apps/admin/scripts/check-localizations.mjs', [], adminRoot);
  if (!combined && selectedApp('mobile'))
    runNode('apps/mobile/scripts/localization/check-localizations.mjs', [], mobileRoot);
  if (!combined && selectedApp('mobile'))
    runNode('apps/mobile/scripts/localization/check-native-localizations.mjs', [], mobileRoot);
  // tests/locale/localization.test.ts Asserts the astro build output (dist/**), for use by web
  // Verify all components (build first, then test); Preflight does not build the product app, but runs only the usage cases without reading the build output.
  if (selectedApp('web'))
    runVitest(webRoot, [
      'run',
      'tests/locale/copy-parity.test.ts',
      '--silent=passed-only',
      '--reporter=dot',
    ]);
  if (selectedApp('server'))
    runVitest(serverRoot, [
      'run',
      'tests/platform/http/user-visible-outbound-ownership.test.ts',
      'tests/platform/http/user-visible-outbound.test.ts',
      'tests/platform/http/outbound-strict.test.ts',
      'tests/writing/language-integrity.test.ts',
      '--silent=passed-only',
      '--reporter=dot',
    ]);
}

const execAsync = promisify(execFile);

// Configurations in one package may share Vite caches. Keep them in one lane.
export async function collectPackages(packages, collect, concurrency = 2) {
  let next = 0;
  let failure;
  async function lane() {
    while (!failure && next < packages.length) {
      try {
        await collect(packages[next++]);
      } catch (error) {
        failure ??= error;
      }
    }
  }
  await Promise.all(Array.from({ length: concurrency }, lane));
  if (failure) throw failure;
}

export async function checkTestCollection() {
  const paths = gitFiles();
  // The collected data is accumulated according to the relative path of the repositories, and then subtracted from the entire set of test files within the tree.
  // Only assert that "each configuration collects non-empty test cases" can withstand empty runs, but cannot withstand reverse chain breaks.
  // A test file that has never been collected by the runner, yet it still shows "it has always been green".
  const collected = new Set();
  const desktopSuites = new Map();
  const includeProductTests = scopedApps === null;
  const inScope = (file) =>
    scopedPath(file) &&
    (includeProductTests ||
      file.startsWith('apps/') ||
      (scopedPackages.length > 0 && file.startsWith('packages/')));
  const packageJsonPaths = pressayVitestManifestPaths(paths.filter(inScope));
  let configurations = 0;
  let tests = 0;
  // Start the largest suites first. Vitest itself uses workers, so leave
  // headroom for their pools on machines with limited CPU or memory.
  const lanes = availableParallelism() >= 12 && totalmem() >= 32 * 1024 ** 3 ? 4 : 2;
  const heavy = [
    'apps/desktop/package.json',
    'apps/mobile/package.json',
    'apps/server/package.json',
  ];
  packageJsonPaths.sort((a, b) => Number(heavy.includes(b)) - Number(heavy.includes(a)));
  await collectPackages(
    packageJsonPaths,
    async (packageJsonPath) => {
      const packageRoot = path.dirname(path.join(gitRoot, packageJsonPath));
      const packageJson = JSON.parse(readFileSync(path.join(gitRoot, packageJsonPath), 'utf8'));
      if (
        !Object.values({ ...packageJson.scripts, ...packageJson.dfLocalScripts }).some((script) =>
          /\bvitest\b/u.test(script),
        )
      )
        return;
      const configDirectories = packageRoot === pressayRoot ? ['', 'config'] : [''];
      const configs = configDirectories.flatMap((directory) =>
        readdirSync(path.join(packageRoot, directory))
          .filter((name) => /^vitest.*\.config\.(?:cjs|js|mjs|mts|ts)$/u.test(name))
          .sort()
          .map((name) => path.join(directory, name)),
      );
      const targets = configs.length > 0 ? configs : [undefined];
      for (const config of targets) {
        const files = new Set();
        const vitest = path.join(packageRoot, 'node_modules', 'vitest', 'vitest.mjs');
        const { stdout: output } = await execAsync(
          process.execPath,
          [vitest, 'list', ...(config ? ['--config', config] : [])],
          { cwd: packageRoot, maxBuffer: 16 * 1024 * 1024 },
        );
        let count = 0;
        for (const line of output.split(/\r?\n/u)) {
          const file = line.split(' > ', 1)[0]?.trim();
          if (!file || !PRESSAY_TEST_FILE_PATTERN.test(file)) continue;
          const resolved = path.resolve(packageRoot, file);
          collected.add(path.relative(gitRoot, resolved).replaceAll(path.sep, '/'));
          if (packageRoot === desktopRoot && file.endsWith('.test.ts')) {
            files.add(path.relative(desktopRoot, resolved).replaceAll(path.sep, '/'));
          }
          count += 1;
        }
        if (count === 0) {
          throw new Error(
            `Vitest 没有收集到测试：${path.relative(gitRoot, packageRoot)}${config ? `/${config}` : ''}`,
          );
        }
        configurations += 1;
        tests += count;
        if (packageRoot === desktopRoot) desktopSuites.set(config, files);
      }
    },
    lanes,
  );
  if (selectedApp('desktop')) {
    assertDesktopTestCollection(
      desktopSuites.get('vitest.config.ts') ?? new Set(),
      desktopSuites.get('vitest.host.config.ts') ?? new Set(),
    );
  }
  process.stdout.write(
    `[pressay-preflight] Vitest ${configurations} 个配置共收集 ${tests} 条测试。\n`,
  );

  const playwrightConfigs = pressayPlaywrightConfigPaths(paths.filter(scopedPath));
  if (!scopedApps && playwrightConfigs.length === 0)
    throw new Error('Pressay 没有发现 Playwright 配置');
  let playwrightTests = 0;
  for (const repositoryPath of playwrightConfigs) {
    const packageRoot = path.dirname(path.join(gitRoot, repositoryPath));
    const config = path.basename(repositoryPath);
    const projectRequire = createRequire(path.join(packageRoot, 'package.json'));
    const cli = projectRequire.resolve('@playwright/test/cli');
    const output = runChecked(
      process.execPath,
      [cli, 'test', '--config', config, '--list', '--reporter=json'],
      { cwd: packageRoot, capture: true },
    );
    // The suite.file is relative to config.rootDir (testDir), not relative to the package root. Parsing it relative to the package root will result in an invalid path.
    const parsed = JSON.parse(output);
    const rootDir = parsed.config?.rootDir ?? packageRoot;
    let count = 0;
    const walk = (suites) => {
      for (const suite of suites ?? []) {
        if (suite.file) {
          collected.add(
            path.relative(gitRoot, path.resolve(rootDir, suite.file)).replaceAll(path.sep, '/'),
          );
        }
        count += suite.specs?.length ?? 0;
        walk(suite.suites);
      }
    };
    walk(parsed.suites);
    if (count === 0) throw new Error(`Playwright 没有收集到测试：${repositoryPath}`);
    playwrightTests += count;
  }
  process.stdout.write(
    `[pressay-preflight] Playwright ${playwrightConfigs.length} 个配置共收集 ` +
      `${playwrightTests} 条测试。\n`,
  );

  if (includeProductTests) {
    const manifest = JSON.parse(readFileSync(path.join(gitRoot, 'package.json'), 'utf8'));
    const repositoryTests = pressayRepositoryTestPaths(paths, manifest);
    for (const file of repositoryTests) collected.add(file);
    process.stdout.write(
      `[pressay-preflight] Node 仓库测试入口收集 ${repositoryTests.length} 个文件。\n`,
    );
  }

  const plan = resolvePressayTestCoveragePlan(
    pressayTestFilePaths(paths.filter(inScope)),
    PRESSAY_NATIVE_TEST_ENTRIES.filter((entry) => scopedPath(entry.prefix)),
  );
  const orphans = plan.collectable.filter((testPath) => !collected.has(testPath));
  if (orphans.length > 0) {
    throw new Error(
      [
        '以下测试文件不被任何 runner 收集，因而从未执行：',
        ...orphans.map((testPath) => `  ${testPath}`),
        '补进某个 runner 的收集范围，或按原生入口登记到 PRESSAY_NATIVE_TEST_ENTRIES。',
      ].join('\n'),
    );
  }
  for (const { prefix, paths } of plan.native) {
    process.stdout.write(
      `[pressay-preflight] 原生入口覆盖 ${String(paths.length)} 个文件：${prefix}\n`,
    );
  }
  process.stdout.write(
    `[pressay-preflight] 测试文件全集 ${String(plan.collectable.length + plan.native.reduce((sum, item) => sum + item.paths.length, 0))} 个，断链 0。\n`,
  );
}

async function checkScriptSyntax() {
  const scopedPr = scopedApps !== null && prPlatforms !== null;
  const candidates = gitFiles().filter(scopedPath);
  const scripts = pressayScriptPaths(
    scopedPr
      ? candidates.filter(
          (file) =>
            /^(?:apps|packages)\//u.test(file) ||
            file === 'scripts/verification/e2e/desktop-mirror-inputs.mjs',
        )
      : candidates,
  );
  if (!scopedPr && scripts.length === 0)
    throw new Error('Pressay preflight 没有发现可检查的 Node 脚本');
  let next = 0;
  let failure;
  async function lane() {
    while (!failure && next < scripts.length) {
      const file = scripts[next++];
      await new Promise((resolve) =>
        execFile(
          process.execPath,
          ['--check', path.join(gitRoot, file)],
          { cwd: gitRoot },
          (error, stdout, stderr) => {
            if (error) failure ??= new Error(file + ' ' + stderr, { cause: error });
            resolve();
          },
        ),
      );
    }
  }
  await Promise.all(Array.from({ length: 4 }, lane));
  if (failure) throw failure;
  process.stdout.write(`[pressay-preflight] Node 脚本语法 ${scripts.length}/${scripts.length}。\n`);
}

export function gitFiles(root = gitRoot) {
  const output = runChecked(
    'git',
    ['ls-files', '--cached', '--others', '--exclude-standard', '-z'],
    { cwd: root, capture: true },
  );
  // The Git index still contains delete items that have not been committed; the test set is based on the files actually present in the current working tree.
  return output.split('\0').filter((file) => file && existsSync(path.join(root, file)));
}

/**
 * Platform dependencies are judged on a per-platform basis according to machine routing. No machine's specific configuration is taken as a hard prerequisite for the entire company:
 * For macOS desktop channels, there are passenger-to-passenger connections without a back-to-host mechanism; for iOS/Android/Windows, there is no execution environment, marked as "not executed".
 * The subsequent access control will be skipped according to the same ruling; the named machines are registered as platforms with mandatory capabilities, resulting in a direct failure at the ruling stage.
 * Only require the host tools used by the selected desktop targets.
 */
function checkPlatformDependencies() {
  const full = scopedApps === null && executionPlatforms() === null;
  const desktop = selectedApp('desktop');
  const mobile = selectedApp('mobile');
  const macos = desktop && selectedPlatform('macos');
  const e2eRoute = macos ? resolveE2ERoute() : null;
  const hostVmRoute = macos ? resolveHostVmRoute() : null;
  if (desktop) {
    const electron = assertPressayElectronUpdateRuntime();
    if (full) {
      process.stdout.write(
        `[pressay-preflight] Electron ${electron.resolvedVersion} 满足更新运行时安全下限；` +
          `上游支持至 ${electron.supportEndsOn}。\n`,
      );
    }
    const commands =
      process.platform !== 'win32' || macos
        ? ['codesign', 'ditto', 'security', 'swift', 'xcrun', 'zipinfo']
        : [];
    if (selectedPlatform('windows') && process.platform === 'win32')
      commands.push('pwsh.exe', 'pnpm', 'ssh.exe', 'scp.exe', 'git.exe');
    if (full) commands.push('git', 'node', 'pnpm');
    for (const command of commands)
      runChecked(process.platform === 'win32' ? 'where.exe' : '/usr/bin/which', [command], {
        capture: true,
      });
  }

  const ios =
    mobile && selectedPlatform('ios')
      ? resolveIosHostRoute(undefined, IOS_SIMULATOR_REQUIREMENTS)
      : null;
  const android =
    mobile && selectedPlatform('android') ? resolveAndroidRoute(androidRequirements()) : null;
  const windows = desktop && selectedPlatform('windows') ? resolveWindowsHostRoute() : null;
  if (windows?.route === 'execute') {
    // The Windows execution environment is declared by the native side (the verification rules): only native-side detection is performed here.
    // (Declaration parsing, tools, keys, or client exists), actual entry and probe return to the windows-host phase.
    resolveWindowsHost().driver.probe();
  }
  if (!full) return;
  const describe = (route, executed) =>
    route.route === 'execute' ? executed : `未执行（${route.reason.split('\n')[0]}）`;
  process.stdout.write(
    `[pressay-preflight] ${ios.localHostName}：macOS AX=${hostVmRoute.route}、E2E/update=${e2eRoute.route}；` +
      `iOS ${describe(ios, `${ios.runtime?.version}/${ios.deviceType?.name}`)}；` +
      `Android ${describe(android, `${android.sourceAvd} API ${String(android.avd?.api)}/${android.avd?.abi}`)}；` +
      `Windows ${describe(windows, windows.label)}。\n`,
  );
}

function checkCertificateAndProvenance() {
  runVitest(desktopRoot, [
    'run',
    'tests/tooling/windows-package/windows-test-certificate.test.ts',
    'tests/tooling/windows-package/windows-package.test.ts',
    'tests/tooling/windows-package/windows-package-output.test.ts',
    'tests/tooling/windows-package/windows-package-provenance.test.ts',
    'tests/tooling/windows-package/windows-package-timeout-recovery.test.ts',
    'tests/tooling/windows-package/windows-installer-checksum.test.ts',
    ...(process.platform !== 'win32' || selectedPlatform('macos')
      ? ['tests/tooling/mac-package/macos-package.test.ts']
      : []),
    'tests/tooling/build-timing.test.ts',
    ...(process.platform !== 'win32' || selectedPlatform('macos')
      ? ['tests/tooling/mac-package/mac-update-builds.test.ts']
      : []),
    '--silent=passed-only',
    '--reporter=dot',
  ]);
  reportWindowsCandidate('production', [windowsInstaller, windowsPackageManifest]);
  reportWindowsCandidate('offline-test', [
    windowsTestInstaller,
    windowsTestPackageManifest,
    windowsTestX64PayloadArchive,
  ]);
  if (selectedPlatform('macos')) reportMacUpdateCandidate();
}

function reportWindowsCandidate(mode, files) {
  if (!files.some(existsSync)) {
    process.stdout.write(
      `[pressay-preflight] Windows ${mode} candidate：absent，后续从源码构建。\n`,
    );
    return;
  }
  try {
    const manifest = assertCurrentWindowsPackage(mode);
    process.stdout.write(
      `[pressay-preflight] Windows ${mode} candidate：current ${manifest.inputSha256}.\n`,
    );
  } catch (error) {
    process.stdout.write(
      `[pressay-preflight] Windows ${mode} candidate：stale，后续从源码重建（${error.message}）。\n`,
    );
  }
}

function reportMacUpdateCandidate() {
  if (!existsSync(macUpdateManifestPath)) {
    process.stdout.write('[pressay-preflight] macOS update candidate：absent，后续从源码构建。\n');
    return;
  }
  try {
    const manifest = assertCurrentMacUpdatePackage();
    process.stdout.write(
      `[pressay-preflight] macOS update candidate：current ${manifest.sourceInputSha256}.\n`,
    );
  } catch (error) {
    process.stdout.write(
      `[pressay-preflight] macOS update candidate：stale，后续从源码重建（${error.message}）。\n`,
    );
  }
}

export const requiresWindowsCertificateProbe = (purpose, platforms = null) =>
  purpose === 'release' && (platforms === null || platforms.includes('windows'));

async function checkWindowsHost() {
  const certificateRequired = requiresWindowsCertificateProbe(
    scopedPurpose,
    selectedPressayReleasePlatforms(),
  );
  const windows = resolveWindowsHostRoute();
  if (windows.route === 'not-executed') {
    process.stdout.write(
      `[pressay-preflight] Windows 执行环境未执行：${windows.reason.split('\n')[0]}\n`,
    );
    return;
  }
  const host = resolveWindowsHost();
  const identity = createWindowsTestCertificateIdentity(
    `preflight${randomUUID().replaceAll('-', '')}`,
  );
  // Entering, caching, and restoring are exclusive to the windows-host channel; this section only describes the facts that need to be proven during the preflight.
  const session = await openWindowsHost({ host });
  let failure;
  try {
    const facts = await session.facts();
    await session.assertInteractiveSession(facts);
    await probeGuest(() => session.assertStagingRoundTrip());
    // The Node/pnpm of the executor determines the toolchain based on the repository's declaration, and does not compare with the host: the host itself may have drifted.
    // The access behavior should not vary depending on which host happens to have what installed.
    const toolchain = repositoryToolchain();
    const dependency = await probeGuest(() =>
      session.run(windowsHostDependencyPowerShell({ packageManager: toolchain.packageManager }), {
        label: 'Windows 执行环境依赖探针',
        marker: 'DF_WINDOWS_PREFLIGHT_OK',
      }),
    );
    const dependencyProofSource = /DF_WINDOWS_PREFLIGHT_OK:(\{.*\})/u.exec(dependency.stdout)?.[1];
    if (!dependencyProofSource) {
      throw new Error(`Windows 执行环境依赖探针没有成功标记：${dependency.output}`);
    }
    const dependencyProof = JSON.parse(dependencyProofSource);
    assertToolchainMajor('Node', toolchain.node, dependencyProof.nodeVersion);
    assertToolchainMajor('pnpm', toolchain.pnpm, dependencyProof.pnpmVersion);
    if (certificateRequired) {
      runChecked(
        process.execPath,
        [
          path.join(desktopRoot, 'scripts', 'windows-package', 'run-windows-package-probe.mjs'),
          '--validate-script',
        ],
        { cwd: desktopRoot },
      );
      const certificateOutput = await session.run(
        createWindowsTestCertificatePowerShell(identity),
        {
          label: 'Windows 离线测试证书创建',
        },
      );
      const thumbprint = /PRESSAY_TEST_CERT:([A-F0-9]{40})/u.exec(certificateOutput.stdout)?.[1];
      if (!thumbprint) throw new Error('Windows preflight 没有返回本轮测试证书指纹');
      await session.run(windowsCertificatePolicyPowerShell(thumbprint), {
        label: 'Windows 证书策略探针',
        marker: 'PRESSAY_PREFLIGHT_CERTIFICATE_OK',
      });
    }
    process.stdout.write(
      `[pressay-preflight] Windows 执行环境 ${host.label}（${facts.computerName}，${facts.architecture}，` +
        `PowerShell ${facts.powerShellVersion}）依赖、暂存区往返与交互会话通过` +
        (certificateRequired ? '，证书策略通过。\n' : '；PR 测试不探测发行证书策略。\n'),
    );
  } catch (error) {
    failure = error;
  } finally {
    try {
      if (certificateRequired)
        await session.run(windowsCertificateCleanupPowerShell(identity.distinguishedName), {
          label: 'Windows preflight 证书清理',
          marker: 'PRESSAY_PREFLIGHT_CERTIFICATE_CLEAN',
        });
    } catch (error) {
      failure = failure
        ? new AggregateError([failure, error], 'Windows preflight 与证书清理均失败')
        : error;
    }
    try {
      await session.close();
    } catch (error) {
      failure = failure
        ? new AggregateError([failure, error], 'Windows preflight 与执行环境还原均失败')
        : error;
    }
  }
  if (failure) throw failure;
}

/** Toolchain declared in the repository: Node is used for `.nvmrc`, and pnpm uses the packageManager specified in this product's package.json file. */
export function repositoryToolchain({
  nvmrc = readFileSync(path.join(implementationRoot, '.nvmrc'), 'utf8'),
  packageManager = JSON.parse(readFileSync(path.join(implementationRoot, 'package.json'), 'utf8'))
    .packageManager,
} = {}) {
  const node = nvmrc.trim();
  const pnpm = /^pnpm@([0-9][^+\s]*)/u.exec(String(packageManager))?.[1];
  if (!/^\d+\.\d+\.\d+$/u.test(node) || !pnpm) {
    throw new Error('产品工具链声明无效：.nvmrc 或产品 package.json 的 packageManager');
  }
  return { node, pnpm, packageManager: String(packageManager).trim() };
}

export function assertToolchainMajor(label, requiredVersion, guestVersion) {
  const requiredMajor = /^(?:v)?(\d+)/u.exec(String(requiredVersion))?.[1];
  const guestMajor = /^(?:v)?(\d+)/u.exec(String(guestVersion))?.[1];
  if (!requiredMajor || !guestMajor || requiredMajor !== guestMajor) {
    throw new Error(
      `${label} 执行机版本线与仓库工具链不一致：仓库声明 ${String(requiredVersion)}，执行机 ${String(guestVersion)}`,
    );
  }
}

async function main(apps, selectedStages) {
  scopedApps = apps;
  if (apps !== null) {
    const packages = workspacePackages();
    const roots = [...apps.map((app) => `@pressay/${app}`), ...scopedPackages];
    const selected = new Set(roots.flatMap((name) => [...dependencyClosure({ name }, packages)]));
    workspaceDirectories = new Set(
      packages.filter((pkg) => selected.has(pkg.name)).map((pkg) => pkg.directory),
    );
  }
  const startedAt = Date.now();
  async function runStage(stageId) {
    const start = Date.now();
    process.stdout.write(`\n[pressay-preflight] ${stageId}...\n`);
    await preflightStages.get(stageId)();
    process.stdout.write(`[pressay-preflight] ${stageId} PASS (${Date.now() - start}ms)\n`);
  }
  // The guest round trips do not touch the local test tree. Keep the parent
  // resource locks until both lanes have finished, including on failure.
  const overlap = combined && selectedStages.includes('windows-host');
  const local = async () => {
    for (const id of selectedStages) if (!overlap || id !== 'windows-host') await runStage(id);
  };
  if (overlap) {
    const results = await Promise.allSettled([runStage('windows-host'), local()]);
    for (const result of results) if (result.status === 'rejected') throw result.reason;
  } else await local();
  process.stdout.write(
    `\n[pressay-preflight] PASS ${selectedStages.length}/${selectedStages.length} ` +
      `(${String(Date.now() - startedAt)}ms)\n`,
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === scriptPath) {
  const args = process.argv.slice(2);
  const locked = args.includes(resourceLockedArgument);
  const dependenciesPrepared = args.includes('--dependencies-prepared');
  if (dependenciesPrepared && !locked) throw new Error('独立预检须自行准备共享依赖');
  const options = args.filter(
    (arg) => arg !== resourceLockedArgument && arg !== '--dependencies-prepared',
  );
  let apps = null;
  for (let i = 0; i < options.length; i += 2) {
    if (options[i] === '--apps' && options[i + 1])
      apps = options[i + 1] === 'none' ? [] : options[i + 1].split(',');
    else if (
      options[i] === '--packages' &&
      /^@pressay\/[a-z0-9-]+(?:,@pressay\/[a-z0-9-]+)*$/u.test(options[i + 1] ?? '')
    )
      scopedPackages = options[i + 1].split(',');
    else if (options[i] === '--pr-platforms' && options[i + 1])
      prPlatforms = parsePressayReleasePlatforms(options[i + 1]);
    else if (options[i] === '--purpose' && options[i + 1]) scopedPurpose = options[i + 1];
    else throw new Error('未知 Pressay 预检参数');
  }
  if (apps?.length === 0 && !scopedPackages.length)
    throw new Error('空 App 范围必须指定待验证的共享包');
  combined = dependenciesPrepared && scopedPurpose === 'pr';
  const stages = pressayPreflightStages({
    apps,
    platforms: selectedPressayReleasePlatforms(),
    purpose: scopedPurpose,
    prPlatforms,
    dependenciesPrepared,
  });
  if (!locked) {
    const resources =
      apps && !apps.includes('desktop')
        ? ['worktree']
        : pressayPreflightResources(executionPlatforms());
    const result = spawnWithResourceLocks(
      process.execPath,
      [scriptPath, resourceLockedArgument, ...options],
      {
        cwd: gitRoot,
        resources,
        stdio: 'inherit',
      },
    );
    if (result.error) throw result.error;
    if (result.status !== 0) process.exitCode = result.status ?? 1;
  } else {
    await main(apps, stages);
  }
}
