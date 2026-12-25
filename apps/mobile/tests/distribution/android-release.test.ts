import { execFileSync } from 'node:child_process';
import { protectNewPath } from '../../../../scripts/distribution/private-path.mjs';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import {
  PRESSAY_ANDROID_RELEASE_CERT_SHA256,
  resolveAndroidSigning,
} from '../../scripts/store/android-signing.mjs';
import {
  androidApkAbis,
  androidApkName,
  androidBundleName,
  androidPlayDir,
  androidReleaseDir,
  assertAndroidApk,
  assertAndroidApkNativeLibraries,
  assertAndroidBundle,
  readAndroidVersion,
  readZipEntries,
  validateAndroidFeed,
  verifyAndroidReleaseArtifacts,
} from '../../scripts/store/release-android.mjs';

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});
const temp = () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'pressay-android-release-'));
  directories.push(directory);
  return directory;
};

const badging = (name = 'com.deepflywheel.pressay', code = 7, version = '1.0.4') =>
  `package: name='${name}' versionCode='${code}' versionName='${version}' platformBuildVersionName='14'\n`;
const signer = (digest: string, index = 1) =>
  `Signer #${index} certificate DN: CN=Pressay\nSigner #${index} certificate SHA-256 digest: ${digest}\n`;

describe('Android 官网 APK', () => {
  it('发布件写在本产品 artifacts，发布事务从同一目录上传', () => {
    const gitRoot = execFileSync('git', ['rev-parse', '--show-toplevel'], {
      encoding: 'utf8',
    }).trim();

    expect(androidReleaseDir).toBe(path.join(gitRoot, 'artifacts/mobile/android-release'));
  });

  it('只放行登记的 release 证书签名、包名与版本都与 build.gradle 一致的 APK', () => {
    const expected = { versionName: '1.0.4', versionCode: 7 };

    expect(() =>
      assertAndroidApk(
        { certificates: signer(PRESSAY_ANDROID_RELEASE_CERT_SHA256), badging: badging() },
        expected,
      ),
    ).not.toThrow();
    // RN template debug key, available to everyone. Anyone can sign out and override the installed "upgrade".
    expect(() =>
      assertAndroidApk({ certificates: signer('a'.repeat(64)), badging: badging() }, expected),
    ).toThrow(/release key/u);
    expect(() =>
      assertAndroidApk(
        {
          certificates: signer(PRESSAY_ANDROID_RELEASE_CERT_SHA256) + signer('b'.repeat(64), 2),
          badging: badging(),
        },
        expected,
      ),
    ).toThrow(/release key/u);
    for (const wrong of [
      badging('com.deepflywheel.pressay.qa'),
      badging(undefined, 6),
      badging(undefined, 7, '1.0.4-qa'),
    ]) {
      expect(() =>
        assertAndroidApk(
          { certificates: signer(PRESSAY_ANDROID_RELEASE_CERT_SHA256), badging: wrong },
          expected,
        ),
      ).toThrow(/包名或版本/u);
    }
  });

  it('Google Play AAB 只放行登记 release 证书签名、包名版本与 targetSdk 都对得上的包', () => {
    const fingerprint = (digest: string) => digest.toUpperCase().match(/../gu)!.join(':');
    const certificate = (digest: string, index = 1) =>
      `Signer #${index}:\n\nCertificate #1:\nOwner: CN=Pressay\nCertificate fingerprints:\n\t SHA1: 00\n\t SHA256: ${fingerprint(digest)}\n`;
    const manifest = ({
      name = 'com.deepflywheel.pressay',
      code = 8,
      version = '1.0.4',
      target = 36,
    } = {}) =>
      `<manifest xmlns:android="http://schemas.android.com/apk/res/android" android:versionCode="${code}" android:versionName="${version}" package="${name}">\n` +
      `  <uses-sdk android:minSdkVersion="24" android:targetSdkVersion="${target}"/>\n</manifest>\n`;
    const expected = { versionName: '1.0.4', versionCode: 8, targetSdk: 36 };

    expect(() =>
      assertAndroidBundle(
        { certificates: certificate(PRESSAY_ANDROID_RELEASE_CERT_SHA256), manifest: manifest() },
        expected,
      ),
    ).not.toThrow();
    expect(() =>
      assertAndroidBundle(
        { certificates: certificate('a'.repeat(64)), manifest: manifest() },
        expected,
      ),
    ).toThrow(/release key/u);
    expect(() =>
      assertAndroidBundle(
        {
          certificates:
            certificate(PRESSAY_ANDROID_RELEASE_CERT_SHA256) + certificate('b'.repeat(64), 2),
          manifest: manifest(),
        },
        expected,
      ),
    ).toThrow(/release key/u);
    // Play has stopped accepting new applications and updates with a targetSdk level below 36 since August 31, 2026.
    for (const wrong of [
      manifest({ name: 'com.deepflywheel.pressay.qa' }),
      manifest({ code: 7 }),
      manifest({ version: '1.0.4-qa' }),
      manifest({ target: 34 }),
    ]) {
      expect(() =>
        assertAndroidBundle(
          { certificates: certificate(PRESSAY_ANDROID_RELEASE_CERT_SHA256), manifest: wrong },
          expected,
        ),
      ).toThrow(/targetSdk 不符/u);
    }
    const gitRoot = execFileSync('git', ['rev-parse', '--show-toplevel'], {
      encoding: 'utf8',
    }).trim();

    expect(androidPlayDir).toBe(path.join(gitRoot, 'artifacts/mobile/play-release'));
    expect(androidBundleName('1.0.4', 8)).toBe('Pressay-1.0.4-8.aab');
  });

  it('官网 APK 四个 ABI 齐全且原生库全部压缩；build.gradle 只对官网渠道开启压缩', () => {
    // Only writing the central directory and end records is sufficient to cover the parsing path; entries include extra and comment validation offsets for advancement.
    const zip = (entries: Array<{ name: string; method: number }>, comment = '') => {
      const records = entries.map(({ name, method }) => {
        const record = Buffer.alloc(46 + name.length + 4 + 2);
        record.writeUInt32LE(0x02014b50, 0);
        record.writeUInt16LE(method, 10);
        record.writeUInt16LE(name.length, 28);
        record.writeUInt16LE(4, 30);
        record.writeUInt16LE(2, 32);
        record.write(name, 46, 'utf8');
        return record;
      });
      const directory = Buffer.concat(records);
      const end = Buffer.alloc(22 + comment.length);
      end.writeUInt32LE(0x06054b50, 0);
      end.writeUInt16LE(entries.length, 10);
      end.writeUInt32LE(directory.length, 12);
      end.writeUInt32LE(4, 16);
      end.writeUInt16LE(comment.length, 20);
      end.write(comment, 22, 'utf8');
      return Buffer.concat([Buffer.from('PK\x03\x04'), directory, end]);
    };
    const libraries = (method: number, abis = androidApkAbis) =>
      abis.flatMap((abi) => [
        { name: `lib/${abi}/libappmodules.so`, method },
        { name: `lib/${abi}/libhermesvm.so`, method },
      ]);
    const base = [
      { name: 'AndroidManifest.xml', method: 8 },
      { name: 'assets/index.android.bundle', method: 0 },
    ];
    const check = (entries: Array<{ name: string; method: number }>) =>
      assertAndroidApkNativeLibraries(readZipEntries(zip(entries, 'c')));

    expect(readZipEntries(zip(base, 'c'))).toEqual(base);
    expect(() => check([...base, ...libraries(8)])).not.toThrow();
    expect(() => check([...base, ...libraries(0)])).toThrow(/未压缩/u);
    expect(() => check([...base, ...libraries(8, ['arm64-v8a', 'armeabi-v7a'])])).toThrow(
      /ABI 不符/u,
    );
    expect(() =>
      check([...base, ...libraries(8), { name: 'lib/riscv64/libappmodules.so', method: 8 }]),
    ).toThrow(/ABI 不符/u);
    expect(() =>
      check([
        ...base,
        ...libraries(8).filter((entry) => entry.name !== 'lib/x86/libappmodules.so'),
      ]),
    ).toThrow(/libappmodules/u);
    expect(() => readZipEntries(Buffer.from('not a zip'))).toThrow(/中央目录/u);

    const gradle = readFileSync(path.resolve('android/app/build.gradle'), 'utf8');

    expect(gradle).toMatch(/useLegacyPackaging = distributionChannel == "website"/u);
    const properties = readFileSync(path.resolve('android/gradle.properties'), 'utf8');

    expect(/^reactNativeArchitectures=(.+)$/mu.exec(properties)?.[1].split(',').sort()).toEqual(
      [...androidApkAbis].sort(),
    );
  });

  it('build.gradle 的 versionName 与 versionCode 是 APK 版本的唯一来源', () => {
    expect(readAndroidVersion('versionCode 7\n        versionName "1.0.4"')).toEqual({
      versionName: '1.0.4',
      versionCode: 7,
    });
    expect(() => readAndroidVersion('versionName "1.0.4"')).toThrow();
  });

  it('上传前核对 APK、SHA-256 文件与 latest-android.yml 互相一致，任何改动都拒绝', () => {
    const dir = temp();
    const apk = androidApkName('1.0.4');
    writeFileSync(path.join(dir, apk), 'apk-bytes');
    const sha256 = createHash('sha256').update('apk-bytes').digest('hex');
    const sha512 = createHash('sha512').update('apk-bytes').digest('base64');
    writeFileSync(path.join(dir, `${apk}.sha256`), `${sha256}  ${apk}\n`);
    const feed = (patch: Record<string, string | number> = {}) => {
      const fields = { version: '1.0.4', versionCode: 7, path: apk, sha512, size: 9, ...patch };
      writeFileSync(
        path.join(dir, 'latest-android.yml'),
        Object.entries(fields)
          .map(([key, value]) => `${key}: ${value}`)
          .join('\n') + '\n',
      );
    };
    feed();
    const artifacts = validateAndroidFeed(dir, '1.0.4');

    expect(artifacts.installer).toBe(apk);
    expect(artifacts.versionCode).toBe(7);
    expect(artifacts.files.map((file) => file.name)).toEqual([
      apk,
      `${apk}.sha256`,
      'latest-android.yml',
    ]);
    const patches: Array<Record<string, string | number>> = [
      { version: '1.0.3' },
      { path: 'Pressay-1.0.3.apk' },
      { size: 10 },
      { versionCode: 0 },
    ];
    for (const patch of patches) {
      feed(patch);
      expect(() => validateAndroidFeed(dir, '1.0.4'), JSON.stringify(patch)).toThrow(/清单/u);
    }
    feed();
    writeFileSync(path.join(dir, apk), 'tampered');

    expect(() => validateAndroidFeed(dir, '1.0.4')).toThrow();
  });

  it('发布验证对实际 APK 跑 apksigner 与 aapt2：清单一致之外，证书与版本也必须对得上', () => {
    const dir = temp();
    const apk = androidApkName('1.0.4');
    writeFileSync(path.join(dir, apk), 'apk-bytes');
    const sha256 = createHash('sha256').update('apk-bytes').digest('hex');
    const sha512 = createHash('sha512').update('apk-bytes').digest('base64');
    writeFileSync(path.join(dir, `${apk}.sha256`), `${sha256}  ${apk}\n`);
    writeFileSync(
      path.join(dir, 'latest-android.yml'),
      `version: 1.0.4\nversionCode: 7\npath: ${apk}\nsha512: ${sha512}\nsize: 9\n`,
    );
    const calls: string[][] = [];
    const tools = (certificate: string, versionCode = 7) => ({
      tools: '/sdk/build-tools/36.0.0',
      exec: (file: string, args: string[]) => {
        calls.push([file, ...args]);
        return file.endsWith('apksigner') ? signer(certificate) : badging(undefined, versionCode);
      },
    });

    expect(
      verifyAndroidReleaseArtifacts(dir, '1.0.4', tools(PRESSAY_ANDROID_RELEASE_CERT_SHA256))
        .versionCode,
    ).toBe(7);
    expect(calls).toEqual([
      [
        path.join('/sdk/build-tools/36.0.0', 'apksigner'),
        'verify',
        '--print-certs',
        path.join(dir, apk),
      ],
      [path.join('/sdk/build-tools/36.0.0', 'aapt2'), 'dump', 'badging', path.join(dir, apk)],
    ]);
    expect(() => verifyAndroidReleaseArtifacts(dir, '1.0.4', tools('a'.repeat(64)))).toThrow(
      /release key/u,
    );
    expect(() =>
      verifyAndroidReleaseArtifacts(dir, '1.0.4', tools(PRESSAY_ANDROID_RELEASE_CERT_SHA256, 6)),
    ).toThrow();
  });

  it('签名材料：显式注入优先且必须齐全；工作副本目录与文件都必须只有本人可读', () => {
    const full = {
      DF_ANDROID_KEYSTORE: '/k.p12',
      DF_ANDROID_KEYSTORE_PASSWORD: 'p',
      DF_ANDROID_KEY_ALIAS: 'pressay',
      DF_ANDROID_KEY_PASSWORD: 'p',
    };

    expect(resolveAndroidSigning({ env: full })).toEqual(full);
    expect(() => resolveAndroidSigning({ env: { DF_ANDROID_KEYSTORE: '/k.p12' } })).toThrow(
      /一部分/u,
    );

    const dir = temp();
    chmodSync(dir, 0o700);
    protectNewPath(dir);
    for (const [name, content] of [
      ['pressay-release.p12', 'key'],
      ['keystore-password', 'secret\n'],
      ['key-alias', 'pressay\n'],
    ]) {
      const file = path.join(dir, name);
      writeFileSync(file, '', { mode: 0o600 });
      protectNewPath(file);
      writeFileSync(file, content);
    }

    expect(resolveAndroidSigning({ env: {}, directory: dir })).toEqual({
      DF_ANDROID_KEYSTORE: path.join(dir, 'pressay-release.p12'),
      DF_ANDROID_KEYSTORE_PASSWORD: 'secret',
      DF_ANDROID_KEY_ALIAS: 'pressay',
      DF_ANDROID_KEY_PASSWORD: 'secret',
    });
    const password = path.join(dir, 'keystore-password');
    if (process.platform === 'win32') {
      execFileSync('icacls.exe', [password, '/grant', '*S-1-1-0:R']);
    } else {
      chmodSync(password, 0o644);
    }

    expect(() => resolveAndroidSigning({ env: {}, directory: dir })).toThrow(/0600/u);
    expect(() => resolveAndroidSigning({ env: {}, directory: path.join(dir, 'missing') })).toThrow(
      /工作副本/u,
    );
  });
});

describe('Android 以 API 36 为目标', () => {
  const source = (file: string) => readFileSync(path.resolve(file), 'utf8');

  it('compileSdk 与 targetSdk 都是 36：Play 自 2026-08-31 起拒收更低的目标', () => {
    const gradle = source('android/build.gradle');

    expect(gradle).toMatch(/compileSdkVersion = 36\b/u);
    expect(gradle).toMatch(/targetSdkVersion = 36\b/u);
  });

  it('全面屏强制后主 App 根视图统一让开系统栏、刘海与输入法，铺界面底色（HeroUI background）且不叠系统遮罩', () => {
    const activity = source('android/app/src/main/java/com/deepflywheel/pressay/MainActivity.kt');

    expect(activity).toContain(
      'WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()',
    );
    expect(activity).toContain('WindowInsetsCompat.Type.ime()');
    expect(activity).toContain('PressayDesignColors.background(');
    expect(activity).toContain('window.isNavigationBarContrastEnforced = false');
  });

  it('输入法窗口也全面屏：键盘容器底部让出导航栏、不叠系统遮罩，底色与 RN 键盘表面同值', () => {
    const service = source(
      'android/app/src/main/java/com/deepflywheel/pressay/PressayKeyboardService.kt',
    );

    expect(service).toContain('WindowInsetsCompat.Type.navigationBars()');
    expect(service).toContain('inputWindow.isNavigationBarContrastEnforced = false');
    expect(service).toContain('isAppearanceLightNavigationBars = !darkChrome');
    const theme = source('src/keyboard/theme.ts');
    const light = /light: \{\s*androidBackground: '#([0-9A-F]{6})'/u.exec(theme)?.[1];
    const dark = /dark: \{\s*androidBackground: '#([0-9A-F]{6})'/u.exec(theme)?.[1];

    expect(light && dark).toBeTruthy();
    expect(service).toContain(
      `if (darkChrome) 0xff${dark!.toLowerCase()}.toInt() else 0xff${light!.toLowerCase()}.toInt()`,
    );
  });
});
