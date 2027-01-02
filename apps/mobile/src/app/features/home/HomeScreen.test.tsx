import React from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const probes = vi.hoisted(() => ({
  stats: null as unknown,
  statsSettled: false,
  dispatch: vi.fn(),
  upgrade: vi.fn(),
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
    Pressable: host('Pressable'),
    SafeAreaView: host('SafeAreaView'),
    ScrollView: host('ScrollView'),
    Text: host('Text'),
    TextInput: host('TextInput'),
    View: host('View'),
    AppState: { currentState: 'active' },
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
// The HeroUI Native component relies on Reanimated and native modules. In the test case, it has been replaced with a RN host proxy with the same semantics.
vi.mock('heroui-native', () => import('../../../test-support/heroui-native'));
vi.mock('react-native-safe-area-context', () => import('../../../test-support/safe-area-context'));
vi.mock('../../../ui/KeyboardInsetView', () => import('../../../test-support/keyboard-inset'));
vi.mock('../../../ui/AlertDialog', () => ({ showAlert: vi.fn() }));
vi.mock('../../../ui/Toast', () => ({ showToast: vi.fn() }));
vi.mock('../../../ui/Icon', async () => {
  const ReactModule = await import('react');
  return { Icon: (props: Record<string, unknown>) => ReactModule.createElement('Icon', props) };
});
vi.mock('../../../ui/SwitchKeyboardArt', () => ({ SwitchKeyboardArt: () => null }));
vi.mock('../onboarding/PermissionPages', () => ({
  FullAccessPage: () => null,
  KeyboardPage: () => null,
  MicrophonePage: () => null,
}));
// Full permissions: The homepage should not be replaced with any permission pages.
vi.mock('../../../native/mobile-runtime', () => ({
  mobileRuntime: {
    getPlatformInfo: vi.fn(async () => ({
      keyboardEnabled: true,
      keyboardSelected: true,
      keyboardFullAccess: true,
      keyboardLastSeenAt: Date.now() / 1_000,
      microphone: 'granted',
      voiceStandbyRecoveryRequestedAt: 0,
    })),
  },
}));
vi.mock('../../AppProvider', () => ({
  useApp: () => ({
    state: {
      ownerId: 'u-1',
      device: { desktopBannerDismissed: true, quotaNoticeAcknowledgment: null },
    },
    stats: probes.stats,
    statsSettled: probes.statsSettled,
    dispatch: probes.dispatch,
  }),
}));

import { Skeleton } from 'heroui-native';

import { LocaleProvider } from '../../../ui/i18n';
import { Button, PageHeader } from '../../../ui/primitives';
import { HomeScreen } from './HomeScreen';

async function render(): Promise<ReactTestRenderer> {
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(
      <LocaleProvider locale="zh-CN">
        <HomeScreen onUpgrade={probes.upgrade} />
      </LocaleProvider>,
    );
    await Promise.resolve();
  });
  return renderer;
}

function texts(root: ReactTestInstance): string[] {
  return root
    .findAll((node) => String(node.type) === 'Text')
    .flatMap((node) => React.Children.toArray(node.props.children as React.ReactNode))
    .filter((child): child is string => typeof child === 'string');
}

beforeEach(() => {
  probes.stats = null;
  probes.statsSettled = false;
  probes.upgrade.mockReset();
});

describe('首页', () => {
  it.each([
    ['free', 0, '试试第一句口述'],
    ['free', 12, '按下说话，不必打字'],
    ['pro', 12, '按下说话，不必打字'],
  ] as const)(
    '首页按权益与累计次数展示提示、实时额度和模式 %s/%i',
    async (source, totalRuns, title) => {
      probes.stats = {
        entitlement: { source },
        speechFileCapabilities: { enabled: true },
        quota: {
          wordsUsedThisPeriod: 5120,
          wordsLimitPerPeriod: 5000,
          noticeLevel: 'exhausted',
          periodEndsAt: '2026-12-21T00:00:00Z',
        },
        stats: {
          totalRuns,
          totalWords: totalRuns * 100,
          averageWordsPerMinute: 186,
          secondsSaved: 3600,
          totalDurationMs: 90000,
        },
      };
      const renderer = await render();
      const shown = texts(renderer.root);
      expect(shown).toContain(title);
      expect(shown.indexOf('累计字数')).toBeLessThan(shown.indexOf('节省时间'));
      expect(shown.indexOf('平均口述速度')).toBeLessThan(shown.indexOf('累计口述时长'));
      expect(shown.includes('已用 5,000 / 5,000 字')).toBe(source === 'free');
      expect(shown.includes('仍可继续口述，结果可能慢一些。')).toBe(source === 'free');
      expect(shown.includes('点一下语音键')).toBe(source === 'pro');
      expect(shown.includes('按住语音键上滑')).toBe(source === 'pro');
      expect(shown.includes('点「帮我写」')).toBe(source === 'pro');
      act(() => renderer.unmount());
    },
  );

  it('pressay-rf-2026-11-06-1 首页升级只向 Free 显示，权益更新立即收起，点击交给订阅导航', async () => {
    const account = (source: 'free' | 'pro') => ({
      entitlement: { source },
      quota: { wordsUsedThisPeriod: 100, wordsLimitPerPeriod: 2000, noticeLevel: 'normal' },
      stats: { totalWords: 100, averageWordsPerMinute: 50, secondsSaved: 60 },
    });
    probes.stats = account('free');
    const renderer = await render();
    const buttons = () =>
      renderer.root.findAll(
        (node) => node.type === Button && node.props.label === 'mobile.home.upgrade',
      );

    expect(buttons()).toHaveLength(1);
    expect(buttons()[0]!.props).toMatchObject({ size: 'sm', variant: 'primary' });
    expect(texts(renderer.root)).toContain('升级');
    act(() => buttons()[0]!.props.onPress());

    expect(probes.upgrade).toHaveBeenCalledOnce();
    for (const source of ['pro', null, 'free'] as const) {
      probes.stats = source ? account(source) : null;
      act(() =>
        renderer.update(
          <LocaleProvider locale="zh-CN">
            <HomeScreen onUpgrade={probes.upgrade} />
          </LocaleProvider>,
        ),
      );
      expect(buttons()).toHaveLength(source === 'free' ? 1 : 0);
    }
    act(() => renderer.unmount());
  });

  it('桌面卡的去留菜单仍是 HeroUI 底部菜单，遮罩保持 HeroUI 默认：历史页菜单加的遮罩底色不影响这里', async () => {
    const renderer = await render();
    const menus = renderer.root.findAll((node) => String(node.type) === 'Menu');

    expect(menus).toHaveLength(1);
    const contents = menus[0]!.findAll(
      (node) => String(node.type) === 'View' && typeof node.props.presentation === 'string',
    );

    expect(contents.map((node) => node.props.presentation)).toEqual(['bottom-sheet']);
    // The mask is the default setting in HeroUI, without additional background color; the two text elements remain unchanged.
    expect(menus[0]!.findAll((node) => node.props.className === 'bg-backdrop')).toHaveLength(0);
    expect(texts(menus[0]!)).toEqual(['在桌面上使用 Pressay', '稍后提醒', '不再显示']);
    act(() => renderer.unmount());
  });

  it('首页使用单张完整 W1.6 字标，居中固定在滚动区之外', async () => {
    const renderer = await render();
    const header = renderer.root.findAll((node) => node.type === PageHeader);

    expect(header).toHaveLength(1);
    expect(header[0]!.props).toMatchObject({ brand: true });
    expect(header[0]!.props.onBack).toBeUndefined();
    const logos = header[0]!.findAll(
      (node) => String(node.type) === 'Image' && node.props.accessibilityLabel === 'Pressay',
    );
    expect(logos).toHaveLength(1);
    expect(logos[0]!.props).toMatchObject({
      accessible: true,
      accessibilityRole: 'image',
      resizeMode: 'contain',
      style: { height: 24, width: 96 },
    });
    let ancestor = header[0]!.parent;
    while (ancestor) {
      expect(String(ancestor.type)).not.toBe('ScrollView');
      ancestor = ancestor.parent;
    }
    act(() => renderer.unmount());
  });

  it('首次取数在途：四个数值位是 Skeleton，名称照常，不提前显示占位符与联网说明', async () => {
    const renderer = await render();
    const skeletons = renderer.root.findAll((node) => node.type === Skeleton);

    expect(skeletons).toHaveLength(4);
    // The skeleton block is hidden from screen reading, with a short status announcement from the same block: all four placeholders are within the same screen reading element.
    const block = renderer.root.findAll(
      (node) =>
        String(node.type) === 'View' &&
        node.props.accessible === true &&
        node.props.accessibilityLabel === '正在读取统计',
    );

    expect(block).toHaveLength(1);
    expect(block[0]!.props.accessibilityState).toEqual({ busy: true });
    expect(block[0]!.findAll((node) => node.type === Skeleton)).toHaveLength(4);
    const shown = texts(renderer.root);

    expect(shown).toEqual(
      expect.arrayContaining(['累计口述时长', '累计字数', '节省时间', '平均口述速度']),
    );
    expect(shown).not.toContain('—');
    expect(shown).not.toContain('统计会在联网后更新');
    act(() => renderer.unmount());
  });

  it('取数有了结论但失败：撤下 Skeleton，显示占位符与联网说明', async () => {
    probes.statsSettled = true;
    const renderer = await render();

    expect(renderer.root.findAll((node) => node.type === Skeleton)).toHaveLength(0);
    // Having reached a conclusion, it is no longer necessary to combine it into a screen-reader-friendly element: the four elements are each readable on their own.
    expect(
      renderer.root.findAll((node) => node.props.accessibilityLabel === '正在读取统计'),
    ).toHaveLength(0);
    const shown = texts(renderer.root);

    expect(shown.filter((text) => text === '—')).toHaveLength(4);
    expect(shown).toContain('统计会在联网后更新');
    act(() => renderer.unmount());
  });
});
