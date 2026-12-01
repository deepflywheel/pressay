import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { selectSupportedJavaHome } from '../../../../scripts/toolchain/scripts/platform-testing/android-toolchain.mjs';

const temporaryDirectories: string[] = [];

function fakeJavaHome(version: string) {
  const javaHome = mkdtempSync(path.join(tmpdir(), 'pressay-jdk-'));
  temporaryDirectories.push(javaHome);
  mkdirSync(path.join(javaHome, 'bin'));
  writeFileSync(path.join(javaHome, 'bin', process.platform === 'win32' ? 'java.exe' : 'java'), '');
  writeFileSync(path.join(javaHome, 'release'), `JAVA_VERSION="${version}"\n`);
  return javaHome;
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe('Android JDK 选择', () => {
  it('忽略 JAVA_HOME 中的 Java 11，继续选择 JDK 17', () => {
    const java11 = fakeJavaHome('11.0.27');
    const java17 = fakeJavaHome('17.0.16');

    expect(selectSupportedJavaHome([java11, java17], [17, 21])).toBe(java17);
  });

  it('拒绝缺少 release 元数据或版本过新的 JDK', () => {
    const missingRelease = mkdtempSync(path.join(tmpdir(), 'pressay-jdk-'));
    temporaryDirectories.push(missingRelease);
    mkdirSync(path.join(missingRelease, 'bin'));
    writeFileSync(
      path.join(missingRelease, 'bin', process.platform === 'win32' ? 'java.exe' : 'java'),
      '',
    );
    const java26 = fakeJavaHome('26.0.1');

    expect(selectSupportedJavaHome([missingRelease, java26], [17, 21])).toBeUndefined();
  });
});
