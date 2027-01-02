import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import storeConfig from '../../../../store/app-store/config.json';
import { AboutScreen } from './AboutScreen';

const runtime = vi.hoisted(() => ({
  check: vi.fn(),
  open: vi.fn(),
  snapshot: {
    policy: null as null | {
      minimumVersion: string;
      status: string;
      recommendedVersion: string;
      downloadUrl: string;
    },
    dismissedAt: 42,
  },
  os: 'android',
  identity: { clientVersion: '1.7.0' } as Record<string, string>,
}));
vi.mock('react-native', () => ({ View: 'View' }));
vi.mock('../../../native/platform', () => ({
  get KEYBOARD_PLATFORM() {
    return runtime.os === 'ios' ? 'ios' : 'android';
  },
}));
vi.mock('../../../native/mobile-runtime', () => ({
  mobileRuntime: {
    get clientIdentity() {
      return runtime.identity;
    },
  },
}));
vi.mock('../../../ui/i18n', () => ({ Text: 'Text', useLocale: () => 'en-US' }));
vi.mock('../../../ui/Landscape', () => ({ Landscape: 'Landscape' }));
vi.mock('../../../ui/theme', () => ({ useTheme: () => ({}) }));
vi.mock('../../../services/api-client', () => ({
  get CLIENT_HEADER_VALUE() {
    return (
      (runtime.os === 'ios'
        ? 'pressay-ios'
        : runtime.os === 'harmony'
          ? 'pressay-harmony'
          : runtime.snapshot.policy?.downloadUrl.includes('play.google.com')
            ? 'pressay-android-play'
            : 'pressay-android-direct') +
      '/' +
      runtime.identity['clientVersion']
    );
  },
  mobilePolicy: {
    snapshot: () => runtime.snapshot,
    subscribe: () => () => undefined,
    check: runtime.check,
  },
  openMobileUpdate: runtime.open,
}));
vi.mock('../../../ui/primitives', () => ({
  Button: 'Button',
  Card: 'Card',
  PageHeader: 'PageHeader',
  Row: 'Row',
  Screen: 'Screen',
  Wordmark: 'Wordmark',
}));

beforeEach(() => {
  vi.resetAllMocks();
  runtime.snapshot.policy = null;
});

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
      expect(renderer.root.findByProps({ title: 'mobile.account.version' }).props.description).toBe(
        expected,
      );
    } finally {
      act(() => renderer.unmount());
    }
  });
});

it.each([
  ['ios', 'https://apps.apple.com/app/id6793432219'],
  ['android', 'https://play.google.com/store/apps/details?id=com.deepflywheel.pressay'],
  ['android', 'https://pressay.ai/en/download/'],
  ['harmony', 'https://pressay.ai/en/download/'],
])(
  'opens the known %s offer after dismissal without checking again (%s)',
  async (os, downloadUrl) => {
    runtime.os = os;
    runtime.identity = { clientVersion: '1.7.0' };
    runtime.snapshot.policy = {
      minimumVersion: '1.4.0',
      status: 'deprecated',
      recommendedVersion: '1.8.0',
      downloadUrl,
    };
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(<AboutScreen onBack={() => undefined} />);
    });
    try {
      const row = renderer.root.findByProps({ title: 'mobile.account.version' }).props;
      expect(row.description).toContain('v1.8.0 available');
      expect(row.accessory.props.label).toBe('mobile.update.action');
      await act(async () => row.accessory.props.onPress());
      expect(runtime.open).toHaveBeenLastCalledWith(downloadUrl);
      expect(runtime.check).not.toHaveBeenCalled();
    } finally {
      act(() => renderer.unmount());
      runtime.snapshot.policy = null;
    }
  },
);

it('drops a dismissed offer after the installed version catches up', () => {
  runtime.identity = { clientVersion: '1.8.0' };
  runtime.snapshot.policy = {
    minimumVersion: '1.4.0',
    status: 'deprecated',
    recommendedVersion: '1.8.0',
    downloadUrl: 'https://pressay.ai/en/download/',
  };
  let renderer!: ReactTestRenderer;
  act(() => {
    renderer = create(<AboutScreen onBack={() => undefined} />);
  });
  try {
    const row = renderer.root.findByProps({ title: 'mobile.account.version' }).props;
    expect(row.description).toContain('You’re up to date');
    expect(row.accessory.props.label).toBe('mobile.update.check');
  } finally {
    act(() => renderer.unmount());
  }
});

it('retries a failed store launch without another policy request', async () => {
  runtime.identity = { clientVersion: '1.7.0' };
  runtime.snapshot.policy = {
    minimumVersion: '1.4.0',
    status: 'deprecated',
    recommendedVersion: '1.8.0',
    downloadUrl: 'https://pressay.ai/en/download/',
  };
  runtime.open.mockRejectedValueOnce(new Error('offline'));
  let renderer!: ReactTestRenderer;
  act(() => {
    renderer = create(<AboutScreen onBack={() => undefined} />);
  });
  try {
    const button = () =>
      renderer.root.findByProps({ title: 'mobile.account.version' }).props.accessory.props;
    await act(async () => button().onPress());
    expect(button().label).toBe('mobile.update.retry');
    await act(async () => button().onPress());
    expect(runtime.open).toHaveBeenCalledTimes(2);
    expect(runtime.check).not.toHaveBeenCalled();
    expect(button().label).toBe('mobile.update.action');
  } finally {
    act(() => renderer.unmount());
  }
});
