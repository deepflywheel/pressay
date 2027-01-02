import { ClientPolicySession } from '@pressay/local-storage';
import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const probes = vi.hoisted(() => ({
  context: { state: { auth: null }, ready: false, keyboardVoiceSession: null } as Record<
    string,
    unknown
  >,
  preferences: { onboardingCompleted: false },
  initialUrl: null as string | null,
  linkListener: null as null | ((event: { url: string }) => void),
  removeLinkListener: vi.fn(),
  getClientPolicy: vi.fn(),
  platformInfo: {} as { wirelessData?: 'allowed' | 'restricted' | 'unknown' | 'pending' },
  openSettingsWithGuide: vi.fn(async () => undefined),
  policyCache: null as unknown,
  openURL: vi.fn(async () => {}),
  probeNetworkAccess: vi.fn(),
}));
const makeScreenMock = vi.hoisted(() => (name: string) => async () => {
  const ReactModule = await import('react');
  return {
    [name]: (props: Record<string, unknown>) =>
      ReactModule.createElement('Screen', { 'data-screen': name, ...props }),
  };
});

vi.mock('react-native', async () => {
  const ReactModule = await import('react');
  const host = (name: string) => (props: Record<string, unknown>) =>
    ReactModule.createElement(name, props, props['children'] as React.ReactNode);
  return {
    Linking: {
      openURL: probes.openURL,
      getInitialURL: vi.fn(async () => probes.initialUrl),
      addEventListener: vi.fn((_name: string, listener: (event: { url: string }) => void) => {
        probes.linkListener = listener;
        return { remove: probes.removeLinkListener };
      }),
    },
    AppState: { currentState: 'active', addEventListener: vi.fn(() => ({ remove: vi.fn() })) },
    Platform: { OS: 'ios' },
    Pressable: host('Pressable'),
    StatusBar: host('StatusBar'),
    View: host('View'),
    Text: host('Text'),
    Modal: host('Modal'),
    StyleSheet: {
      create: <T,>(styles: T) => styles,
      flatten: (style: unknown) =>
        Object.assign({}, ...[style].flat(Infinity as 1).filter(Boolean)),
      hairlineWidth: 1,
    },
    useColorScheme: () => 'light',
  };
});
vi.mock('../global.css', () => ({}));
vi.mock('react-native-gesture-handler', () => ({
  GestureHandlerRootView: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock('react-native-safe-area-context', () => import('../test-support/safe-area-context'));
vi.mock('heroui-native', async () => {
  const ReactModule = await import('react');
  return {
    Dialog: (await import('../test-support/heroui-native')).Dialog,
    HeroUINativeProvider: ({ children }: { children: React.ReactNode }) => children,
    // The bottom bar uses HeroUI PressableFeedback, which renders a Pressable. The test still finds it by its tab role.
    PressableFeedback: (props: Record<string, unknown>) =>
      ReactModule.createElement('Pressable', props, props['children'] as React.ReactNode),
  };
});
vi.mock('./AppProvider', () => ({
  AppProvider: ({ children }: { children: React.ReactNode }) => children,
  useApp: () => ({ localCleanupStatus: 'clear', ...probes.context }),
}));
vi.mock('../domain/mobile-state', () => ({ selectPreferences: () => probes.preferences }));
vi.mock('../native/mobile-runtime', () => ({
  mobileRuntime: { getPlatformInfo: () => Promise.resolve({ ...probes.platformInfo }) },
}));
vi.mock('../ui/permission-guide/open-settings', () => ({
  useOpenSettingsWithGuide: () => probes.openSettingsWithGuide,
}));
vi.mock('./features/onboarding/PermissionPages', async () => {
  const ReactModule = await import('react');
  return {
    NetworkPage: (props: Record<string, unknown>) =>
      ReactModule.createElement('Screen', { 'data-screen': 'NetworkPage', ...props }),
  };
});
vi.mock('../services/api-client', () => ({
  probeNetworkAccess: probes.probeNetworkAccess,
  mobileDownloadUrl: 'https://apps.apple.com/app/id6793432219',
  get mobilePolicy() {
    return probes.policyCache;
  },
  checkMobileActivation: () => (probes.policyCache as ClientPolicySession).check('auto'),
}));
vi.mock('../ui/theme', () => ({
  useTheme: () => ({
    background: '#fff',
    surface: '#fff',
    foreground: '#111',
    muted: '#777',
    border: '#ddd',
    accent: '#00f',
  }),
}));
vi.mock('../ui/primitives', async () => {
  const ReactModule = await import('react');
  return {
    BrandMark: (props: Record<string, unknown>) => ReactModule.createElement('BrandMark', props),
    Button: (props: Record<string, unknown>) => ReactModule.createElement('Button', props),
    // The title uses HeroUI Typography.Heading. Its test double renders Text so the test can still find it by text.
    Heading: (props: Record<string, unknown>) =>
      ReactModule.createElement('Text', props, props['children'] as React.ReactNode),
    Screen: (props: Record<string, unknown>) =>
      ReactModule.createElement('View', props, props['children'] as React.ReactNode),
    Wordmark: (props: Record<string, unknown>) => ReactModule.createElement('Wordmark', props),
  };
});
vi.mock('../ui/Icon', async () => {
  const ReactModule = await import('react');
  return { Icon: (props: Record<string, unknown>) => ReactModule.createElement('Icon', props) };
});
vi.mock('../ui/Toast', () => ({ ToastHost: () => null, showToast: vi.fn() }));
vi.mock('../ui/AlertDialog', () => ({ AlertHost: () => null, showAlert: vi.fn() }));
vi.mock('../ui/i18n', async () => {
  const ReactModule = await import('react');
  return {
    useLocale: () => 'en-US',
    translate: (_: unknown, key: string) => key,
    Text: (props: Record<string, unknown>) =>
      ReactModule.createElement('Text', props, props['children'] as React.ReactNode),
  };
});

vi.mock('./features/settings/AboutScreen', makeScreenMock('AboutScreen'));
vi.mock('./features/account/AccountScreen', makeScreenMock('AccountScreen'));
vi.mock('./features/account/AccountSettingsScreen', makeScreenMock('AccountSettingsScreen'));
vi.mock('./features/account/AuthScreen', makeScreenMock('AuthScreen'));
vi.mock('./features/dictionary/DictionaryScreen', makeScreenMock('DictionaryScreen'));
vi.mock('./features/history/HistoryScreen', makeScreenMock('HistoryScreen'));
vi.mock('./features/home/HomeScreen', makeScreenMock('HomeScreen'));
vi.mock('./features/onboarding/KeyboardHandoffScreen', makeScreenMock('KeyboardHandoffScreen'));
vi.mock('./features/onboarding/KeyboardReturnScreen', makeScreenMock('KeyboardReturnScreen'));
vi.mock(
  './features/settings/TranslationLanguagesScreen',
  makeScreenMock('TranslationLanguagesScreen'),
);
vi.mock('./features/settings/KeyboardsScreen', makeScreenMock('KeyboardsScreen'));
vi.mock('./features/onboarding/OnboardingScreen', makeScreenMock('OnboardingScreen'));
vi.mock('./features/account/PrivacyConsentScreen', makeScreenMock('PrivacyConsentScreen'));
vi.mock('./features/purchases/PurchasesScreen', makeScreenMock('PurchasesScreen'));
vi.mock('./features/settings/SettingsScreen', makeScreenMock('SettingsScreen'));

import { NoResponseError } from '../services/api-error';
import App, { updateChannelHint } from './App';

function screens(renderer: ReactTestRenderer): string[] {
  return renderer.root
    .findAll((node) => String(node.type) === 'Screen')
    .map((node) => node.props['data-screen'] as string);
}

beforeEach(() => {
  probes.policyCache = new ClientPolicySession(null, () => {}, probes.getClientPolicy);
  probes.context = { state: { auth: null }, ready: false, keyboardVoiceSession: null };
  probes.preferences = { onboardingCompleted: false };
  probes.initialUrl = null;
  probes.linkListener = null;
  probes.removeLinkListener.mockReset();
  probes.getClientPolicy.mockReset().mockResolvedValue(policy('supported'));
  probes.probeNetworkAccess.mockReset().mockResolvedValue(undefined);
  probes.platformInfo = {};
  probes.openSettingsWithGuide.mockClear();
});

function policy(status: 'supported' | 'deprecated' | 'unsupported') {
  return {
    status,
    minimumVersion: status === 'unsupported' ? '9.0.0' : '1.0.0',
    recommendedVersion: '9.0.0',
    downloadUrl: 'https://pressay.ai/en/download/',
  };
}

function blocked(renderer: ReactTestRenderer): boolean {
  return (
    renderer.root.findAll(
      (node) =>
        String(node.type) === 'Text' && node.props.children === 'mobile.update.required_title',
    ).length > 0
  );
}

describe('启动即读版本策略', () => {
  it('更新指引与发行渠道一致', () => {
    expect(updateChannelHint('ios')).toBe('mobile.update.apple');
    expect(updateChannelHint('android', 'pressay-android-play')).toBe('mobile.update.play');
    expect(updateChannelHint('android', 'pressay-android-direct')).toBe('mobile.update.direct');
    expect(updateChannelHint('harmony', 'pressay-harmony')).toBe('mobile.update.website');
  });

  it('不等本地状态就绪与登录就读取一次：国行 iPhone 的联网询问因此先于登录出现', async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
    });

    expect(probes.getClientPolicy).toHaveBeenCalledOnce();
    expect(screens(renderer)).toEqual(['KeyboardHandoffScreen']);
    act(() => renderer.unmount());
  });

  it('unsupported 进入不可关闭的阻断界面，未登录也不露登录页', async () => {
    probes.getClientPolicy.mockResolvedValue(policy('unsupported'));
    probes.context = { state: { auth: null }, ready: true, keyboardVoiceSession: null };
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
    });

    expect(blocked(renderer)).toBe(true);
    expect(screens(renderer)).toEqual([]);
    const recheck = renderer.root.findAll(
      (node) => String(node.type) === 'Button' && node.props.label === 'mobile.update.recheck',
    )[0]!;
    await act(async () => recheck.props.onPress());
    expect(blocked(renderer)).toBe(true);
    probes.getClientPolicy.mockResolvedValue(policy('supported'));
    await act(async () => recheck.props.onPress());
    expect(screens(renderer)).toEqual(['AuthScreen']);
    act(() => renderer.unmount());
  });

  it('建议升级在未登录时可见，关闭后继续登录', async () => {
    probes.getClientPolicy.mockResolvedValue(policy('deprecated'));
    probes.context = { state: { auth: null }, ready: true, keyboardVoiceSession: null };
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
    });
    expect(screens(renderer)).toEqual(['AuthScreen']);
    const later = renderer.root.findAll(
      (node) => String(node.type) === 'Button' && node.props.label === 'mobile.update.later',
    )[0]!;
    await act(async () => {
      later.props.onPress();
    });

    expect(screens(renderer)).toEqual(['AuthScreen']);
    act(() => renderer.unmount());
  });

  it.each([
    ['supported', () => probes.getClientPolicy.mockResolvedValue(policy('supported'))],
    ['读取失败', () => probes.getClientPolicy.mockRejectedValue(new Error('offline'))],
  ])('%s 保留现状，照常进入登录页', async (_name, arrange) => {
    arrange();
    probes.context = { state: { auth: null }, ready: true, keyboardVoiceSession: null };
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
    });

    expect(blocked(renderer)).toBe(false);
    expect(screens(renderer)).toEqual(['AuthScreen']);
    act(() => renderer.unmount());
  });
});

describe('联网许可闸门', () => {
  it('系统说无线数据受限且请求出不去：登录之前就整屏换成联网许可页，「继续」带网络指引去设置', async () => {
    probes.platformInfo = { wirelessData: 'restricted' };
    probes.probeNetworkAccess.mockRejectedValue(new NoResponseError('offline'));
    probes.context = { state: { auth: null }, ready: true, keyboardVoiceSession: null };
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
    });

    expect(screens(renderer)).toEqual(['NetworkPage']);
    const page = renderer.root.find((node) => String(node.type) === 'Screen');
    await act(async () => {
      await (page.props['onPress'] as () => Promise<void>)();
    });

    expect(probes.openSettingsWithGuide).toHaveBeenCalledWith('network');
    act(() => renderer.unmount());
  });

  it('系统询问框还没答（读数未知）且请求出不去：垫在询问框后面的是联网许可页，不是登录页', async () => {
    probes.platformInfo = { wirelessData: 'unknown' };
    probes.probeNetworkAccess.mockRejectedValue(new NoResponseError('offline'));
    probes.context = { state: { auth: null }, ready: true, keyboardVoiceSession: null };
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
    });

    expect(screens(renderer)).toEqual(['NetworkPage']);
    act(() => renderer.unmount());
  });

  it('冷启动系统还没给出读数：不下结论、不出本页，也不为它发探测', async () => {
    probes.platformInfo = { wirelessData: 'pending' };
    probes.probeNetworkAccess.mockRejectedValue(new NoResponseError('offline'));
    probes.context = { state: { auth: null }, ready: true, keyboardVoiceSession: null };
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
    });

    expect(screens(renderer)).toEqual(['AuthScreen']);
    expect(probes.probeNetworkAccess).not.toHaveBeenCalled();
    act(() => renderer.unmount());
  });

  it('受限但请求有回音（选了「WLAN」又连着 WLAN）：不拦，照常进入登录页', async () => {
    probes.platformInfo = { wirelessData: 'restricted' };
    probes.context = { state: { auth: null }, ready: true, keyboardVoiceSession: null };
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
    });

    expect(screens(renderer)).toEqual(['AuthScreen']);
    act(() => renderer.unmount());
  });

  it('系统没说受限：断网也不出这一页，也不为它多发请求', async () => {
    probes.platformInfo = { wirelessData: 'allowed' };
    probes.probeNetworkAccess.mockRejectedValue(new NoResponseError('offline'));
    probes.context = { state: { auth: null }, ready: true, keyboardVoiceSession: null };
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
    });

    expect(screens(renderer)).toEqual(['AuthScreen']);
    expect(probes.probeNetworkAccess).not.toHaveBeenCalled();
    act(() => renderer.unmount());
  });
});

describe('Mobile App 路由真实 mount', () => {
  it('pressay-rf-2026-11-06-1 首页升级直达现有购买页，返回首页，账户设置入口保留', async () => {
    probes.preferences = { onboardingCompleted: true };
    probes.context = {
      state: {
        auth: { session: { accessToken: 'token' } },
        ownerId: 'u1',
        preferencesKnown: true,
        device: { consentOwnerIds: ['u1'], consentOwnerId: null },
      },
      ready: true,
      keyboardVoiceSession: null,
    };
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
    });
    act(() => renderer.root.findByType('Screen' as never).props.onUpgrade());

    expect(screens(renderer)).toEqual(['PurchasesScreen']);
    act(() => renderer.root.findByType('Screen' as never).props.onBack());

    expect(screens(renderer)).toEqual(['HomeScreen']);
    act(() => renderer.root.findByType('Screen' as never).props.onUpgrade());
    act(() => renderer.root.findByType('Screen' as never).props.onOpenAccount());
    expect(screens(renderer)).toEqual(['AccountSettingsScreen']);
    act(() => renderer.root.findByType('Screen' as never).props.onBack());
    expect(screens(renderer)).toEqual(['HomeScreen']);
    const tabs = renderer.root.findAll(
      (node) => String(node.type) === 'Pressable' && node.props.accessibilityRole === 'tab',
    );
    act(() => tabs[3]!.props.onPress());
    act(() => renderer.root.findByType('Screen' as never).props.open('account-settings'));

    expect(screens(renderer)).toEqual(['AccountSettingsScreen']);
    act(() => renderer.unmount());
  });

  it('换号后从首页开始，不停在上一个账户退出时所在的子页（QA F-11）', async () => {
    probes.preferences = { onboardingCompleted: true };
    const signedIn = (ownerId: string) => ({
      state: {
        auth: { session: { accessToken: `token-${ownerId}` } },
        ownerId,
        preferencesKnown: true,
        device: { consentOwnerIds: ['a', 'b'], consentOwnerId: null },
      },
      ready: true,
      keyboardVoiceSession: null,
    });
    probes.context = signedIn('a');
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
    });
    const tabs = renderer.root.findAll(
      (node) => String(node.type) === 'Pressable' && node.props.accessibilityRole === 'tab',
    );
    act(() => tabs[3]!.props.onPress());
    act(() => renderer.root.findByType('Screen' as never).props.open('account-settings'));
    expect(screens(renderer)).toEqual(['AccountSettingsScreen']);

    probes.context = {
      state: { auth: null, ownerId: null, preferencesKnown: false, device: {} },
      ready: true,
      keyboardVoiceSession: null,
    };
    act(() => renderer.update(<App />));
    probes.context = signedIn('b');
    act(() => renderer.update(<App />));

    expect(screens(renderer)).toEqual(['HomeScreen']);
    act(() => renderer.unmount());
  });

  it('从隐私设置进入历史记录', async () => {
    probes.preferences = { onboardingCompleted: true };
    probes.context = {
      state: {
        auth: { session: { accessToken: 'token' } },
        ownerId: 'u1',
        preferencesKnown: true,
        device: { consentOwnerIds: ['u1'], consentOwnerId: null },
      },
      ready: true,
      keyboardVoiceSession: null,
    };
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
    });
    const tabs = renderer.root.findAll(
      (node) => String(node.type) === 'Pressable' && node.props.accessibilityRole === 'tab',
    );
    act(() => tabs[3]!.props.onPress());
    act(() => renderer.root.findByType('Screen' as never).props.open('settings'));

    expect(screens(renderer)).toEqual(['SettingsScreen']);
    act(() => renderer.root.findByType('Screen' as never).props.onOpenHistory());

    expect(screens(renderer)).toEqual(['HistoryScreen']);
    act(() => renderer.unmount());
  });

  it('ready、登录与引导事实按唯一顺序选择页面', async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
    });

    expect(screens(renderer)).toEqual(['KeyboardHandoffScreen']);
    act(() => renderer.unmount());

    probes.context = { state: { auth: null }, ready: true, keyboardVoiceSession: null };
    await act(async () => {
      renderer = create(<App />);
    });

    expect(screens(renderer)).toEqual(['AuthScreen']);
    act(() => renderer.unmount());

    probes.context = {
      state: {
        auth: { session: { accessToken: 'token' } },
        ownerId: 'u1',
        preferencesKnown: true,
        device: { consentOwnerIds: ['u1'], consentOwnerId: null },
      },
      ready: true,
      keyboardVoiceSession: null,
    };
    await act(async () => {
      renderer = create(<App />);
    });

    expect(screens(renderer)).toEqual(['OnboardingScreen']);
    act(() => renderer.unmount());
  });

  it('引导中点切换条的添加入口：键盘页盖在引导上，返回回到引导', async () => {
    probes.context = {
      state: {
        auth: { session: { accessToken: 'token' } },
        ownerId: 'u1',
        preferencesKnown: true,
        device: { consentOwnerIds: ['u1'], consentOwnerId: null },
      },
      ready: true,
      keyboardVoiceSession: null,
    };
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      await Promise.resolve();
    });

    expect(screens(renderer)).toEqual(['OnboardingScreen']);

    act(() => probes.linkListener?.({ url: 'pressay://keyboards' }));

    expect(screens(renderer)).toEqual(['KeyboardsScreen']);
    act(() => renderer.root.findByType('Screen' as never).props.onBack());

    expect(screens(renderer)).toEqual(['OnboardingScreen']);

    act(() => probes.linkListener?.({ url: 'pressay://translation' }));
    expect(screens(renderer)).toEqual(['TranslationLanguagesScreen']);
    act(() => renderer.root.findByType('Screen' as never).props.onBack());
    expect(screens(renderer)).toEqual(['OnboardingScreen']);
    probes.initialUrl = 'pressay://keyboards';
    act(() => renderer.unmount());
    await act(async () => {
      renderer = create(<App />);
      await Promise.resolve();
    });

    expect(screens(renderer)).toEqual(['KeyboardsScreen']);
    act(() => renderer.unmount());
  });

  it('当前账户没在本设备上同意过时，先于引导与首页呈现同意页，与引导是否完成无关', async () => {
    for (const [onboardingCompleted, consentOwnerIds, consentOwnerId] of [
      [true, [], null],
      [false, [], null],
      [true, ['other'], null],
      [true, [], 'other'],
    ] as const) {
      probes.preferences = { onboardingCompleted };
      probes.context = {
        state: {
          auth: { session: { accessToken: 'token' } },
          ownerId: 'u1',
          preferencesKnown: true,
          device: { consentOwnerIds, consentOwnerId },
        },
        ready: true,
        keyboardVoiceSession: null,
      };
      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(<App />);
        await Promise.resolve();
      });
      expect(screens(renderer)).toEqual(['PrivacyConsentScreen']);
      act(() => renderer.unmount());
    }
  });

  it('同意过的账户换别的账户同意后再换回来不再问；旧版只记最近一个账户的记录视同已同意', async () => {
    for (const device of [
      { consentOwnerIds: ['u1', 'other'], consentOwnerId: null },
      { consentOwnerIds: [], consentOwnerId: 'u1' },
    ]) {
      probes.preferences = { onboardingCompleted: false };
      probes.context = {
        state: {
          auth: { session: { accessToken: 'token' } },
          ownerId: 'u1',
          preferencesKnown: true,
          device,
        },
        ready: true,
        keyboardVoiceSession: null,
      };
      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(<App />);
        await Promise.resolve();
      });
      expect(screens(renderer)).toEqual(['OnboardingScreen']);
      act(() => renderer.unmount());
    }
  });

  it('账户偏好还没读出来时不画引导：冷启动不会闪一下引导页', async () => {
    probes.preferences = { onboardingCompleted: false };
    probes.context = {
      state: {
        auth: { session: { accessToken: 'token' } },
        ownerId: 'u1',
        preferencesKnown: false,
        device: { consentOwnerIds: ['u1'], consentOwnerId: null },
      },
      ready: true,
      keyboardVoiceSession: null,
    };
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
    });

    expect(screens(renderer)).toEqual(['KeyboardHandoffScreen']);
    act(() => renderer.unmount());
  });

  it('完成引导后可切 tab，冷启动和热启动键盘 deep link 都进入设置子页', async () => {
    probes.preferences = { onboardingCompleted: true };
    probes.context = {
      state: {
        auth: { session: { accessToken: 'token' } },
        ownerId: 'u1',
        preferencesKnown: true,
        device: { consentOwnerIds: ['u1'], consentOwnerId: null },
      },
      ready: true,
      keyboardVoiceSession: null,
    };
    probes.initialUrl = 'pressay://keyboards';
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      await Promise.resolve();
    });

    expect(screens(renderer)).toEqual(['SettingsScreen']);
    expect(renderer.root.findByType('Screen' as never).props.initialPage).toBe('keyboards');
    act(() => probes.linkListener?.({ url: 'pressay://translation' }));
    expect(renderer.root.findByType('Screen' as never).props.initialPage).toBe('translation');

    act(() => renderer.root.findByType('Screen' as never).props.onBack());

    expect(screens(renderer)).toEqual(['HomeScreen']);
    const tabs = renderer.root.findAll(
      (node) => String(node.type) === 'Pressable' && node.props.accessibilityRole === 'tab',
    );
    act(() => tabs[1]!.props.onPress());

    expect(screens(renderer)).toEqual(['HistoryScreen']);

    act(() => probes.linkListener?.({ url: 'pressay://keyboards' }));

    expect(screens(renderer)).toEqual(['SettingsScreen']);
    act(() => renderer.unmount());

    expect(probes.removeLinkListener).toHaveBeenCalledTimes(1);
  });

  it('底栏「当前所在」取前景色与选中字重，不着强调蓝；未选取弱化色', async () => {
    probes.preferences = { onboardingCompleted: true };
    probes.context = {
      state: {
        auth: { session: { accessToken: 'token' } },
        ownerId: 'u1',
        preferencesKnown: true,
        device: { consentOwnerIds: ['u1'], consentOwnerId: null },
      },
      ready: true,
      keyboardVoiceSession: null,
    };
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
    });
    const tabs = () =>
      renderer.root.findAll(
        (node) => String(node.type) === 'Pressable' && node.props.accessibilityRole === 'tab',
      );
    const look = (tab: ReturnType<typeof tabs>[number]) => {
      const icon = tab.findAll((node) => String(node.type) === 'Icon')[0]!;
      const label = tab.findAll((node) => String(node.type) === 'Text')[0]!;
      const style = Object.assign(
        {},
        ...[label.props.style].flat(Infinity as 1).filter(Boolean),
      ) as { color?: string; fontWeight?: string };
      return {
        selected: tab.props.accessibilityState.selected as boolean,
        icon: icon.props.name as string,
        iconColor: icon.props.color as string,
        ...style,
      };
    };
    for (const index of [0, 2]) {
      act(() => tabs()[index]!.props.onPress());
      const looks = tabs().map(look);
      const current = looks[index]!;
      expect(current).toMatchObject({
        selected: true,
        iconColor: '#111',
        color: '#111',
        fontWeight: '600',
      });
      // In addition to selecting the font weight, change the icon to a version with 2 strokes (equivalent to the solid icon of Typeless).
      expect(current.icon).toMatch(/-active$/u);
      for (const other of looks.filter((_, position) => position !== index)) {
        expect(other).toMatchObject({
          selected: false,
          iconColor: '#777',
          color: '#777',
          fontWeight: '500',
        });
        expect(other.icon).not.toMatch(/-active$/u);
      }
      expect(JSON.stringify(looks)).not.toContain('#00f');
    }
    act(() => renderer.unmount());
  });

  it('键盘跳来时只露品牌页，回程没跳成才显示滑回引导；退到后台后手动回来看到首页', async () => {
    probes.preferences = { onboardingCompleted: true };
    const auth = { session: { accessToken: 'token' } };
    let renderer!: ReactTestRenderer;
    for (const [handoff, expected] of [
      ['pending', 'KeyboardHandoffScreen'],
      ['returned', 'HomeScreen'],
      ['guide', 'KeyboardReturnScreen'],
    ] as const) {
      probes.context = {
        state: {
          auth,
          ownerId: 'u1',
          preferencesKnown: true,
          device: { consentOwnerIds: ['u1'], consentOwnerId: null },
        },
        ready: true,
        keyboardVoiceSession: { requestId: 'r1', phase: 'sustained', handoff },
      };
      await act(async () => {
        renderer = create(<App />);
      });
      expect(screens(renderer)).toEqual([expected]);
      act(() => renderer.unmount());
    }
  });
});
