#!/usr/bin/env node

import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assertResourceLockContext,
  spawnWithResourceLocks,
} from '../../../../scripts/toolchain/scripts/agent-delivery/resource-locks.mjs';

import {
  INVOKE_NATIVE_FUNCTION,
  syncWindowsBuildCheckout,
} from '../../../../scripts/toolchain/scripts/windows-host/build-checkout.mjs';
import { openWindowsHost } from '../../../../scripts/toolchain/scripts/windows-host/channel.mjs';
import { powerShellQuote } from '../../../../scripts/toolchain/scripts/windows-host/powershell.mjs';
import {
  assertWindowsCoordinator,
  assertCleanInstallTarget,
  runWindowsPackageProbe,
} from './run-windows-package-probe.mjs';
import {
  appRoot,
  assertWindowsReleaseReceipt,
  packageRoot,
  packageVersion,
  windowsInstaller,
  windowsPackageManifest,
  windowsReleaseFiles,
  windowsReleaseReceipt,
  windowsUpdateMetadata,
  writeWindowsReleaseReceipt,
} from './windows-package-provenance.mjs';
import { cleanWindowsPackageOutput } from './windows-package-output.mjs';

/**
 * Official Windows installer build number.
 *
 * The host does only three things: synchronize the current HEAD to the execution mechanism repository, run the installation probe in the interactive session, and retrieve the output and record the transaction.
 * Dependency installation, building, SimplySign signature, verification, and source determination are all performed locally on the executor (scripts/windows-package/windows-release-build.mjs).
 */
assertWindowsCoordinator();

const RELEASE_BUILD_MARKER = 'PRESSAY_WINDOWS_RELEASE_BUILD:';
const gitRoot = path.resolve(appRoot, '../..');
if (!process.argv.includes('--resource-locked')) {
  const result = spawnWithResourceLocks(
    process.execPath,
    [fileURLToPath(import.meta.url), '--resource-locked'],
    {
      cwd: gitRoot,
      resources: ['windows-host', 'worktree'],
    },
  );
  if (result.error) throw result.error;
  process.exit(result.status ?? 1);
}
assertResourceLockContext(['windows-host', 'worktree'], gitRoot);
const log = (line) => process.stdout.write(`${line}\n`);

// No Windows artifacts are generated on the host. However, the previous round of installers, manifests, and receipts must be invalidated first. If any of the prerequisites fail, they cannot be considered as the current round's artifacts.
cleanWindowsPackageOutput({
  packageRoot,
  installer: windowsInstaller,
  manifest: windowsPackageManifest,
  extraArtifacts: [windowsUpdateMetadata, windowsReleaseReceipt],
});

const session = await openWindowsHost();
let head;
try {
  await session.assertInteractiveSession();
  if (process.platform === 'win32') await assertCleanInstallTarget(session);
  execFileSync(
    process.execPath,
    ['./scripts/windows-package/run-windows-package-probe.mjs', '--validate-script'],
    {
      cwd: appRoot,
      stdio: 'inherit',
    },
  );
  const checkout = await syncWindowsBuildCheckout(session, { gitRoot, log });
  head = checkout.head;
  const built = await buildOnWindowsHost(checkout.root);
  log(
    `[pressay] 执行机本机构建的正式 Windows 安装器已绑定：${head.slice(0, 12)} ${built.manifest.inputSha256}`,
  );
  await runWindowsPackageProbe(session, {
    manifest: built.manifest,
    testSigning: false,
    guestFiles: { installer: built.files[0] },
  });
  await pullReleaseArtifacts(built.files);
  writeWindowsReleaseReceipt({ head, manifest: built.manifest });
} finally {
  await session.close();
}
assertWindowsReleaseReceipt({ head });
log(
  `[pressay] Windows ${packageVersion} 正式产物已取回并核对：${path.relative(gitRoot, windowsReleaseReceipt)}`,
);

/**
 * Execute the institutional construction script in the repository to install dependencies, build workspace dependencies, and then run the official institutional construction script; only retrieve its marked lines.
 * The dependency directory is retained across runs, with incremental installation only performed outside of cold start.
 */
async function buildOnWindowsHost(root) {
  const script = [
    "$ErrorActionPreference = 'Stop'",
    INVOKE_NATIVE_FUNCTION,
    "$env:CI = '1'",
    `Set-Location -LiteralPath ${powerShellQuote(root)}`,
    "Invoke-Native 'dependency install' 'node' @('scripts/runtime/product-command.mjs', 'install', '--skip-test-machine-prep')",
    "Invoke-Native 'workspace dependencies build' 'node' @('scripts/runtime/product-command.mjs', 'exec', '--', 'pnpm', '--filter', '@pressay/desktop^...', 'run', 'build')",
    "Invoke-Native 'windows release build' 'node' @('scripts/runtime/product-command.mjs', 'exec', '--', 'node', 'apps/desktop/scripts/windows-package/windows-release-build.mjs')",
  ].join('\n');
  const result = await session.run(script, {
    label: 'Windows 正式本机构建',
    timeoutMs: 60 * 60_000,
    echo: true,
  });
  const line = result.stdout
    .split(/\r?\n/u)
    .map((item) => item.trim())
    .find((item) => item.startsWith(RELEASE_BUILD_MARKER));
  if (!line) throw new Error('Windows 执行机正式构建没有交回来源清单');
  const built = JSON.parse(line.slice(RELEASE_BUILD_MARKER.length));
  assertReleaseBuild(built, root);
  return built;
}

function assertReleaseBuild(built, root) {
  const { manifest, files } = built ?? {};
  if (
    manifest?.schemaVersion !== 4 ||
    manifest.signingMode !== 'production' ||
    manifest.version !== packageVersion
  ) {
    throw new Error(`执行机来源清单不是 ${packageVersion} 的正式签名构建`);
  }
  const expected = windowsReleaseFiles.map((file) => path.basename(file));
  const prefix = `${root.toLowerCase()}\\`;
  if (!Array.isArray(files) || files.length !== expected.length)
    throw new Error('执行机没有交回全部正式发布件');
  for (const [index, file] of files.entries()) {
    if (
      typeof file !== 'string' ||
      !file.toLowerCase().startsWith(prefix) ||
      path.win32.basename(file) !== expected[index]
    ) {
      throw new Error(`执行机正式发布件不在本轮构建仓库内或名称不符：${String(file)}`);
    }
  }
}

async function pullReleaseArtifacts(guestFiles) {
  const staging = session.createStaging('pressay-windows-release');
  await staging.prepare();
  try {
    await session.run(
      [
        "$ErrorActionPreference = 'Stop'",
        ...guestFiles.map(
          (file) =>
            `Copy-Item -LiteralPath ${powerShellQuote(file)} -Destination ${powerShellQuote(staging.guestPath(path.win32.basename(file)))} -Force`,
        ),
      ].join('\n'),
      { label: '正式发布件进入暂存区', timeoutMs: 300_000 },
    );
    for (const [index, file] of guestFiles.entries()) {
      await staging.pull(path.win32.basename(file), windowsReleaseFiles[index]);
    }
  } finally {
    await staging.remove();
  }
}
