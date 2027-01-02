import React from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  DEFAULT_MY_PREFERENCES,
  type DisplayLocale,
  type GetSpeechProvidersResponse,
} from '@pressay/contracts';

const probes = vi.hoisted(() => ({
  updatePreferences: vi.fn(async () => undefined),
  getSpeechProviders: vi.fn(),
  adjudicateSessionError: vi.fn((_error: unknown, _accessToken?: string) => false),
  openUrl: vi.fn(),
  openHistory: vi.fn(),
  // Two sources of interface language: the language used on the local machine and the language stored in the account; rewrite the test cases as needed.
  localeOverride: 'en-US' as string | null,
  accountLocale: null as string | null,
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
      absoluteFill: {},
    },
    useColorScheme: () => 'light',
  };
});
// The HeroUI Native component and its bottom panel rely on Reanimated and gesture native modules. In the test case, a RN host proxy with the same semantics is used instead.
vi.mock('heroui-native', () => import('../../../test-support/heroui-native'));
vi.mock('react-native-safe-area-context', () => import('../../../test-support/safe-area-context'));
vi.mock('../../../ui/KeyboardInsetView', () => import('../../../test-support/keyboard-inset'));
vi.mock('../../../ui/AlertDialog', () => ({ showAlert: vi.fn() }));
vi.mock('../../../ui/Icon', async () => {
  const ReactModule = await import('react');
  return { Icon: (props: Record<string, unknown>) => ReactModule.createElement('Icon', props) };
});
vi.mock('./KeyboardsScreen', () => ({ KeyboardsScreen: () => null }));
vi.mock('../../../native/mobile-runtime', () => ({ mobileRuntime: { openUrl: probes.openUrl } }));
vi.mock('../../../services/api-client', () => ({
  getSpeechProviders: probes.getSpeechProviders,
  MOBILE_SUPPORTED_PROVIDER_IDS: ['soniox', 'bailian'],
}));
vi.mock('../../AppProvider', () => ({
  useApp: () => ({
    state: {
      auth: { session: { accessToken: 'token' } },
      account: {
        user: { id: 'u-1', email: 'user@example.com', createdAt: '2026-01-01T00:00:00.000Z' },
        preferences: { ...DEFAULT_MY_PREFERENCES, locale: probes.accountLocale },
      },
      device: {
        keyboards: [{ type: 'voice', id: 'voice' }],
        localeOverride: probes.localeOverride,
      },
    },
    updatePreferences: probes.updatePreferences,
    setDisplayLocale: vi.fn(async () => undefined),
    adjudicateSessionError: probes.adjudicateSessionError,
  }),
}));

import { LocaleProvider } from '../../../ui/i18n';
import { Card, PageHeader, Row, Sheet, RadioList } from '../../../ui/primitives';
import { SettingsScreen } from './SettingsScreen';

function render(locale: DisplayLocale = 'en-US'): ReactTestRenderer {
  let renderer!: ReactTestRenderer;
  act(() => {
    renderer = create(
      <LocaleProvider locale={locale}>
        <SettingsScreen onBack={() => undefined} onOpenHistory={probes.openHistory} />
      </LocaleProvider>,
    );
  });
  return renderer;
}

function texts(root: ReactTestInstance): string[] {
  return root
    .findAll((node) => String(node.type) === 'Text')
    .flatMap((node) => React.Children.toArray(node.props.children as React.ReactNode))
    .filter((child): child is string => typeof child === 'string');
}

const DIRECTORY = {
  providers: [
    { id: 'soniox', displayName: 'Soniox', privacyPolicyUrl: 'https://soniox.com/privacy' },
  ],
} as unknown as GetSpeechProvidersResponse;

beforeEach(() => {
  probes.getSpeechProviders.mockReset().mockResolvedValue({ providers: [] });
  probes.adjudicateSessionError.mockClear();
  probes.openHistory.mockClear();
  probes.openUrl.mockClear();
});

describe('设置页', () => {
  it('页头是居中标题加返回；分区头是官方列表的纯文字组名，不带图标', () => {
    const renderer = render();
    const header = renderer.root.findAll((node) => node.type === PageHeader);

    expect(header).toHaveLength(1);
    expect(header[0]!.props.title).toBe('设置');
    expect(typeof header[0]!.props.onBack).toBe('function');
    const headings = renderer.root.findAll(
      (node) => String(node.type) === 'Text' && node.props.accessibilityRole === 'header',
    );

    expect(headings.flatMap(texts)).toEqual([
      'Keyboards',
      'Languages',
      'Privacy',
      'Live speech recognition',
      'Full-recording recognition',
      'Recordings on this device',
    ]);
    for (const heading of headings) {
      expect(heading.parent!.findAll((node) => String(node.type) === 'Icon')).toHaveLength(0);
    }
  });

  it('selects punctuation in the sheet and saves only this preference', () => {
    const root = render().root;
    const row = root
      .findAllByType(Row)
      .find((item) => item.props.title === 'mobile.punctuation.title')!;
    expect(row.props.description).toBe('Smart');
    act(() => row.props.onPress());
    const sheet = () =>
      root.findAllByType(Sheet).find((item) => item.props.title === 'mobile.punctuation.title')!;
    expect(sheet().props.visible).toBe(true);
    const list = sheet().findByType(RadioList);
    expect(list.props.options.map((option: { value: string }) => option.value)).toEqual([
      'smart',
      'omitFinalPeriod',
      'full',
    ]);
    act(() => list.props.onChange('omitFinalPeriod'));
    expect(probes.updatePreferences).toHaveBeenCalledWith({ punctuationStyle: 'omitFinalPeriod' });
    expect(sheet().props.visible).toBe(false);
  });

  it('界面语言行写此刻生效的显式选择：本机选择优先，其次账户语言，都没有才是「跟随系统」（DF-334）', () => {
    const interfaceRow = () => {
      const all = texts(render().root);
      return all[all.indexOf('Interface language') + 1];
    };
    try {
      probes.localeOverride = 'en-US';
      probes.accountLocale = 'zh-CN';

      expect(interfaceRow()).toBe('English');
      // Reinstall or switch device login: This device has not been selected. The interface displays the account language. Write the account language in this line, and do not write "Follow System".
      probes.localeOverride = null;

      expect(interfaceRow()).toBe('简体中文');
      probes.accountLocale = null;

      expect(interfaceRow()).toMatch(/^Follow system/u);
    } finally {
      probes.localeOverride = 'en-US';
      probes.accountLocale = null;
    }
  });

  it('实时与文件识别分开披露，只有已启用的实时供应商，没有选择控件', async () => {
    probes.getSpeechProviders.mockResolvedValueOnce(DIRECTORY);
    const renderer = render();
    await act(async () => {});
    const all = texts(renderer.root);

    expect(all).toContain('Soniox');
    expect(all).toContain('ElevenLabs');
    expect(all).toContain(
      'Your device sends the full recording directly to ElevenLabs for transcription. The service retains audio and transcripts by default.',
    );
    expect(all).not.toContain('Automatic (recommended)');
    const policyLinks = renderer.root.findAll(
      (node) =>
        String(node.type) === 'Pressable' &&
        node.props.accessibilityRole === 'link' &&
        node.props.accessibilityLabel === 'Privacy Policy',
    );

    expect(policyLinks).toHaveLength(2);
    act(() => policyLinks[1]!.props.onPress());

    expect(probes.openUrl).toHaveBeenCalledWith('https://elevenlabs.io/privacy-policy');

    const history = renderer.root.findAll(
      (node) =>
        String(node.type) === 'Pressable' && node.props.accessibilityLabel === 'Manage in History',
    );

    expect(history).toHaveLength(1);
    act(() => history[0]!.props.onPress());

    expect(probes.openHistory).toHaveBeenCalledOnce();
  });

  it.each([
    ['en-US', 'Alibaba Cloud Bailian'],
    ['zh-CN', '阿里云百炼'],
    ['zh-TW', '阿里雲百煉'],
  ] as const)(
    '%s 启用两家实时服务后，首选项、服务列表和隐私卡片只显示本地化服务商名，不附地区',
    async (locale, bailian) => {
      probes.getSpeechProviders.mockResolvedValueOnce({
        providers: [
          { ...DIRECTORY.providers[0], processingRegion: '美国' },
          {
            id: 'bailian',
            displayName: '阿里云百炼',
            processingRegion: '中国北京',
            privacyPolicyUrl: 'https://www.alibabacloud.com/help/faq-detail/42425.htm',
          },
        ],
      });
      const { root } = render(locale);
      await act(async () => {});
      const priority = root
        .findAllByType(Row)
        .find((item) => item.props.title === 'mobile.settings.speech.priority')!;
      expect(priority.props.description).toBe('Soniox');
      const cardTitles = root.findAllByType(Card).map((card) => texts(card)[0]);
      expect(cardTitles).toEqual(expect.arrayContaining(['Soniox', bailian]));
      act(() => priority.props.onPress());
      const sheet = root
        .findAllByType(Sheet)
        .find((item) => item.props.title === 'mobile.settings.speech.priority')!;
      expect(sheet.findByType(RadioList).props.options).toEqual([
        { value: 'soniox', label: 'Soniox' },
        { value: 'bailian', label: bailian },
      ]);
    },
  );

  it('实时目录失败时仍说明整段录音和本机留存', async () => {
    probes.getSpeechProviders.mockRejectedValueOnce(new Error('offline'));
    const renderer = render();
    await act(async () => {});

    expect(texts(renderer.root)).toContain(
      'Available live recognition providers could not be loaded.',
    );
    expect(texts(renderer.root)).toContain('ElevenLabs');
    expect(texts(renderer.root)).toContain('Recordings on this device');
  });

  it('实时目录请求失败时，把错误连同发出请求所用的凭据交给会话裁决，由它判断是否属于当前会话', async () => {
    const unauthorized = Object.assign(new Error('unauthorized'), { status: 401 });
    probes.getSpeechProviders.mockRejectedValueOnce(unauthorized);
    render();
    await act(async () => {});

    expect(probes.getSpeechProviders).toHaveBeenCalledWith('token');
    expect(probes.adjudicateSessionError).toHaveBeenCalledWith(unauthorized, 'token');
  });
});

it('retries an unavailable speech directory in place and shows the supported provider', async () => {
  probes.getSpeechProviders
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(DIRECTORY);
  const { root } = render();
  expect(texts(root)).toContain('Loading live recognition providers…');
  await act(async () => {});
  const retry = root.findAll(
    (node) => String(node.type) === 'Pressable' && node.props.accessibilityLabel === 'Retry',
  )[0]!;
  await act(async () => retry.props.onPress());
  expect(probes.getSpeechProviders).toHaveBeenCalledTimes(2);
  expect(texts(root)).toContain('Soniox');
  expect(texts(root)).not.toContain('Available live recognition providers could not be loaded.');
});
