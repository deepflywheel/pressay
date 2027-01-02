import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const probes = vi.hoisted(() => ({
  saveCommunityCode: vi.fn(),
  copyText: vi.fn(),
  openUrl: vi.fn(),
  avatarUri: '',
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
vi.mock('../../../ui/Icon', async () => {
  const ReactModule = await import('react');
  return { Icon: (props: Record<string, unknown>) => ReactModule.createElement('Icon', props) };
});
vi.mock('../../../ui/use-mobile-update', () => ({ useMobileUpdate: () => ({ offer: null }) }));
vi.mock('../../../native/mobile-runtime', () => ({ mobileRuntime: probes }));
vi.mock('../../AppProvider', () => ({
  useApp: () => ({
    state: {
      account: {
        user: { id: 'u-1', email: 'user@example.com', createdAt: '2026-01-01T00:00:00.000Z' },
      },
    },
    avatarUri: probes.avatarUri,
    stats: null,
  }),
}));

import type { DisplayLocale } from '@pressay/contracts';

import { LocaleProvider } from '../../../ui/i18n';
import { Button, Row } from '../../../ui/primitives';
import { AccountScreen } from './AccountScreen';

function render(locale: DisplayLocale): ReactTestRenderer {
  let renderer!: ReactTestRenderer;
  act(() => {
    renderer = create(
      <LocaleProvider locale={locale}>
        <AccountScreen open={() => undefined} />
      </LocaleProvider>,
    );
  });
  return renderer;
}

beforeEach(() => {
  probes.openUrl.mockReset();
  probes.avatarUri = '';
  probes.openUrl.mockResolvedValue(undefined);
});

describe('账户页的帮助分区', () => {
  it.each(['en-US', 'zh-CN', 'zh-TW'] as const)(
    'opens local contact options in %s',
    async (locale) => {
      const renderer = render(locale);
      const row = (title: string) =>
        renderer.root.findAllByType(Row).find((item) => item.props.title === title)!;
      const button = (label: string) =>
        renderer.root.findAllByType(Button).find((item) => item.props.label === label)!;
      act(() => row('mobile.account.contact').props.onPress());
      expect(probes.openUrl).not.toHaveBeenCalled();
      const options = renderer.root
        .findAllByType(Row)
        .map((item) => item.props.title)
        .filter((title) => title.startsWith('mobile.contact.'));
      expect(options[0]).toBe(
        locale === 'en-US' ? 'mobile.contact.discord' : 'mobile.contact.wechat',
      );
      await act(async () => row('mobile.contact.discord').props.onPress());
      expect(probes.openUrl).toHaveBeenCalledWith('https://discord.gg/XN75wjqueK');
      await act(async () => row('mobile.contact.mail').props.onPress());
      expect(probes.openUrl).toHaveBeenCalledWith('mailto:pressay@deepflywheel.com');
      await act(async () => button('mobile.contact.copy').props.onPress());
      expect(probes.copyText).toHaveBeenCalledWith('pressay@deepflywheel.com');
      act(() => row('mobile.contact.wechat').props.onPress());
      probes.saveCommunityCode.mockRejectedValueOnce(new Error('denied'));
      await act(async () => button('mobile.contact.save').props.onPress());
      expect(
        renderer.root
          .findAllByType(Button)
          .some((item) => item.props.label === 'mobile.contact.open'),
      ).toBe(false);
      await act(async () => button('mobile.contact.save').props.onPress());
      expect(probes.saveCommunityCode).toHaveBeenCalledWith(expect.stringMatching(/^iVBOR/));
      await act(async () => button('mobile.contact.open').props.onPress());
      expect(probes.openUrl).toHaveBeenLastCalledWith('weixin://');
      act(() => button('mobile.contact.back').props.onPress());
      expect(row('mobile.contact.mail')).toBeDefined();
      act(() => renderer.unmount());
    },
  );
});

it('账户页有图时渲染当前会话的图片，无图时只显示默认用户图标', () => {
  probes.avatarUri = 'data:image/jpeg;base64,/9j/';
  const account = render('en-US');
  expect(
    account.root.findAll((node) => node.props.source?.uri === probes.avatarUri).length,
  ).toBeGreaterThan(0);
  act(() => account.unmount());
  probes.avatarUri = '';
  const fallback = render('en-US');
  expect(fallback.root.findAll((node) => node.props.name === 'user').length).toBeGreaterThan(0);
  expect(fallback.root.findAll((node) => node.props.source?.uri)).toHaveLength(0);
  act(() => fallback.unmount());
});
