import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const probes = vi.hoisted(() => ({ openUrl: vi.fn(), avatarUri: '' }));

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
vi.mock('heroui-native', () => import('../../test-support/heroui-native'));
vi.mock('react-native-safe-area-context', () => import('../../test-support/safe-area-context'));
vi.mock('../../ui/KeyboardInsetView', () => import('../../test-support/keyboard-inset'));
vi.mock('../../ui/Icon', async () => {
  const ReactModule = await import('react');
  return { Icon: (props: Record<string, unknown>) => ReactModule.createElement('Icon', props) };
});
vi.mock('../../ui/use-mobile-update', () => ({ useMobileUpdate: () => ({ offer: null }) }));
vi.mock('../../native/mobile-runtime', () => ({ mobileRuntime: { openUrl: probes.openUrl } }));
vi.mock('../AppProvider', () => ({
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

import { LocaleProvider } from '../../ui/i18n';
import { Row } from '../../ui/primitives';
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
  it.each([
    ['en-US', 'Contact us', 'https://pressay.ai/en/contact/'],
    ['zh-CN', '联系我们', 'https://pressay.ai/zh-hans/contact/'],
    ['zh-TW', '聯絡我們', 'https://pressay.ai/zh-hant/contact/'],
  ] as const)(
    '「联系我们」在浏览器打开当前界面语言的官网联系页，不拉起邮件：%s',
    async (locale, label, url) => {
      const renderer = render(locale);
      const texts = renderer.root
        .findAll((node) => String(node.type) === 'Text')
        .flatMap((node) => React.Children.toArray(node.props.children as React.ReactNode))
        .filter((child): child is string => typeof child === 'string');

      expect(texts).toContain(label);
      expect(texts.join(' ')).not.toMatch(/发送反馈|發送回饋|Send feedback/iu);

      const row = renderer.root.findAll(
        (node) => node.type === Row && node.props.title === 'mobile.account.contact',
      );

      expect(row).toHaveLength(1);
      // Similar to the external link row in "Help Center" and "Version Description" of the same card, with an icon resembling an envelope.
      expect(row[0]!.props).toMatchObject({ external: true, icon: 'mail' });

      await act(async () => {
        row[0]!.props.onPress();
      });

      expect(probes.openUrl).toHaveBeenCalledExactlyOnceWith(url);

      // No mailto entry on the entire page.
      for (const item of renderer.root.findAll(
        (node) =>
          node.type === Row &&
          typeof node.props.onPress === 'function' &&
          node.props.external === true,
      )) {
        await act(async () => {
          item.props.onPress();
        });
      }

      expect(probes.openUrl.mock.calls.flat().join(' ')).not.toContain('mailto:');
      expect(
        probes.openUrl.mock.calls
          .flat()
          .every((value) => String(value).startsWith('https://pressay.ai/')),
      ).toBe(true);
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
