import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const fixtureId = 'com.deepflywheel.pressay.screenshotfixture';

function installFixture(udid, scratch) {
  const app = path.join(scratch, 'Fixture.app');
  mkdirSync(app, { recursive: true });
  writeFileSync(
    path.join(app, 'Info.plist'),
    `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleName</key><string>Fixture</string>
<key>CFBundleIdentifier</key><string>${fixtureId}</string>
<key>CFBundleExecutable</key><string>Fixture</string>
<key>CFBundleVersion</key><string>1</string>
<key>CFBundleShortVersionString</key><string>1.0</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>MinimumOSVersion</key><string>15.0</string>
<key>UIDeviceFamily</key><array><integer>1</integer></array>
<key>UILaunchScreen</key><dict/>
<key>UIApplicationSceneManifest</key><dict>
<key>UISceneConfigurations</key><dict>
<key>UIWindowSceneSessionRoleApplication</key><array><dict>
<key>UISceneConfigurationName</key><string>Fixture</string>
<key>UISceneDelegateClassName</key><string>FixtureSceneDelegate</string>
</dict></array></dict></dict></dict></plist>`,
  );
  execFileSync('xcrun', [
    '--sdk',
    'iphonesimulator',
    'clang',
    '-target',
    `${process.arch === 'arm64' ? 'arm64' : 'x86_64'}-apple-ios15.0-simulator`,
    '-fobjc-arc',
    '-framework',
    'UIKit',
    '-framework',
    'Foundation',
    fileURLToPath(new URL('./ios-screenshot-pasteboard.m', import.meta.url)),
    '-o',
    path.join(app, 'Fixture'),
  ]);
  execFileSync('codesign', ['--force', '--sign', '-', app]);
  execFileSync('xcrun', ['simctl', 'install', udid, app]);
}

/** simctl pbcopy can report success without writing anything on headless simulators.
 * Check the exact UTF-8 bytes, including whitespace, before opening either host. */
export function screenshotClipboard(udid, scratch) {
  const env = { ...process.env, LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8' };
  let useFixture = false;
  return async (text) => {
    const input = Buffer.from(text, 'utf8');
    const matches = () => {
      const result = spawnSync('xcrun', ['simctl', 'pbpaste', udid], { env, timeout: 5_000 });
      return result.status === 0 && input.equals(result.stdout);
    };
    if (!useFixture) {
      const copied = spawnSync('xcrun', ['simctl', 'pbcopy', udid], {
        input,
        env,
        timeout: 10_000,
      });
      if (copied.status === 0 && matches()) return;
      console.log('Simulator 剪贴板回读不一致，改用当前模拟器内的离线写入工具');
      installFixture(udid, scratch);
      useFixture = true;
    }
    execFileSync('xcrun', ['simctl', 'launch', '--terminate-running-process', udid, fixtureId], {
      env: { ...env, SIMCTL_CHILD_PRESSAY_SCREENSHOT_TEXT: text },
      timeout: 60_000,
    });
    const deadline = Date.now() + 15_000;
    do {
      if (matches()) return;
      await sleep(250);
    } while (Date.now() < deadline);
    throw new Error('Simulator 剪贴板离线写入后回读与完整文案不一致');
  };
}
