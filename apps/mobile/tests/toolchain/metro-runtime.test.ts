import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import runtime from '../../scripts/metro-runtime.cjs';

const appEntry = '/repo/mobile/index.js';
const required = ['/repo/node_modules/react/index.js', '/repo/node_modules/react-native/index.js'];

describe('Metro native runtime identity', () => {
  it.each(['metro.config.js', 'metro.harmony.config.js'])('%s 按工作区隔离动态导入缓存', (file) => {
    const config = createRequire(import.meta.url)('../../' + file);
    expect(config.cacheVersion).toBe(path.resolve(import.meta.dirname, '../../../..'));
  });

  it.each([
    'react',
    'react/jsx-runtime',
    'react-native',
    'react-native/Libraries/Renderer/shims/ReactNativeViewConfigRegistry',
    'react-native-reanimated',
    'react-native-worklets/src/index',
  ])('解决 %s 从应用而非转义节点', (name) => {
    const resolveRequest = vi.fn(() => ({ type: 'sourceFile', filePath: '/app/runtime.js' }));
    const context = { originModulePath: '/peer/node_modules/package/index.js', resolveRequest };
    runtime.createRuntimeResolver(appEntry)(context, name, 'ios');

    expect(resolveRequest).toHaveBeenCalledWith(
      { ...context, originModulePath: appEntry },
      name,
      'ios',
    );
  });

  it.each(['react-native-svg', './View', '@pressay/contracts/client'])(
    '保留 %s 的正常分辨率',
    (name) => {
      const resolveRequest = vi.fn();
      const context = { originModulePath: '/peer/index.js', resolveRequest };
      runtime.createRuntimeResolver(appEntry)(context, name, 'android');

      expect(resolveRequest).toHaveBeenCalledWith(context, name, 'android');
    },
  );

  it('pressay-rf-2026-10-26 拒绝了导致构建 55 崩溃的两个 React Native 根节点', () => {
    expect(() =>
      runtime.assertRuntimeSingletons(
        [
          ...required,
          '/repo/node_modules/.pnpm/react-native@0.86.0/node_modules/react-native/Libraries/Renderer/shims/ReactNativeViewConfigRegistry.js',
        ],
        'ios-index',
      ),
    ).toThrow(/react-native contains multiple runtime instances/);
  });

  it('允许多个文件从一个运行时和可选动画包缺失', () => {
    expect(
      runtime.assertRuntimeSingletons(
        [...required, '/repo/node_modules/react-native/Libraries/Components/View/View.js'],
        'keyboard',
      ),
    ).toEqual({
      react: 1,
      'react-native': 1,
      'react-native-reanimated': 0,
      'react-native-worklets': 0,
    });
  });

  it('拒绝空或不完整的包', () => {
    expect(() => runtime.assertRuntimeSingletons([], 'empty')).toThrow(/react is missing/);
    expect(() => runtime.assertRuntimeSingletons([required[0]], 'partial')).toThrow(
      /react-native is missing/,
    );
  });
});
