#!/usr/bin/env node

export default async function prepareMacSigning(context) {
  const { bindElectronDownloadCache } =
    await import('../../../../scripts/development/cache/electron-cache.mjs');
  bindElectronDownloadCache(context.packager.config);
  if (context.electronPlatformName !== 'darwin') return;
  // The macOS-specific dependency (Apple signed keychain) is only loaded during darwin packaging:
  // The Windows executor component is built solely for desktop dependencies. Static imports will cause the electron-builder to fail when loading configurations.
  // DMG Background: Two PNG images already committed in Git, packaged without re-generation. Rewriting tracked files would dirty the candidate workspace.
  const { verifyDeveloperIdSigning } =
    await import('../../../../scripts/toolchain/scripts/store-release/apple-signing-keychain.mjs');
  const signing = verifyDeveloperIdSigning();
  // The signer of electron-builder will read this standard variable and only search the dedicated Keychain within this worktree.
  process.env.CSC_KEYCHAIN = signing.keychainPath;
  process.stdout.write('macOS 免交互签名前置检查通过。\n');
}
