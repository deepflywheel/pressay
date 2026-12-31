import { expect, it } from 'vitest';

import { instrumentationArchitectures } from '../../scripts/verification/android-tasks.mjs';
import { androidBuildAbis, hostCmakePlatform } from '../../scripts/build-librime.mjs';

it('Xcode 编译键盘时供本机执行的 OpenCC 和词库工具显式选择 macOS SDK', () => {
  expect(hostCmakePlatform('darwin')).toContain('-DCMAKE_OSX_SYSROOT=macosx');
  for (const platform of ['linux', 'win32'] as const) {
    expect(hostCmakePlatform(platform)).not.toEqual(
      expect.arrayContaining([expect.stringMatching(/CMAKE_OSX_/u)]),
    );
  }
});

it('局部插桩仅构建模拟器 ABI，完整验证与发布保留四种架构，非法架构失败', () => {
  const pr = { DF_PR_HEAD: 'head', DF_PRESSAY_PR_MOBILE_PLATFORMS: 'android' };
  expect(instrumentationArchitectures('arm64-v8a', pr)).toEqual([
    '-PreactNativeArchitectures=arm64-v8a',
  ]);
  for (const env of [{}, { DF_PR_HEAD: 'head' }, { ...pr, DF_PRESSAY_RELEASE_TESTS: '1' }])
    expect(instrumentationArchitectures('arm64-v8a', env)).toEqual([]);
  expect(androidBuildAbis(undefined)).toEqual(['armeabi-v7a', 'arm64-v8a', 'x86', 'x86_64']);
  expect(androidBuildAbis('arm64-v8a')).toEqual(['arm64-v8a']);
  for (const invalid of ['', '../', 'x86,x86']) expect(() => androidBuildAbis(invalid)).toThrow();
});
