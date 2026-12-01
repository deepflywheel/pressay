#!/usr/bin/env node
import { execFileSync } from 'node:child_process';

import { resolveWindowsSigningCertificate } from './windows-signing-preflight.mjs';
import {
  appRoot,
  assertCurrentWindowsPackage,
  packageRoot,
  windowsInstaller,
  windowsPackageManifest,
  windowsReleaseFiles,
  windowsUpdateMetadata,
  writeWindowsPackageManifest,
} from './windows-package-provenance.mjs';
import { prepareSignedWindowsPackageBuild } from './windows-package-output.mjs';
import {
  buildWindowsSources,
  electronBuilderCli,
  resolveWindowsBuilderNode,
  step,
  windowsBuilderEnvironment,
} from './windows-native-steps.mjs';

/**
 * Construction of the executor engine for the official Windows installer.
 *
 * Run in the execution mechanism's built repository after dependencies are installed: build the current source code, and sign all PEs with the company certificate in SimplySign.
 * Local verification, generation of SHA-256 signature, and source list generation. Immediate evaluation based on the current source code. Finally, submit the list and product path in a marked line to the host.
 * Install the probe and retrieve the data prepared by the host manager (package-windows.mjs).
 */
export const RELEASE_BUILD_MARKER = 'PRESSAY_WINDOWS_RELEASE_BUILD:';

if (process.platform !== 'win32') {
  throw new Error('正式 Windows 安装器在 Windows 执行机本机构建；宿主入口是 package-windows.mjs');
}

// First, invalidate the old evidence before generating potentially failed certificate prefixes: SimplySign sessions must not leave behind old installers to impersonate this round.
const certificate = await prepareSignedWindowsPackageBuild(
  {
    packageRoot,
    installer: windowsInstaller,
    manifest: windowsPackageManifest,
    extraArtifacts: [windowsUpdateMetadata],
  },
  resolveWindowsSigningCertificate,
);

buildWindowsSources();
process.stdout.write('[pressay] Windows 本机构建：electron-builder 打包与签名\n');
execFileSync(
  resolveWindowsBuilderNode(),
  [
    electronBuilderCli,
    '--config',
    'electron-builder.yml',
    `--config.win.signtoolOptions.certificateSha1=${certificate.thumbprint}`,
    '--win',
    '--x64',
    '--arm64',
  ],
  { cwd: appRoot, stdio: 'inherit', env: windowsBuilderEnvironment(process.env) },
);
const written = writeWindowsPackageManifest();
step('Authenticode 验签', ['scripts/windows-package/verify-windows-signatures.mjs']);
step('安装器 SHA-256', ['scripts/windows-package/write-win-installer-sha256.mjs']);
// The local machine recalculates the source summary according to the current source code and checks the installer: what the host receives is only a list that has been proven to belong to this source code.
const manifest = assertCurrentWindowsPackage('production');
if (manifest.inputSha256 !== written.inputSha256)
  throw new Error('Windows 本机构建来源清单写入后不一致');

process.stdout.write(
  `${RELEASE_BUILD_MARKER}${JSON.stringify({ manifest, files: windowsReleaseFiles })}\n`,
);
