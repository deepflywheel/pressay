import { execFileSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const desktopRoot = fileURLToPath(new URL('../..', import.meta.url));
const pressayRoot = path.resolve(desktopRoot, '../..');
const requireFromDesktop = createRequire(path.join(desktopRoot, 'package.json'));

const PROFILES = {
  development: {
    displayName: 'Pressay Dev',
    identifier: 'ai.pressay.desktop.dev',
    icon: path.join(desktopRoot, 'build-resources/dev/icon.icns'),
    directory: 'dev',
  },
  e2e: {
    displayName: 'Pressay E2E',
    identifier: 'ai.pressay.desktop.e2e',
    icon: path.join(desktopRoot, 'build-resources/e2e/icon.icns'),
    directory: 'e2e',
  },
};

/**
 * MacOS cannot rewrite the bundle identifier within a process; therefore, a separate Electron shell with caching is used for development and end-to-end operations.
 * The shell is only placed in artifacts/desktop, does not enter Git, and does not contaminate the Electron.app in node_modules.
 */
export function prepareElectronShell(profileName) {
  const profile = PROFILES[profileName];
  if (!profile) throw new Error(`未知 Electron Profile：${String(profileName)}`);
  const electronExecutable = requireFromDesktop('electron');
  if (process.platform !== 'darwin') return electronExecutable;
  if (!existsSync(profile.icon)) {
    throw new Error(`缺少 ${profile.displayName} 图标：请先运行 pnpm run icons:generate`);
  }

  const electronApp = path.resolve(path.dirname(electronExecutable), '../..');
  const artifactDirectory = path.resolve(
    pressayRoot,
    'artifacts/desktop/runtime-shells',
    profile.directory,
  );
  const targetApp = path.join(artifactDirectory, `${profile.displayName}.app`);
  const targetExecutable = path.join(targetApp, 'Contents/MacOS', profile.displayName);
  const stampPath = path.join(artifactDirectory, 'stamp.json');
  const electronVersion = requireFromDesktop('electron/package.json').version;
  const iconStat = statSync(profile.icon);
  const expectedStamp = JSON.stringify({
    schema: profileName === 'e2e' ? 4 : 3,
    electronVersion,
    identifier: profile.identifier,
    iconSize: iconStat.size,
    iconMtimeMs: iconStat.mtimeMs,
  });

  if (
    existsSync(targetExecutable) &&
    existsSync(stampPath) &&
    readFileSync(stampPath, 'utf8') === expectedStamp
  ) {
    return targetExecutable;
  }

  mkdirSync(artifactDirectory, { recursive: true });
  const stagingApp = path.join(artifactDirectory, `${profile.displayName}.staging.app`);
  rmSync(stagingApp, { recursive: true, force: true });
  copyElectronAppBundle(electronApp, stagingApp);

  const plistPath = path.join(stagingApp, 'Contents/Info.plist');
  const originalExecutable = path.join(stagingApp, 'Contents/MacOS/Electron');
  const renamedExecutable = path.join(stagingApp, 'Contents/MacOS', profile.displayName);
  renameSync(originalExecutable, renamedExecutable);
  cpSync(profile.icon, path.join(stagingApp, 'Contents/Resources/pressay-environment.icns'));

  setPlistValue(plistPath, 'CFBundleIdentifier', profile.identifier);
  setPlistValue(plistPath, 'CFBundleDisplayName', profile.displayName);
  setPlistValue(plistPath, 'CFBundleName', profile.displayName);
  setPlistValue(plistPath, 'CFBundleExecutable', profile.displayName);
  setPlistValue(plistPath, 'CFBundleIconFile', 'pressay-environment.icns');
  configureShellActivation(plistPath, profileName);
  if (profileName === 'development') {
    execFileSync('/usr/bin/plutil', [
      '-insert',
      'CFBundleURLTypes',
      '-json',
      JSON.stringify([
        {
          CFBundleURLName: 'Pressay Dev Login',
          CFBundleURLSchemes: ['pressay-dev'],
          CFBundleTypeRole: 'Viewer',
        },
      ]),
      plistPath,
    ]);
  }

  setPlistValue(
    plistPath,
    'NSMicrophoneUsageDescription',
    `${profile.displayName} 需要使用麦克风，才能把你说的话转成文字。仅在你按下快捷键时录音。`,
  );

  // The embedded Framework/Helper has not been modified, retaining the original Electron signature; only the shell itself is re-signed.
  // `--deep` Misclassifies the Electron-compatible flat framework as an ambiguous bundle.
  execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', stagingApp]);
  rmSync(targetApp, { recursive: true, force: true });
  renameSync(stagingApp, targetApp);
  writeFileSync(stampPath, expectedStamp);
  return targetExecutable;
}

/**
 * The Electron Framework uses relative symbolic links to construct the macOS framework directory.
 *
 * `fs.cpSync` These links are automatically resolved to the absolute path of the current machine; after the product image enters the isolated host,
 * Host path does not exist, dyld will fail directly before the process starts. The shell must be retained word for word.
 * Link targets to enable execution in both the host and passenger aircraft with different mountings.
 */
export function copyElectronAppBundle(source, target) {
  cpSync(source, target, { recursive: true, verbatimSymlinks: true });
}

/** Declare backend identity before AppKit starts; hide Dock after whenReady, activation missed. */
export function configureShellActivation(plistPath, profileName) {
  if (!PROFILES[profileName]) throw new Error(`未知 Electron Profile：${String(profileName)}`);
  // Dev retains the upstream bundle and existing signature cache, and cannot re-sign the Dev shell that has been authorized by the user due to E2E optimization.
  if (profileName !== 'e2e') return;
  execFileSync('/usr/bin/plutil', ['-replace', 'LSUIElement', '-bool', 'true', plistPath]);
}

function setPlistValue(plistPath, key, value) {
  execFileSync('/usr/libexec/PlistBuddy', ['-c', `Set :${key} ${value}`, plistPath]);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const profile = process.argv[2] ?? 'development';
  process.stdout.write(prepareElectronShell(profile));
}
