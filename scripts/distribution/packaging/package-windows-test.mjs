#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import { createHash } from 'node:crypto';

import {
  INVOKE_NATIVE_FUNCTION,
  syncWindowsBuildCheckout,
} from '../../../scripts/toolchain/scripts/windows-host/build-checkout.mjs';
import { openWindowsHost } from '../../../scripts/toolchain/scripts/windows-host/channel.mjs';
import { assertResourceLockContext } from '../../../scripts/toolchain/scripts/agent-delivery/resource-locks.mjs';
import {
  powerShellQuote,
  windowsHostDependencyPowerShell,
} from '../../../scripts/toolchain/scripts/windows-host/powershell.mjs';
import {
  assertWindowsCoordinator,
  assertCleanInstallTarget,
  runWindowsPackageProbe,
} from '../../../apps/desktop/scripts/windows-package/run-windows-package-probe.mjs';
import {
  appRoot,
  packageVersion,
  windowsTestInstaller,
  windowsTestPreparationArguments,
  windowsTestPackageManifest,
  windowsTestPackageRoot,
  windowsTestUpdateRoot,
  windowsTestUpdateVersion,
  windowsTestX64PayloadArchive,
} from '../../../apps/desktop/scripts/windows-package/windows-package-provenance.mjs';
import { cleanWindowsPackageOutput } from '../../../apps/desktop/scripts/windows-package/windows-package-output.mjs';
import { timeBuildPhaseAsync } from '../../../apps/desktop/scripts/build-timing.mjs';
import {
  cleanupWindowsTestCertificatePowerShell,
  createWindowsTestCertificatePowerShell,
  createWindowsTestCertificateIdentity,
  ownedWindowsTestCertificatePaths,
} from '../../../apps/desktop/scripts/windows-package/windows-test-certificate.mjs';

/**
 * Offline Windows Installer Door Access Control System Configuration (the verification rules「Execution Machine Base Construction」).
 *
 * The host does only three things: synchronize the current round's HEAD to the execution mechanism build repository, hold the unique test certificate for this round, and create and recycle it.
 * Run the probe in the interactive session. The installation, building, packaging, and signing are all completed locally on the execution machine (scripts/windows-package/windows-native-build.mjs).
 * Host no longer packs for Windows, nor signs each PE individually.
 */
assertWindowsCoordinator();

const NATIVE_BUILD_MARKER = 'PRESSAY_WINDOWS_NATIVE_BUILD:';
const gitRoot = path.resolve(appRoot, '../..');
assertResourceLockContext(['windows-host', 'worktree'], gitRoot);

const preparationRoot = path.join(gitRoot, 'artifacts/desktop/windows-test-preparation');
const { phase, head: expectedHead } = windowsTestPreparationArguments(
  process.argv.slice(2),
  currentHead(),
);
if (phase !== 'check')
  execFileSync(process.execPath, ['scripts/verify-package-version.mjs'], {
    cwd: appRoot,
    stdio: 'inherit',
  });
let session, certificateIdentity, certificateThumbprint;
if (phase === 'all' || phase === 'prepare') await prepare();
if (phase === 'all' || phase === 'check' || phase === 'verify') {
  const prepared = readPreparation();
  session = await openWindowsHost();
  let sentinel = null;
  const errors = [];
  try {
    if (
      JSON.stringify(prepared.environment) !== JSON.stringify(await preparationEnvironment(session))
    )
      throw new Error('Windows 准备环境已失效');
    if (phase !== 'check') {
      await session.assertInteractiveSession();
      await assertCleanInstallTarget(session);
      sentinel = await prepareLegacySubjectSentinel();
      await runWindowsPackageProbe(session, {
        manifest: prepared.manifest,
        testSigning: true,
        hostFiles: Object.fromEntries(
          Object.entries(prepared.files).map(([key, value]) => [
            key,
            path.join(preparationRoot, value.name),
          ]),
        ),
      });
    }
    process.stdout.write(
      phase === 'check'
        ? 'PRESSAY_WINDOWS_PREPARATION_VALID\n'
        : 'PRESSAY_WINDOWS_REAL_VERIFICATION_OK\n',
    );
  } catch (error) {
    errors.push(error);
  } finally {
    if (sentinel) {
      try {
        await assertCertificateExists(sentinel);
      } catch (error) {
        errors.push(error);
      }
      try {
        await cleanupCertificate(sentinel);
      } catch (error) {
        errors.push(error);
      }
    }
    try {
      await session.close();
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length) throw new AggregateError(errors, 'Windows 验收或 ownership 清理失败');
}

function currentHead() {
  return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: gitRoot, encoding: 'utf8' }).trim();
}
function fileDigest(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}
function readPreparation() {
  const prepared = JSON.parse(fs.readFileSync(path.join(preparationRoot, 'prepared.json'), 'utf8'));
  if (execFileSync('git', ['status', '--porcelain=v1'], { cwd: gitRoot, encoding: 'utf8' }).trim())
    throw new Error('Windows 准备只接受当前干净候选');
  if (
    prepared.schemaVersion !== 1 ||
    prepared.head !== expectedHead ||
    Date.parse(prepared.expiresAt) <= Date.now() ||
    !Number.isFinite(Date.parse(prepared.expiresAt))
  )
    throw new Error('Windows 准备候选或签名有效期不符');
  for (const key of [
    'installer',
    'x64PayloadArchive',
    'updateInstaller',
    'updateMetadata',
    'updateBlockmap',
    'updateFeedServer',
  ]) {
    const file = prepared.files?.[key];
    if (
      !file ||
      path.basename(file.name) !== file.name ||
      fileDigest(path.join(preparationRoot, file.name)) !== file.sha256
    )
      throw new Error(`Windows 准备产物失效：${key}`);
  }
  return prepared;
}
async function preparationEnvironment(activeSession) {
  const packageManager = JSON.parse(
    fs.readFileSync(path.join(gitRoot, 'package.json'), 'utf8'),
  ).packageManager;
  const result = await activeSession.run(
    windowsHostDependencyPowerShell({ packageManager }) +
      `
Write-Output ('PRESSAY_WINDOWS_OS:' + [Environment]::OSVersion.Version.ToString())
$kits = Join-Path (Get-Item 'Env:ProgramFiles(x86)').Value 'Windows Kits\\10\\bin'
$tools = @(Get-ChildItem -Path ($kits + '\\*\\*\\signtool.exe') -File -ErrorAction Stop | Sort-Object FullName | ForEach-Object { $_.FullName + ':' + (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash })
if ($tools.Count -eq 0) { throw 'signtool_missing' }
Write-Output ('PRESSAY_WINDOWS_SIGNTOOLS:' + ($tools | ConvertTo-Json -Compress))`,
    { label: 'Windows 准备工具链核验' },
  );
  const proof = JSON.parse(/DF_WINDOWS_PREFLIGHT_OK:(\{.*\})/u.exec(result.stdout)?.[1] ?? 'null');
  const os = /PRESSAY_WINDOWS_OS:(\S+)/u.exec(result.stdout)?.[1];
  if (!proof || !os) throw new Error('Windows 准备工具链证据缺失');
  const signingTools = JSON.parse(
    /PRESSAY_WINDOWS_SIGNTOOLS:(.+)/u.exec(result.stdout)?.[1] ?? 'null',
  );
  if (!signingTools) throw new Error('Windows 签名工具证据缺失');
  return { host: activeSession.label, kind: activeSession.kind, os, signingTools, ...proof };
}

async function prepare() {
  certificateIdentity = createWindowsTestCertificateIdentity();
  // The entry and restoration of the execution environment are uniquely managed by the windows-host channel. Having one instance means having one set of power state assumptions.
  session = await openWindowsHost();
  let environment;
  const pending = `${preparationRoot}.pending-${process.pid}`;
  let preparation = null;
  certificateThumbprint = null;
  let legacySubjectSentinelThumbprint = null;
  let runFailure = null;

  try {
    environment = await preparationEnvironment(session);
    await session.assertInteractiveSession();
    await assertCleanInstallTarget(session);
    // No Windows artifacts are generated on the host anymore, but the old installer and manifest left over from the early host build must be disabled first.
    // Any pre-condition failure shall not be considered a current candidate.
    cleanWindowsPackageOutput({
      packageRoot: windowsTestPackageRoot,
      installer: windowsTestInstaller,
      manifest: windowsTestPackageManifest,
      extraArtifacts: [windowsTestX64PayloadArchive, windowsTestUpdateRoot],
    });

    fs.rmSync(preparationRoot, { recursive: true, force: true });
    fs.rmSync(pending, { recursive: true, force: true });
    fs.mkdirSync(pending, { recursive: true });
    execFileSync(
      process.execPath,
      ['./scripts/windows-package/run-windows-package-probe.mjs', '--validate-script'],
      {
        cwd: appRoot,
        stdio: 'inherit',
      },
    );
    legacySubjectSentinelThumbprint = await prepareLegacySubjectSentinel();
    certificateThumbprint = await prepareCertificate(certificateIdentity);
    const checkout = await timeBuildPhaseAsync('windows:checkout', () =>
      syncWindowsBuildCheckout(session, {
        gitRoot,
        log: (line) => process.stdout.write(`${line}\n`),
      }),
    );
    const built = await timeBuildPhaseAsync('windows:dependencies-and-build', () =>
      buildOnWindowsHost(checkout.root),
    );
    process.stdout.write(
      `[pressay] 执行机本机构建的离线 Windows 安装器已绑定：${checkout.head.slice(0, 12)} ${built.manifest.inputSha256}\n`,
    );
    const certificate = await session.run(
      `$c = Get-Item -LiteralPath 'Cert:\\CurrentUser\\My\\${certificateThumbprint}'
  Write-Output ('PRESSAY_CERT_EXPIRY:' + $c.NotAfter.ToUniversalTime().ToString('o'))`,
      { label: '测试签名有效期' },
    );
    const expiresAt = /PRESSAY_CERT_EXPIRY:(\S+)/u.exec(certificate.stdout)?.[1];
    if (!expiresAt || Date.parse(expiresAt) <= Date.now()) throw new Error('测试签名有效期无效');
    const staging = session.createStaging('pressay-windows-preparation');
    await staging.prepare();
    const files = {};
    try {
      for (const [name, source] of Object.entries(built.files)) {
        const filename = path.win32.basename(source);
        await session.run(
          `Copy-Item -LiteralPath ${powerShellQuote(source)} -Destination ${powerShellQuote(staging.guestPath(filename))} -Force`,
          { label: `封存 ${name}` },
        );
        await staging.pull(filename, path.join(pending, filename));
        files[name] = { name: filename, sha256: fileDigest(path.join(pending, filename)) };
      }
    } finally {
      await staging.remove();
    }
    if (JSON.stringify(environment) !== JSON.stringify(await preparationEnvironment(session)))
      throw new Error('Windows 构建期间工具链变化');
    preparation = {
      schemaVersion: 1,
      head: currentHead(),
      environment,
      expiresAt,
      manifest: built.manifest,
      files,
    };
  } catch (error) {
    runFailure = error;
  } finally {
    const cleanupFailures = [];
    if (certificateThumbprint) {
      try {
        await cleanupCertificate(certificateThumbprint);
      } catch (error) {
        cleanupFailures.push(error);
      }
    }
    if (legacySubjectSentinelThumbprint) {
      try {
        await assertCertificateExists(legacySubjectSentinelThumbprint);
      } catch (error) {
        cleanupFailures.push(error);
      }
      try {
        await cleanupCertificate(legacySubjectSentinelThumbprint);
      } catch (error) {
        cleanupFailures.push(error);
      }
    }
    try {
      await session.close();
    } catch (error) {
      cleanupFailures.push(error);
    }
    if (cleanupFailures.length > 0) {
      runFailure = runFailure
        ? new AggregateError(
            [runFailure, ...cleanupFailures],
            'Windows 离线打包及 ownership 清理失败',
          )
        : new AggregateError(cleanupFailures, 'Windows 离线打包 ownership 清理失败');
    }
  }

  if (runFailure) {
    fs.rmSync(pending, { recursive: true, force: true });
    throw runFailure;
  }
  fs.writeFileSync(
    path.join(pending, 'prepared.json'),
    JSON.stringify(preparation, null, 2) + '\n',
  );
  fs.renameSync(pending, preparationRoot);
  process.stdout.write('PRESSAY_WINDOWS_PREPARATION_OK\n');
}

/**
 * Execute the build script in the execution mechanism's repository to install dependencies, build workspace dependencies, and then run the build script; only retrieve its marked lines.
 * The dependency directory is retained across runs, with incremental installation only performed outside of cold start.
 */
async function buildOnWindowsHost(root) {
  const script = [
    "$ErrorActionPreference = 'Stop'",
    INVOKE_NATIVE_FUNCTION,
    "$env:CI = '1'",
    `Set-Location -LiteralPath ${powerShellQuote(root)}`,
    "Invoke-Native 'workspace install' 'node' @('scripts/runtime/product-command.mjs', 'install', '--skip-test-machine-prep')",
    "Invoke-Native 'workspace dependencies build' 'node' @('scripts/runtime/product-command.mjs', 'exec', '--', 'pnpm', '--filter', '@pressay/desktop^...', 'run', 'build')",
    `Invoke-Native 'windows native build' 'node' @('scripts/runtime/product-command.mjs', 'exec', '--', 'node', 'apps/desktop/scripts/windows-package/windows-native-build.mjs', '--cert-sha1', '${certificateThumbprint}', '--cert-subject', ${powerShellQuote(certificateIdentity.commonName)})`,
  ].join('\n');
  const result = await session.run(script, {
    label: 'Windows 执行机本机构建',
    timeoutMs: 45 * 60_000,
    echo: true,
  });
  const line = result.stdout
    .split(/\r?\n/u)
    .map((item) => item.trim())
    .find((item) => item.startsWith(NATIVE_BUILD_MARKER));
  if (!line) throw new Error('Windows 执行机本机构建没有交回产物清单');
  const built = JSON.parse(line.slice(NATIVE_BUILD_MARKER.length));
  assertNativeBuild(built, root);
  return built;
}

function assertNativeBuild(built, root) {
  const { manifest, files } = built ?? {};
  if (manifest?.certificateThumbprint !== certificateThumbprint) {
    throw new Error('执行机本机构建使用的不是本轮测试证书');
  }
  if (manifest?.certificateSubjectName !== certificateIdentity.commonName) {
    throw new Error('执行机本机构建的证书 subject 与本轮不一致');
  }
  if (
    manifest?.version !== packageVersion ||
    manifest?.updateVersion !== windowsTestUpdateVersion
  ) {
    throw new Error(
      `执行机本机构建版本不符：${String(manifest?.version)} / ${String(manifest?.updateVersion)}`,
    );
  }
  const prefix = `${root.toLowerCase()}\\`;
  for (const [name, file] of Object.entries(files ?? {})) {
    if (typeof file !== 'string' || !file.toLowerCase().startsWith(prefix)) {
      throw new Error(`执行机本机构建产物不在本轮构建仓库内：${name}=${String(file)}`);
    }
  }
  for (const name of [
    'installer',
    'x64PayloadArchive',
    'updateInstaller',
    'updateMetadata',
    'updateBlockmap',
    'updateFeedServer',
  ]) {
    if (!files?.[name]) throw new Error(`执行机本机构建缺少产物：${name}`);
  }
}

async function prepareCertificate(identity, options) {
  const script = createWindowsTestCertificatePowerShell(identity, options);
  let output;
  try {
    output = (await session.run(script, { label: 'Windows 测试证书创建', timeoutMs: 120_000 }))
      .stdout;
  } catch (error) {
    // Subject: Unique for each round; Even if the executor fails before echoing the thumbprint, only the ownership of this round is cleared.
    try {
      await cleanupCertificateByIdentity(identity.distinguishedName);
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        'Windows 测试证书创建失败且 ownership 清理未闭合',
      );
    }
    throw error;
  }
  const thumbprint = /PRESSAY_TEST_CERT:([A-F0-9]{40})/u.exec(output)?.[1];
  if (!thumbprint) {
    await cleanupCertificateByIdentity(identity.distinguishedName);
    throw new Error('Windows 执行机没有返回离线测试证书指纹');
  }
  return thumbprint;
}

async function prepareLegacySubjectSentinel() {
  return prepareCertificate(createWindowsTestCertificateIdentity(), { legacySubject: true });
}

async function assertCertificateExists(thumbprint) {
  const certificatePath = ownedWindowsTestCertificatePaths(thumbprint)[0];
  const script = String.raw`
if (-not (Test-Path -LiteralPath '${certificatePath}')) { throw 'preexisting_certificate_was_deleted' }
Write-Output 'PRESSAY_PREEXISTING_CERT_PRESERVED'
`;
  await session.run(script, {
    label: '预置证书保留断言',
    marker: 'PRESSAY_PREEXISTING_CERT_PRESERVED',
    timeoutMs: 60_000,
    echo: true,
  });
}

async function cleanupCertificate(thumbprint) {
  const paths = ownedWindowsTestCertificatePaths(thumbprint)
    .map((certificatePath) => `'${certificatePath}'`)
    .join(',');
  const script = String.raw`
$ErrorActionPreference = 'Stop'
foreach ($certificatePath in @(${paths})) {
  if (Test-Path -LiteralPath $certificatePath) {
    if ((Get-Item -LiteralPath $certificatePath).HasPrivateKey) {
      Remove-Item -Path $certificatePath -DeleteKey -Force -ErrorAction Stop
    } else {
      Remove-Item -LiteralPath $certificatePath -Force -ErrorAction Stop
    }
  }
}
$remaining = @(@(${paths}) | Where-Object { Test-Path -LiteralPath $_ })
if ($remaining.Count -ne 0) { throw ('owned_certificate_residue:' + ($remaining -join ',')) }
Write-Output 'PRESSAY_TEST_CERTIFICATE_CLEAN'
`;
  await runCertificateCleanup(script, 'PRESSAY_TEST_CERTIFICATE_CLEAN', 'thumbprint');
}

async function cleanupCertificateByIdentity(distinguishedName) {
  const script =
    cleanupWindowsTestCertificatePowerShell({ distinguishedName }) +
    "\nWrite-Output 'PRESSAY_TEST_CERTIFICATE_IDENTITY_CLEAN'\n";
  await runCertificateCleanup(script, 'PRESSAY_TEST_CERTIFICATE_IDENTITY_CLEAN', 'unique subject');
}

async function runCertificateCleanup(script, successMarker, label) {
  let lastOutput = '';
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const result = await session.powershell(script, { timeoutMs: 60_000 });
    lastOutput = result.output;
    if (result.status === 0 && lastOutput.includes(successMarker)) return;
    if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`Windows 测试证书 ${label} 清理/absence 断言失败：${lastOutput}`);
}
