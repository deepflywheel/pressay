import { signingInput } from '../../../../scripts/toolchain/scripts/store-release/signing-inputs.mjs';
import { execFileSync } from 'node:child_process';
import { resolveAppleApiCredentials } from '../../../../scripts/toolchain/scripts/store-release/apple-credentials.mjs';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureLibrime } from '../ensure-librime.mjs';
import {
  appleSigningXcodeArguments,
  ensureAppleSigningKeychain,
  requireAppleDistributionIdentity,
} from '../../../../scripts/toolchain/scripts/store-release/apple-signing-keychain.mjs';
import { runLocalizationReleaseGate } from '../localization/localization-release-gate.mjs';
import { beginIosArchive, completeIosArchive, runIosReviewGate } from './ios-review/index.mjs';

const command = process.argv[2];
const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const artifacts = path.resolve(appRoot, '../../artifacts/mobile/ios');
const storeConfig = JSON.parse(
  readFileSync(path.join(appRoot, 'store/app-store/config.json'), 'utf8'),
);
const archivePath = path.join(
  artifacts,
  `Pressay-${storeConfig.version}-${storeConfig.build}.xcarchive`,
);
const exportPath = path.join(artifacts, `upload-${storeConfig.version}-${storeConfig.build}`);
const systemToolDirectories = ['/usr/bin', '/bin', '/usr/sbin', '/sbin'];

function xcodebuild(args) {
  // The export pipeline in Xcode 26 explicitly starts /usr/bin/rsync, and then launches it through the PATH.
  // rsync server. If the Homebrew rsync is listed first, inconsistent implementation of protocols on both ends may cause issues with IPA
  // The creation phase ended with a contextless "Copy failed".
  const inheritedPath = (process.env.PATH ?? '').split(':').filter(Boolean);
  const toolPath = [
    ...systemToolDirectories,
    ...inheritedPath.filter((value) => !systemToolDirectories.includes(value)),
  ].join(':');
  execFileSync('xcodebuild', [...args, ...appleSigningXcodeArguments()], {
    cwd: appRoot,
    stdio: 'inherit',
    env: { ...process.env, PATH: toolPath },
  });
}

async function archive() {
  const started = beginIosArchive();
  ensureLibrime('ios');
  mkdirSync(artifacts, { recursive: true });
  const signing = requireAppleDistributionIdentity();
  const { keyPath, keyId, issuer: issuerId } = resolveAppleApiCredentials('app-store');
  // Xcode 27's xcodebuild no longer accepts command-line user defaults. The description file is now obtained by xcodebuild through App Store Connect.
  xcodebuild([
    '-quiet',
    '-workspace',
    'ios/PressayMobile.xcworkspace',
    '-scheme',
    'PressayMobile',
    '-configuration',
    'Release',
    '-destination',
    'generic/platform=iOS',
    '-derivedDataPath',
    path.join(artifacts, 'DerivedData'),
    '-archivePath',
    archivePath,
    '-allowProvisioningUpdates',
    '-authenticationKeyPath',
    keyPath,
    '-authenticationKeyID',
    keyId,
    '-authenticationKeyIssuerID',
    issuerId,
    `CODE_SIGN_IDENTITY=${signing.identity}`,
    'archive',
  ]);
  await completeIosArchive(started);
}

async function upload() {
  await runIosReviewGate('upload');
  if (!existsSync(archivePath)) throw new Error(`归档不存在：${archivePath}`);
  ensureAppleSigningKeychain();
  const { keyPath, keyId, issuer: issuerId } = resolveAppleApiCredentials('app-store');
  mkdirSync(exportPath, { recursive: true });
  xcodebuild([
    '-quiet',
    '-exportArchive',
    '-archivePath',
    archivePath,
    '-exportPath',
    exportPath,
    '-exportOptionsPlist',
    signingInput('DF_PRESSAY_IOS_EXPORT_OPTIONS'),
    '-allowProvisioningUpdates',
    '-authenticationKeyPath',
    keyPath,
    '-authenticationKeyID',
    keyId,
    '-authenticationKeyIssuerID',
    issuerId,
  ]);
}

if (!['archive', 'upload', 'all'].includes(command)) {
  throw new Error('用法：release-ios.mjs archive|upload|all');
}
runLocalizationReleaseGate(appRoot);
if (command === 'archive') await archive();
else if (command === 'upload') await upload();
else {
  await archive();
  await upload();
}
