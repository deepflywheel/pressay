#!/usr/bin/env node
/**
 * Add signatures, notarization, and document binding for DMG.
 *
 * electron-builder is only signed `.app`, and the DMG itself is unencrypted. As a result, users can double-click to download it without any security concerns.
 * During disk imaging, Gatekeeper's judgment is `rejected / no usable signature`.
 * The app has been legally certified, but users are first blocked by an external layer.
 *
 * Three steps are indispensable: first, sign the document (without a signature, it cannot be notarized), then submit it for notarization, and finally bind the receipt.
 * The significance of binding is **offline verification**: without binding, the user must connect to the internet for the system to perform verification the first time the application is opened.
 * Apple: The time when the airport Wi-Fi didn't connect will be marked as a violation.
 *
 * The binding will rewrite the bytes of DMG, so it is necessary to recalculate the sha512 and size in `latest-mac.yml`.
 * If this step is omitted, the list will include a file that no longer exists.
 *
 * Usage (must be verified with source documentation):
 *   node scripts/distribution/packaging/finalize-dmg.mjs
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveAppleReleaseCredentials } from '../../../scripts/toolchain/scripts/store-release/apple-credentials.mjs';
import { verifyDeveloperIdSigning } from '../../../scripts/toolchain/scripts/store-release/apple-signing-keychain.mjs';
import { verifyMacosSignatures } from '../../../apps/desktop/scripts/mac-package/verify-macos-signatures.mjs';
import {
  macPackageArtifacts,
  macPackageRoot,
} from '../../../apps/desktop/scripts/mac-package/mac-package-output.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const PACKAGE_DIR = macPackageRoot;
const version = JSON.parse(
  readFileSync(path.join(ROOT, 'apps/desktop/package.json'), 'utf8'),
).version;

function run(command, args) {
  return execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
}

function step(title) {
  process.stdout.write(`\n▸ ${title}\n`);
}

// Exact download of the full version: Pre-release remnants of the core version (such as 1.1.0-beta.1) cannot be used for signature certification of this product.
const { dmg: dmgName } = macPackageArtifacts(version);
const dmgPath = path.join(PACKAGE_DIR, dmgName);
if (!existsSync(dmgPath)) throw new Error(`找不到 ${dmgName}`);

const notaryCredentials = resolveAppleReleaseCredentials('notarization');
const signing = verifyDeveloperIdSigning();

process.stdout.write(`处理 ${dmgName}\n`);

step('签名');
run('codesign', [
  '--keychain',
  signing.keychainPath,
  '--sign',
  signing.hash,
  '--timestamp',
  '--force',
  dmgPath,
]);
process.stdout.write('  已签名\n');

step('公证（上传约 195MB，通常要几分钟）');
const submitOutput = run('xcrun', [
  'notarytool',
  'submit',
  dmgPath,
  ...notaryCredentials.notaryArgs,
  '--wait',
]);
process.stdout.write(submitOutput);
if (!/status:\s*Accepted/.test(submitOutput)) {
  throw new Error('公证未通过，不继续装订');
}

step('装订票据');
run('xcrun', ['stapler', 'staple', dmgPath]);
run('xcrun', ['stapler', 'validate', dmgPath]);
process.stdout.write('  已装订并校验\n');

step('回写 latest-mac.yml');
// The bytes have been recompiled. The sha512 and size in the list must be updated accordingly.
const feedPath = path.join(PACKAGE_DIR, 'latest-mac.yml');
if (!existsSync(feedPath)) throw new Error('找不到 latest-mac.yml');

const sha512 = createHash('sha512').update(readFileSync(dmgPath)).digest('base64');
const size = statSync(dmgPath).size;

const lines = readFileSync(feedPath, 'utf8').split('\n');
let insideDmgEntry = false;
const updated = lines.map((line) => {
  if (/^\s*-\s+url:\s*/.test(line)) {
    insideDmgEntry = line.trim().endsWith('.dmg');
    return line;
  }
  // After the list of files ends, there are top-level paths / sha512, which belong to the updater ZIP.
  // The process must stop immediately when leaving the indentation block, otherwise the top-level ZIP hash will be incorrectly written as a DMG hash.
  if (insideDmgEntry && /^\S/.test(line)) insideDmgEntry = false;
  if (!insideDmgEntry) return line;
  if (/^\s*sha512:/.test(line)) return line.replace(/sha512:.*/, `sha512: ${sha512}`);
  if (/^\s*size:/.test(line)) return line.replace(/size:.*/, `size: ${String(size)}`);
  return line;
});
writeFileSync(feedPath, updated.join('\n'));
process.stdout.write(`  dmg size=${String(size)}\n`);

step('复核 Gatekeeper');
for (const evidence of verifyMacosSignatures({
  appPath: path.join(PACKAGE_DIR, 'mac-universal', 'Pressay.app'),
  dmgPath,
})) {
  process.stdout.write(`${evidence.label}：${evidence.output}\n`);
}

process.stdout.write(`\n${dmgName} 的 App 与 DMG 已通过签名、公证票据和 Gatekeeper 检查\n`);
// Clear completion signals: Signing, notarization, binding, and list filling must be completed before packaging can be finalized.
// Looking only at the product files will lead to an early judgment by several minutes—by which time the DMG would not have been notarized.
process.stdout.write('PACKAGE_COMPLETE\n');
