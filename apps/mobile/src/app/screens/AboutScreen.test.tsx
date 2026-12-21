import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import storeConfig from '../../../store/app-store/config.json';
import { AboutScreen } from './AboutScreen';

const runtime = vi.hoisted(() => ({
  os: 'android',
  identity: { clientVersion: '1.7.0' } as Record<string, string>,
}));
vi.mock('react-native', () => ({ View: 'View' }));
vi.mock('../../native/platform', () => ({
  get KEYBOARD_PLATFORM() {
    return runtime.os === 'ios' ? 'ios' : 'android';
  },
}));
vi.mock('../../native/mobile-runtime', () => ({
  mobileRuntime: {
    get clientIdentity() {
      return runtime.identity;
    },
  },
}));
vi.mock('../../ui/i18n', () => ({ Text: 'Text', useLocale: () => 'en-US' }));
vi.mock('../../ui/Landscape', () => ({ Landscape: 'Landscape' }));
vi.mock('../../ui/theme', () => ({ useTheme: () => ({}) }));
vi.mock('../../ui/check-for-mobile-update', () => ({ checkForMobileUpdate: vi.fn() }));
vi.mock('../../ui/primitives', () => ({
  Card: 'Card',
  PageHeader: 'PageHeader',
  Row: 'Row',
  Screen: 'Screen',
  Wordmark: 'Wordmark',
}));

describe('关于页的已安装版本', () => {
  it.each([
    ['android', '1.7.0-qa', '17', 'v1.7.0-qa (17)'],
    ['android', '1.7.0', '18', 'v1.7.0 (18)'],
    ['harmony', '1.7.0', '1007000', 'v1.7.0 (1007000)'],
    ['ios', '', '', `v${storeConfig.version} (${storeConfig.build})`],
    ['android', '', '', 'v1.7.0'],
  ])('%s 展示 %s 构建 %s，不串用其他平台构建号', (os, versionName, versionCode, expected) => {
    runtime.os = os;
    runtime.identity = {
      clientVersion: '1.7.0',
      ...(versionCode ? { versionName, versionCode } : {}),
    };
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(<AboutScreen onBack={() => undefined} />);
    });
    try {
      expect(renderer.root.findByProps({ title: 'mobile.account.version' }).props.value).toBe(
        expected,
      );
    } finally {
      act(() => renderer.unmount());
    }
  });
});
