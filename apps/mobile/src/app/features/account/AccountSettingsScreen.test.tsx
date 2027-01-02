import React from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { AlertButton } from '../../../ui/AlertDialog';

const probes = vi.hoisted(() => ({
  alert: vi.fn(),
  signOut: vi.fn(),
  purchaseSnapshot: { account: null },
}));

vi.mock('react-native', async () => {
  const ReactModule = await import('react');
  const host = (name: string) =>
    ReactModule.forwardRef((props: Record<string, unknown>, ref) =>
      ReactModule.createElement(name, { ...props, ref }, props['children'] as React.ReactNode),
    );
  return {
    Image: host('Image'),
    KeyboardAvoidingView: host('KeyboardAvoidingView'),
    Modal: host('Modal'),
    Pressable: host('Pressable'),
    SafeAreaView: host('SafeAreaView'),
    ScrollView: host('ScrollView'),
    Text: host('Text'),
    TextInput: host('TextInput'),
    View: host('View'),
    Platform: { OS: 'ios' },
    StyleSheet: {
      create: <T,>(styles: T) => styles,
      flatten: (style: unknown) =>
        Object.assign({}, ...[style].flat(Infinity as 1).filter(Boolean)),
      hairlineWidth: 1,
    },
    useColorScheme: () => 'light',
  };
});
// The HeroUI Native component relies on Reanimated and gesture native modules. In the test case, it has been replaced with a RN host substitute with the same semantics.
vi.mock('heroui-native', () => import('../../../test-support/heroui-native'));
vi.mock('react-native-safe-area-context', () => import('../../../test-support/safe-area-context'));
vi.mock('../../../ui/KeyboardInsetView', () => import('../../../test-support/keyboard-inset'));
// The exit confirmation is a HeroUI Dialog. The calling syntax is the same as the system's Alert.alert; the test case directly calls it, which is equivalent to the user seeing the dialog box.
vi.mock('../../../ui/AlertDialog', () => ({ showAlert: probes.alert }));
vi.mock('../../../ui/Icon', async () => {
  const ReactModule = await import('react');
  return { Icon: (props: Record<string, unknown>) => ReactModule.createElement('Icon', props) };
});
vi.mock('./DeleteAccountScreen', () => ({ DeleteAccountScreen: () => null }));
vi.mock('../purchases/PurchasesScreen', () => ({ PurchasesScreen: () => null }));
vi.mock('../purchases/store-purchases-runtime', () => ({
  storePurchases: { subscribe: () => () => undefined, getSnapshot: () => probes.purchaseSnapshot },
}));
vi.mock('../../AppProvider', () => ({
  useApp: () => ({
    state: {
      account: {
        user: { id: 'u-1', email: 'user@example.com', createdAt: '2026-01-01T00:00:00.000Z' },
      },
    },
    stats: null,
    signOut: probes.signOut,
  }),
}));

import { Spinner } from 'heroui-native';

import { LocaleProvider } from '../../../ui/i18n';
import { AccountSettingsScreen } from './AccountSettingsScreen';
import { PurchasesScreen } from '../purchases/PurchasesScreen';
import { Row } from '../../../ui/primitives';

function button(root: ReactTestInstance, label: string): ReactTestInstance {
  const found = root
    .findAll(
      (node) => String(node.type) === 'Pressable' && node.props.accessibilityRole === 'button',
    )
    .find((candidate) => candidate.props.accessibilityLabel === label);
  if (!found) throw new Error(`找不到按钮：${label}`);
  return found;
}

beforeEach(() => {
  probes.alert.mockReset();
  probes.signOut.mockReset();
  probes.signOut.mockResolvedValue(undefined);
});

describe('AccountSettingsScreen 退出确认', () => {
  it('pressay-rf-2026-11-06-1 原套餐入口仍进入同一购买页，返回账户设置', () => {
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(
        <LocaleProvider locale="zh-CN">
          <AccountSettingsScreen onBack={() => undefined} />
        </LocaleProvider>,
      );
    });
    const plan = () =>
      renderer.root.findAll(
        (node) => node.type === Row && node.props.title === 'mobile.account.plan',
      );
    act(() => plan()[0]!.props.onPress());
    const purchases = renderer.root.findByType(PurchasesScreen);
    act(() => purchases.props.onBack());

    expect(plan()).toHaveLength(1);
    act(() => renderer.unmount());
  });

  it('与桌面同一组文案；「退出登录」只解绑不销毁数据，不取破坏性样式，确认后才退出', async () => {
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(
        <LocaleProvider locale="en-US">
          <AccountSettingsScreen onBack={() => undefined} />
        </LocaleProvider>,
      );
    });
    const root = renderer.root;
    act(() => button(root, 'Sign out').props.onPress());

    expect(probes.signOut).not.toHaveBeenCalled();
    expect(probes.alert).toHaveBeenCalledTimes(1);
    const [title, body, buttons] = probes.alert.mock.calls[0] as [string, string, AlertButton[]];

    expect(title).toBe('Sign out of Pressay?');
    expect(body).toBe('You can sign in again at any time.');
    expect(buttons.map((item) => [item.text, item.style ?? 'default'])).toEqual([
      ['Cancel', 'cancel'],
      ['Sign out', 'default'],
    ]);

    await act(async () => {
      buttons[1]!.onPress?.();
      await Promise.resolve();
    });

    expect(probes.signOut).toHaveBeenCalledTimes(1);
  });

  it('退出在途是按钮的 loading 形态：转圈加进行时短语、不可再点', async () => {
    let finish!: () => void;
    probes.signOut.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
    );
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(
        <LocaleProvider locale="zh-CN">
          <AccountSettingsScreen onBack={() => undefined} />
        </LocaleProvider>,
      );
    });
    act(() => button(renderer.root, '退出登录').props.onPress());
    const [, , buttons] = probes.alert.mock.calls[0] as [string, string, AlertButton[]];
    await act(async () => {
      buttons[1]!.onPress?.();
    });
    const pending = button(renderer.root, '正在退出…');

    expect(pending.props.disabled).toBe(true);
    expect(pending.findAll((node) => node.type === Spinner)).toHaveLength(1);

    await act(async () => {
      finish();
    });

    expect(button(renderer.root, '退出登录').findAll((node) => node.type === Spinner)).toHaveLength(
      0,
    );
  });
});
