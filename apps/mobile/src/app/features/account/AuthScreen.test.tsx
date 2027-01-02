import React from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const probes = vi.hoisted(() => ({
  dispatch: vi.fn(),
  requestEmailOtp: vi.fn(),
  signInWithEmail: vi.fn(),
  deleteSession: vi.fn(),
  checkForUpdate: vi.fn(),
  signInWithWebsite: vi.fn(),
  abandonBrowserLogin: vi.fn(),
  openUrl: vi.fn(),
  scheme: 'light' as 'light' | 'dark',
}));

vi.mock('react-native', async () => {
  const ReactModule = await import('react');
  const host = (name: string) =>
    ReactModule.forwardRef((props: Record<string, unknown>, ref) =>
      ReactModule.createElement(name, { ...props, ref }, props['children'] as React.ReactNode),
    );
  return {
    ActivityIndicator: host('ActivityIndicator'),
    Image: host('Image'),
    Modal: host('Modal'),
    Platform: { OS: 'ios' },
    Pressable: host('Pressable'),
    SafeAreaView: host('SafeAreaView'),
    ScrollView: host('ScrollView'),
    Text: host('Text'),
    TextInput: host('TextInput'),
    View: host('View'),
    StyleSheet: {
      create: <T,>(styles: T) => styles,
      flatten: (style: unknown) =>
        Object.assign({}, ...[style].flat(Infinity as 1).filter(Boolean)),
      hairlineWidth: 1,
      absoluteFill: {},
    },
    useColorScheme: () => probes.scheme,
  };
});
// The HeroUI Native component and its bottom panel rely on Reanimated and gesture native modules. In the test case, a RN host proxy with the same semantics is used instead.
vi.mock('heroui-native', () => import('../../../test-support/heroui-native'));
vi.mock('react-native-safe-area-context', () => import('../../../test-support/safe-area-context'));
vi.mock('../../../ui/KeyboardInsetView', () => import('../../../test-support/keyboard-inset'));
vi.mock('../../AppProvider', () => ({ useApp: () => ({ dispatch: probes.dispatch }) }));
vi.mock('../../../ui/use-mobile-update', () => ({ useMobileUpdate: () => ({ offer: null }) }));
vi.mock('../../../ui/check-for-mobile-update', () => ({
  checkForMobileUpdate: probes.checkForUpdate,
}));
vi.mock('../../../services/api-client', () => ({
  requestEmailOtp: probes.requestEmailOtp,
  signInWithEmail: probes.signInWithEmail,
  deleteSession: probes.deleteSession,
}));
vi.mock('../../../services/browser-login', () => ({
  signInWithWebsite: probes.signInWithWebsite,
  abandonBrowserLogin: probes.abandonBrowserLogin,
}));
vi.mock('../../../native/mobile-runtime', () => ({ mobileRuntime: { openUrl: probes.openUrl } }));

import { Spinner } from 'heroui-native';

import { AuthScreen } from './AuthScreen';
import { NoResponseError } from '../../../services/api-error';
import { LocaleProvider } from '../../../ui/i18n';
import { BrandMark, Button, Heading } from '../../../ui/primitives';

function button(root: ReactTestInstance, label: string): ReactTestInstance {
  const found = root
    .findAll(
      (node) => String(node.type) === 'Pressable' && node.props.accessibilityRole === 'button',
    )
    .find((candidate) => candidate.props.accessibilityLabel === label);
  if (!found) throw new Error(`找不到按钮：${label}`);
  return found;
}

function texts(root: ReactTestInstance): string {
  return root
    .findAll((node) => String(node.type) === 'Text')
    .flatMap((node) => node.children.filter((child): child is string => typeof child === 'string'))
    .join('|');
}

function render(locale: 'en-US' | 'zh-CN' | 'zh-TW' = 'en-US'): ReactTestRenderer {
  let renderer!: ReactTestRenderer;
  act(() => {
    renderer = create(
      <LocaleProvider locale={locale}>
        <AuthScreen />
      </LocaleProvider>,
    );
  });
  return renderer;
}

const session = {
  session: { accessToken: 'token-1', expiresAt: '2099-01-01T00:00:00.000Z' },
  user: { id: 'user-1', email: 'dev@df.test' },
};

beforeEach(() => {
  for (const probe of [
    probes.dispatch,
    probes.signInWithWebsite,
    probes.abandonBrowserLogin,
    probes.openUrl,
    probes.requestEmailOtp,
    probes.signInWithEmail,
    probes.deleteSession,
  ])
    probe.mockReset();
  probes.scheme = 'light';
});

describe('AuthScreen React Native 行为', () => {
  it('首屏邮箱优先，保留两个第三方快捷入口；同意小字的两条链接打开官网当前语言页面', () => {
    const renderer = render();

    expect(texts(renderer.root)).toContain('Sign in to Pressay');
    expect(button(renderer.root, 'Sign in with Google').props.disabled).toBe(false);
    expect(button(renderer.root, 'Send code').props.disabled).toBe(false);
    expect(renderer.root.findAll((node) => String(node.type) === 'TextInput')).toHaveLength(1);

    // In accordance with the official terms of HeroUI Native, the two links are LinkButtons with the label 'accent-soft-foreground', without underlining.
    const [check, ...links] = renderer.root.findAll(
      (node) => String(node.type) === 'Pressable' && node.props.accessibilityRole === 'link',
    );

    expect(check!.props.accessibilityLabel).toBe('Check for updates');
    act(() => check!.props.onPress());

    expect(probes.checkForUpdate).toHaveBeenCalled();
    expect(links.map((link) => link.props.accessibilityLabel)).toEqual([
      'Terms of Service',
      'Privacy Policy',
    ]);
    for (const link of links) {
      const label = link.findAll((node) => String(node.type) === 'Text')[0]!;
      expect(label.props.className).toBe('text-accent-soft-foreground');
      const style = Object.assign(
        {},
        ...[label.props.style].flat(Infinity as 1).filter(Boolean),
      ) as { textDecorationLine?: string };
      expect(style.textDecorationLine).toBeUndefined();
    }
    // The link and the preceding text are arranged in the same foldable horizontal line.
    const rows = renderer.root.findAll(
      (node) =>
        String(node.type) === 'View' &&
        (
          Object.assign({}, ...[node.props.style].flat(Infinity as 1).filter(Boolean)) as {
            flexWrap?: string;
          }
        ).flexWrap === 'wrap' &&
        node.findAll(
          (child) => String(child.type) === 'Pressable' && child.props.accessibilityRole === 'link',
        ).length === 2,
    );

    expect(rows).toHaveLength(1);
    expect(texts(rows[0]!)).toContain('By continuing, you agree to');
    act(() => links[0]!.props.onPress());
    act(() => links[1]!.props.onPress());

    expect(probes.openUrl.mock.calls).toEqual([
      ['https://pressay.ai/en/terms/'],
      ['https://pressay.ai/en/privacy/'],
    ]);
  });

  it.each([
    ['Sign in with Google', 'google'],
    ['Sign in with Apple', 'apple'],
  ] as const)('「%s」以对应方式去官网登录，成功派发会话', async (label, method) => {
    probes.signInWithWebsite.mockResolvedValueOnce({ kind: 'signed-in', result: session });
    const renderer = render();
    await act(async () => {
      button(renderer.root, label).props.onPress();
    });

    expect(probes.signInWithWebsite).toHaveBeenCalledWith(method, 'en-US');
    expect(probes.dispatch).toHaveBeenCalledWith({ type: 'signed-in', ...session });
  });

  it('在 App 内完成邮箱验证码登录，连按登录只签发一次并携带发码时的法律版本和语言', async () => {
    probes.requestEmailOtp.mockResolvedValue({
      challengeToken: 'challenge-1',
      resendAfterSeconds: 60,
    });
    probes.signInWithEmail.mockResolvedValue(session);
    const renderer = render();
    const input = () => renderer.root.find((node) => String(node.type) === 'TextInput');
    act(() => input().props.onChangeText('  DEV@DF.TEST '));
    await act(async () => {
      button(renderer.root, 'Send code').props.onPress();
    });

    expect(probes.requestEmailOtp).toHaveBeenCalledWith('dev@df.test', 'en-US', 'login');
    expect(texts(renderer.root)).toContain('We sent a code to dev@df.test');
    expect(renderer.root.findAllByType(BrandMark)).toHaveLength(0);
    expect(
      renderer.root.findAll(
        (node) =>
          String(node.type) === 'Image' && String(node.props.source).endsWith('ridge-footer.png'),
      ),
    ).toHaveLength(0);
    act(() => input().props.onChangeText('123456'));
    await act(async () => {
      const verify = button(renderer.root, 'Sign in').props.onPress;
      verify();
      verify();
    });

    expect(probes.signInWithEmail).toHaveBeenCalledOnce();
    expect(probes.dispatch).toHaveBeenCalledOnce();
    expect(probes.signInWithEmail).toHaveBeenCalledWith(
      'challenge-1',
      '123456',
      expect.objectContaining({
        locale: 'en-US',
        termsVersion: expect.any(String),
        privacyVersion: expect.any(String),
      }),
    );
    expect(probes.dispatch).toHaveBeenCalledWith({ type: 'signed-in', ...session });
    expect(probes.signInWithWebsite).not.toHaveBeenCalled();
  });

  it('登录发码后更换邮箱再次发码，两次都使用登录邮件且不启动浏览器交接', async () => {
    probes.requestEmailOtp.mockResolvedValue({
      challengeToken: 'challenge',
      resendAfterSeconds: 60,
    });
    const renderer = render();
    const send = async (email: string) => {
      const input = renderer.root.find((node) => String(node.type) === 'TextInput');
      act(() => input.props.onChangeText(email));
      await act(async () => {
        button(renderer.root, 'Send code').props.onPress();
      });
    };
    await send('first@example.com');
    act(() => button(renderer.root, 'Change email').props.onPress());
    await send('second@example.com');
    expect(probes.requestEmailOtp.mock.calls).toEqual([
      ['first@example.com', 'en-US', 'login'],
      ['second@example.com', 'en-US', 'login'],
    ]);
    expect(probes.signInWithWebsite).not.toHaveBeenCalled();
  });

  it('关闭授权页静默回到首屏；其余失败给一句可重试提示，两个入口仍可用', async () => {
    const renderer = render();
    probes.signInWithWebsite.mockResolvedValueOnce({ kind: 'cancelled' });
    await act(async () => {
      button(renderer.root, 'Sign in with Google').props.onPress();
    });

    expect(texts(renderer.root)).not.toContain('did not finish');
    expect(probes.dispatch).not.toHaveBeenCalled();

    probes.signInWithWebsite.mockRejectedValueOnce(new Error('ticket rejected'));
    await act(async () => {
      button(renderer.root, 'Sign in with Apple').props.onPress();
    });

    expect(texts(renderer.root)).toContain('Sign-in did not finish. Try again.');
    expect(button(renderer.root, 'Sign in with Google').props.disabled).toBe(false);
    expect(button(renderer.root, 'Send code').props.disabled).toBe(false);
  });

  it.each([
    [
      'en-US',
      "Can't connect to the network. Check your connection, or allow Pressay to use data in Settings.",
    ],
    ['zh-CN', '无法连接网络。请检查网络，或在系统设置中允许 Pressay 使用数据。'],
    ['zh-TW', '無法連上網路。請檢查網路，或在系統設定中允許 Pressay 使用資料。'],
  ] as const)(
    '没收到服务端回应（%s）：提示检查网络或在系统设置中允许 Pressay 使用数据，不说「重试」',
    async (locale, expected) => {
      const renderer = render(locale);
      probes.signInWithWebsite.mockRejectedValueOnce(new NoResponseError('Network request failed'));
      // The accessibility name of the entrance button changes with the language. Just take the first entrance (Google).
      const google = renderer.root
        .findAll((node) => node.type === Button)
        .find((node) => node.props.label === 'Google');
      await act(async () => {
        google!.props.onPress();
      });

      expect(texts(renderer.root)).toContain(expected);
      expect(texts(renderer.root)).not.toMatch(/did not finish|登录未完成|登入未完成/u);
    },
  );

  it.each(['light', 'dark'] as const)('登录页在 %s 模式下仅在标题上方居中放置 A2', (scheme) => {
    probes.scheme = scheme;
    const renderer = render();
    const mark = renderer.root.findByType(BrandMark);
    expect(mark.props.size).toBe(52);
    expect(mark.parent?.props.style).toMatchObject({ alignItems: 'center' });
    expect(mark.parent?.children).toEqual([mark, renderer.root.findByType(Heading)]);
  });

  it('登录标题取 h2，邮箱为主动作，Google 与 Apple 使用描边按钮', () => {
    const renderer = render();
    const title = renderer.root.findAll(
      (node) =>
        String(node.type) === 'Text' &&
        React.Children.toArray(node.props.children as React.ReactNode).includes(
          'Sign in to Pressay',
        ),
    );

    expect(title).toHaveLength(1);
    expect(title[0]!.props.type).toBe('h2');
    const entries = renderer.root
      .findAll((node) => node.type === Button)
      .map((node) => ({
        label: node.props.label as string,
        variant: node.props.variant as string,
        size: node.props.size as string | undefined,
      }));
    // Google and Apple continue to use the same official outline button variant.
    expect(entries).toEqual([
      { label: 'mobile.auth.send', variant: undefined, size: undefined },
      { label: 'Google', variant: 'outline', size: undefined },
      { label: 'Apple', variant: 'outline', size: undefined },
    ]);
  });

  it('在途的入口是按钮的 loading 形态：转圈加原标签，其余入口只禁用', async () => {
    probes.signInWithWebsite.mockReturnValueOnce(new Promise(() => undefined));
    const renderer = render();
    await act(async () => {
      button(renderer.root, 'Sign in with Apple').props.onPress();
    });
    const apple = button(renderer.root, 'Sign in with Apple');
    const spinners = apple.findAll((node) => node.type === Spinner);

    expect(spinners).toHaveLength(1);
    // The spinner inside the button is hidden for screen readers: The name of the button explains what it does.
    expect(spinners[0]!.props).toMatchObject({
      accessibilityElementsHidden: true,
      importantForAccessibility: 'no-hide-descendants',
    });
    expect(texts(apple)).toContain('Apple');
    const google = button(renderer.root, 'Sign in with Google');

    expect(google.props.disabled).toBe(true);
    expect(google.findAll((node) => node.type === Spinner)).toHaveLength(0);
    act(() => renderer.unmount());
  });

  it.each([
    ['light', 0.38],
    ['dark', 0.23],
  ] as const)('%s 主题使用对应不透明度的山景底图', (scheme, opacity) => {
    probes.scheme = scheme;
    const renderer = render();
    const images = renderer.root.findAll(
      (node) =>
        String(node.type) === 'Image' && String(node.props.source).endsWith('ridge-footer.png'),
    );
    expect(images).toHaveLength(1);
    expect(images[0]!.props.style).toContainEqual(expect.objectContaining({ opacity }));
  });

  it('在途时两个入口都不可点；离开登录页作废在途流程', async () => {
    let finish!: (value: unknown) => void;
    probes.signInWithWebsite.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const renderer = render();
    await act(async () => {
      button(renderer.root, 'Sign in with Google').props.onPress();
    });

    expect(button(renderer.root, 'Send code').props.disabled).toBe(true);

    await act(async () => {
      finish({ kind: 'superseded' });
    });

    expect(probes.dispatch).not.toHaveBeenCalled();
    expect(probes.abandonBrowserLogin).not.toHaveBeenCalled();
    act(() => renderer.unmount());

    expect(probes.abandonBrowserLogin).toHaveBeenCalledTimes(1);
  });
});
