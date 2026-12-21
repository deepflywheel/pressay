import { expect, it } from 'vitest';

import { hostCmakePlatform } from '../../scripts/build-librime.mjs';

it('Xcode 编译键盘时供本机执行的 OpenCC 和词库工具显式选择 macOS SDK', () => {
  expect(hostCmakePlatform('darwin')).toContain('-DCMAKE_OSX_SYSROOT=macosx');
  for (const platform of ['linux', 'win32'] as const) {
    expect(hostCmakePlatform(platform)).not.toEqual(
      expect.arrayContaining([expect.stringMatching(/CMAKE_OSX_/u)]),
    );
  }
});
