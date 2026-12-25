import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  androidEnv,
  selectSupportedJavaHome,
} from '../../scripts/toolchain/scripts/platform-testing/android-toolchain.mjs';
import {
  ephemeralAvdName,
  parseAvdExpectation,
} from '../../scripts/toolchain/scripts/platform-testing/android-emulator-selection.mjs';
test('产品声明的 JDK 版本决定选择，不把一个产品的版本固定为公司默认', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'df-android-policy-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const java = (version) => {
    const home = path.join(root, `java${version}`);
    mkdirSync(path.join(home, 'bin'), { recursive: true });
    writeFileSync(
      path.join(home, 'bin', process.platform === 'win32' ? 'java.exe' : 'java'),
      'fixture',
    );
    writeFileSync(path.join(home, 'release'), `JAVA_VERSION="${version}"`);
    return home;
  };
  const j11 = java(11),
    j21 = java(21);
  assert.equal(selectSupportedJavaHome([j11, j21], [11]), j11);
  assert.equal(selectSupportedJavaHome([j11, j21], [17, 21]), j21);
  assert.throws(() => selectSupportedJavaHome([j11]));
  const sdk = path.join(root, 'sdk');
  mkdirSync(sdk);
  const result = androidEnv({
    supportedJavaMajors: [11],
    environment: { ANDROID_HOME: sdk, JAVA_HOME: j11, PATH: 'fixture' },
  });
  assert.equal(result.javaHome, j11);
  assert.equal(result.androidSdk, sdk);
});
test('AVD 只消费显式镜像事实与名称前缀，不依赖产品命名', () => {
  assert.deepEqual(parseAvdExpectation('target=android-35\nabi.type=arm64-v8a'), {
    api: 35,
    abi: 'arm64-v8a',
  });
  const id = '00000000-0000-0000-0000-000000000001';
  assert.match(ephemeralAvdName(id, 'OtherProduct'), /^OtherProduct_/u);
  assert.throws(() => ephemeralAvdName(id, '../outside'));
});

test('Windows AVD 镜像路径反斜杠能解析版本与架构，声明冲突时拒绝', () => {
  const image = 'image.sysdir.1=system-images\\android-35\\google_apis\\x86_64\\';
  assert.deepEqual(parseAvdExpectation(image), { api: 35, abi: 'x86_64' });
  assert.throws(() => parseAvdExpectation(image + '\nabi.type=arm64-v8a'));
});
