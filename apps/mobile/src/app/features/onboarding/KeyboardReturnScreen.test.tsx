import React from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', async () => {
  const ReactModule = await import('react');
  const host = (name: string) =>
    ReactModule.forwardRef((props: Record<string, unknown>, ref) =>
      ReactModule.createElement(name, { ...props, ref }, props['children'] as React.ReactNode),
    );
  return {
    AccessibilityInfo: { isReduceMotionEnabled: async () => true },
    Animated: {
      View: host('AnimatedView'),
      Value: class {},
      loop: () => ({ stop: vi.fn(), start: vi.fn() }),
      sequence: vi.fn(),
      timing: vi.fn(),
      delay: vi.fn(),
    },
    Image: host('Image'),
    KeyboardAvoidingView: host('KeyboardAvoidingView'),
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
// The HeroUI Native component relies on Reanimated and native modules. In the test case, it has been replaced with a RN host proxy with the same semantics.
vi.mock('heroui-native', () => import('../../../test-support/heroui-native'));
vi.mock('react-native-safe-area-context', () => import('../../../test-support/safe-area-context'));
vi.mock('../../../ui/KeyboardInsetView', () => import('../../../test-support/keyboard-inset'));

import { Chip, Spinner } from 'heroui-native';

import type { KeyboardVoiceSession } from '../../AppProvider';
import { LocaleProvider } from '../../../ui/i18n';
import { BrandMark, Wordmark } from '../../../ui/primitives';
import { useTheme } from '../../../ui/theme';
import { KeyboardReturnScreen } from './KeyboardReturnScreen';

function render(phase: KeyboardVoiceSession['phase']): ReactTestRenderer {
  let renderer!: ReactTestRenderer;
  act(() => {
    renderer = create(
      <LocaleProvider locale="zh-CN">
        <KeyboardReturnScreen session={{ requestId: 'r1', phase, handoff: 'guide' }} />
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

/** Status Line: The line read by screen readers with the notification "Changes are reported" */
function statusRow(root: ReactTestInstance): ReactTestInstance {
  const rows = root.findAll(
    (node) => String(node.type) === 'View' && node.props.accessibilityLiveRegion === 'polite',
  );
  expect(rows).toHaveLength(1);
  return rows[0]!;
}

let mutedColor = '';
function ThemeProbe(): null {
  mutedColor = useTheme().muted;
  return null;
}

describe('滑回引导的等待形态', () => {
  it.each([
    ['preparing', '正在连接麦克风'],
    ['refining', '正在整理并写入原输入框'],
  ] as const)(
    '%s 是独立的等待：弱化色 sm Spinner 配一句短状态，不再是中性 Chip',
    (phase, status) => {
      act(() => {
        create(<ThemeProbe />);
      });
      const renderer = render(phase);
      const row = statusRow(renderer.root);
      const spinners = row.findAll((node) => node.type === Spinner);

      expect(spinners).toHaveLength(1);
      // Organizing is a machine activity, with no emphasis on blue circles.
      expect(spinners[0]!.props).toMatchObject({ size: 'sm', color: mutedColor });
      // Short status next to the circle: The circle hides the reading mode. The entire status line is a reading element, only that sentence is readable.
      expect(spinners[0]!.props).toMatchObject({
        accessibilityElementsHidden: true,
        importantForAccessibility: 'no-hide-descendants',
      });
      expect(row.props.accessible).toBe(true);
      expect(texts(row)).toEqual([status]);
      expect(renderer.root.findAll((node) => node.type === Chip)).toHaveLength(0);
    },
  );

  it('麦克风已开启不是等待：只留那句短状态，不带转圈', () => {
    const renderer = render('sustained');
    const row = statusRow(renderer.root);

    expect(row.findAll((node) => node.type === Spinner)).toHaveLength(0);
    expect(texts(row)).toEqual(['麦克风已开启，回去后开始说话']);
  });

  it('不在等结果的相位（失败）不出转圈：转圈不能替一个不会来的结果许诺', () => {
    const renderer = render('failed');

    expect(statusRow(renderer.root).findAll((node) => node.type === Spinner)).toHaveLength(0);
    expect(texts(statusRow(renderer.root))).toEqual(['滑回原 App 继续']);
  });
});

describe('键盘回程示意图', () => {
  it('用手机底边提示滑动方向，展开返回帮助不改变麦克风状态', () => {
    const renderer = render('sustained');
    const root = renderer.root;
    expect(root.findByType(BrandMark).props.size).toBe(58);
    expect(root.findAllByType(Wordmark)).toHaveLength(0);
    expect(texts(root)).toContain('沿屏幕底边向右滑动');
    const button = root.find(
      (node) => String(node.type) === 'Pressable' && node.props.accessibilityRole === 'button',
    );
    const hint = '点左上角返回，或使用 App 切换器。';
    expect(texts(root)).not.toContain(hint);
    act(() => button.props.onPress());
    expect(button.props.accessibilityState.expanded).toBe(true);
    expect(texts(root)).toContain(hint);
    expect(texts(root)).not.toContain('点按开始连续口述，再次点按停止。');
    expect(texts(statusRow(root))).toEqual(['麦克风已开启，回去后开始说话']);
    act(() => button.props.onPress());
    expect(button.props.accessibilityState.expanded).toBe(false);
    expect(texts(root)).not.toContain(hint);
    act(() => renderer.unmount());
  });
});
