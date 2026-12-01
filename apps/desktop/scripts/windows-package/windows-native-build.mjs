#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import path from 'node:path';

import {
  appRoot,
  assertCurrentWindowsPackage,
  packageVersion,
  windowsTestInstaller,
  windowsTestPackageManifest,
  windowsTestPackageRoot,
  windowsTestUpdateBlockmap,
  windowsTestUpdateInstaller,
  windowsTestUpdateMetadata,
  windowsTestUpdateRoot,
  windowsTestUpdateVersion,
  windowsTestX64PayloadArchive,
  writeWindowsTestPackageManifest,
} from './windows-package-provenance.mjs';
import {
  assertPortableWindowsPayloadArchive,
  cleanWindowsPackageOutput,
} from './windows-package-output.mjs';
import {
  buildWindowsSources,
  electronBuilderCli,
  resolveWindowsBuilderNode,
  windowsBuilderEnvironment,
} from './windows-native-steps.mjs';
import { timeBuildPhase } from '../build-timing.mjs';

/**
 * Offline Windows installer access control execution engine construction (the verification rules「execution engine construction」).
 *
 * Run in the execution mechanism's built repository after dependencies are installed: build the current source code, generate two versions of Universal NSIS, one for the current version and one for upgrade candidates.
 * PE is signed by the native signtool with a unique test certificate for this round, generating an x64 payload archive and a source list, which are verified on the spot.
 * Finally, return the list and product path in marked lines to the host. The creation and recycling of certificates are still managed by the host administrator.
 */
export const NATIVE_BUILD_MARKER = 'PRESSAY_WINDOWS_NATIVE_BUILD:';

if (process.platform !== 'win32') {
  throw new Error(
    '离线 Windows 安装器在 Windows 执行机本机构建；宿主入口是 package-windows-test.mjs',
  );
}

const certificateThumbprint = argument('--cert-sha1');
const certificateSubjectName = argument('--cert-subject');
if (!/^[A-F0-9]{40}$/u.test(certificateThumbprint)) throw new Error('缺少本轮离线测试证书指纹');
if (!/^Pressay Offline Test Signing [a-zA-Z0-9]+$/u.test(certificateSubjectName)) {
  throw new Error('缺少本轮离线测试证书 subject');
}

// The old manifest and the internal cache of the same version as electron-builder must not impersonate the current candidate: clear first, then rebuild.
cleanWindowsPackageOutput({
  packageRoot: windowsTestPackageRoot,
  installer: windowsTestInstaller,
  manifest: windowsTestPackageManifest,
  extraArtifacts: [windowsTestX64PayloadArchive, windowsTestUpdateRoot],
});

timeBuildPhase('windows:sources', () => {
  buildWindowsSources();
});

buildWindowsCandidate(packageVersion, windowsTestPackageRoot);
rmSync(windowsTestX64PayloadArchive, { force: true });
// Windows comes with bsdtar, which writes files with a .zip extension. It retains the win-unpacked directory structure, which is consistent with the probe decompression convention.
timeBuildPhase('windows:x64-payload-archive', () =>
  execFileSync(
    'tar.exe',
    ['-a', '-c', '-f', windowsTestX64PayloadArchive, '-C', windowsTestPackageRoot, 'win-unpacked'],
    {
      stdio: 'inherit',
    },
  ),
);
assertPortableWindowsPayloadArchive(
  execFileSync('tar.exe', ['-t', '-f', windowsTestX64PayloadArchive], {
    encoding: 'utf8',
    maxBuffer: 1 << 26,
  })
    .split(/\r?\n/u)
    .filter(Boolean),
);
buildWindowsCandidate(windowsTestUpdateVersion, windowsTestUpdateRoot);

const written = writeWindowsTestPackageManifest(certificateThumbprint, certificateSubjectName);
// The local machine recalculates the source summary based on the current source code and checks all outputs: what the host receives is only a list that has been proven to belong to this source code.
const manifest = assertCurrentWindowsPackage('offline-test');
if (manifest.inputSha256 !== written.inputSha256)
  throw new Error('Windows 本机构建来源清单写入后不一致');

process.stdout.write(
  `${NATIVE_BUILD_MARKER}${JSON.stringify({
    manifest,
    files: {
      installer: windowsTestInstaller,
      x64PayloadArchive: windowsTestX64PayloadArchive,
      updateInstaller: windowsTestUpdateInstaller,
      updateMetadata: windowsTestUpdateMetadata,
      updateBlockmap: windowsTestUpdateBlockmap,
      updateFeedServer: path.join(
        appRoot,
        'scripts/windows-package/windows-update-feed-server.mjs',
      ),
    },
  })}\n`,
);

function buildWindowsCandidate(version, output) {
  timeBuildPhase(`windows:package:${version}`, () =>
    execFileSync(
      resolveWindowsBuilderNode(),
      [
        electronBuilderCli,
        '--config',
        'electron-builder.windows-test.mjs',
        '--win',
        '--x64',
        '--arm64',
        '--publish',
        'never',
      ],
      {
        cwd: appRoot,
        stdio: 'inherit',
        env: {
          ...windowsBuilderEnvironment(process.env),
          PRESSAY_WINDOWS_TEST_CERT_SHA1: certificateThumbprint,
          PRESSAY_WINDOWS_TEST_CERT_SUBJECT: certificateSubjectName,
          PRESSAY_WINDOWS_TEST_VERSION: version,
          PRESSAY_WINDOWS_TEST_OUTPUT: output,
        },
      },
    ),
  );
}

function argument(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? (process.argv[index + 1] ?? '') : '';
}
