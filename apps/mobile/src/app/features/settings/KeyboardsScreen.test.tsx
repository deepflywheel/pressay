import React from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  KEYBOARD_CATALOG,
  VOICE_KEYBOARD,
  type KeyboardEntry,
} from '../../../domain/keyboard-catalog';

const probes = vi.hoisted(() => ({
  dispatch: vi.fn(),
  alert: vi.fn(),
  keyboards: [] as KeyboardEntry[],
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
    Pressable: host('Pressable'),
    SafeAreaView: host('SafeAreaView'),
    ScrollView: host('ScrollView'),
    Text: host('Text'),
    TextInput: host('TextInput'),
    View: host('View'),
    Animated: {
      View: host('AnimatedView'),
      Value: class {
        setValue(): void {}
      },
      timing: () => ({ start: () => undefined }),
      spring: () => ({ start: () => undefined }),
    },
    // The gesture configuration is left attached to the host, and the test case directly drives its callback, equivalent to a real drag-and-drop operation.
    PanResponder: { create: (config: unknown) => ({ panHandlers: { panConfig: config } }) },
    Platform: { OS: 'ios', Version: '18.0' },
    StyleSheet: {
      create: <T,>(styles: T) => styles,
      flatten: (style: unknown) =>
        Object.assign({}, ...[style].flat(Infinity as 1).filter(Boolean)),
      hairlineWidth: 1,
    },
    useColorScheme: () => 'light',
  };
});
// The HeroUI Native component and its bottom panel rely on Reanimated and gesture native modules. In the test case, a RN host proxy with the same semantics is used instead.
vi.mock('heroui-native', () => import('../../../test-support/heroui-native'));
vi.mock('react-native-safe-area-context', () => import('../../../test-support/safe-area-context'));
vi.mock('../../../ui/KeyboardInsetView', () => import('../../../test-support/keyboard-inset'));
vi.mock('../../../ui/Icon', async () => {
  const ReactModule = await import('react');
  return { Icon: (props: Record<string, unknown>) => ReactModule.createElement('Icon', props) };
});
vi.mock('../../../ui/Toast', () => ({ ToastHost: () => null }));
vi.mock('../../../ui/AlertDialog', () => ({ showAlert: probes.alert }));
vi.mock('../../../native/mobile-runtime', () => ({
  mobileRuntime: { openKeyboardSettings: vi.fn() },
}));
vi.mock('../../AppProvider', () => ({
  useApp: () => ({
    state: { device: { keyboards: probes.keyboards, keyboardHaptics: false } },
    dispatch: probes.dispatch,
  }),
}));

import { LocaleProvider } from '../../../ui/i18n';
import { PageHeader } from '../../../ui/primitives';
import { KeyboardsScreen } from './KeyboardsScreen';

const ENGLISH = KEYBOARD_CATALOG[0].entry;
const SECOND = KEYBOARD_CATALOG[1].entry;

interface PanConfig {
  onPanResponderGrant(): void;
  onPanResponderMove(event: unknown, gesture: { dy: number }): void;
  onPanResponderRelease(event: unknown, gesture: { dy: number }): void;
}

function render(keyboards: KeyboardEntry[]): ReactTestRenderer {
  probes.keyboards = keyboards;
  let renderer!: ReactTestRenderer;
  act(() => {
    renderer = create(
      <LocaleProvider locale="en-US">
        <KeyboardsScreen onBack={() => undefined} />
      </LocaleProvider>,
    );
  });
  return renderer;
}

function handles(root: ReactTestInstance): PanConfig[] {
  return root
    .findAll((node) => String(node.type) === 'View' && Boolean(node.props.panConfig))
    .map((node) => node.props.panConfig as PanConfig);
}

function texts(root: ReactTestInstance): string[] {
  return root
    .findAll((node) => String(node.type) === 'Text')
    .flatMap((node) => React.Children.toArray(node.props.children as React.ReactNode))
    .filter((child): child is string => typeof child === 'string');
}

afterEach(() => {
  vi.clearAllMocks();
});

describe('键盘页拖拽排序', () => {
  it('每行右侧常驻拖拽手柄，不进编辑态即可拖动；松手按落点写入新顺序', () => {
    const renderer = render([VOICE_KEYBOARD, ENGLISH, SECOND]);
    const [voiceHandle] = handles(renderer.root);

    expect(handles(renderer.root)).toHaveLength(3);
    expect(texts(renderer.root)).not.toContain('↑');
    act(() => {
      voiceHandle.onPanResponderGrant();
      voiceHandle.onPanResponderMove(null, { dy: 130 });
    });

    expect(probes.dispatch).not.toHaveBeenCalled();
    act(() => voiceHandle.onPanResponderRelease(null, { dy: 130 }));

    expect(probes.dispatch).toHaveBeenCalledWith({
      type: 'keyboard-reorder',
      ids: [ENGLISH.id, SECOND.id, VOICE_KEYBOARD.id],
    });
  });

  it('拖动不足半行就放回原位，不写入', () => {
    const renderer = render([VOICE_KEYBOARD, ENGLISH]);
    const [voiceHandle] = handles(renderer.root);

    act(() => {
      voiceHandle.onPanResponderGrant();
      voiceHandle.onPanResponderRelease(null, { dy: 20 });
    });

    expect(probes.dispatch).not.toHaveBeenCalled();
  });

  it('读屏用户用上移、下移两个无障碍动作排序；只剩一项时没有手柄', () => {
    const renderer = render([VOICE_KEYBOARD, ENGLISH]);
    const rows = renderer.root.findAll(
      (node) => String(node.type) === 'Pressable' && Array.isArray(node.props.accessibilityActions),
    );

    expect(
      (rows[0].props.accessibilityActions as { label: string }[]).map((action) => action.label),
    ).toEqual(['Remove', 'Move down']);
    act(() => rows[0].props.onAccessibilityAction({ nativeEvent: { actionName: 'moveDown' } }));

    expect(probes.dispatch).toHaveBeenCalledWith({
      type: 'keyboard-reorder',
      ids: [ENGLISH.id, VOICE_KEYBOARD.id],
    });

    const single = render([VOICE_KEYBOARD]);

    expect(handles(single.root)).toHaveLength(0);
  });
});

describe('键盘页左滑移除', () => {
  /** "Remove" in the left-sliding tray: HeroUI button component layer (not the minus sign at the top of the edit mode with only an icon). */
  function removeButtons(root: ReactTestInstance): ReactTestInstance[] {
    return root.findAll(
      (node) =>
        typeof node.type === 'function' &&
        node.props.accessibilityLabel === 'Remove' &&
        node.props.variant !== undefined &&
        node.props.isIconOnly !== true,
    );
  }

  it('左滑露出 danger-soft 的「移除」，点按经确认框移除；读屏用户经行上的同名动作完成同一操作', () => {
    const renderer = render([VOICE_KEYBOARD, ENGLISH]);
    const [voiceRemove] = removeButtons(renderer.root);

    expect(voiceRemove.props.variant).toBe('danger-soft');
    act(() => voiceRemove.props.onPress());

    expect(probes.alert).toHaveBeenCalledTimes(1);
    expect(probes.dispatch).not.toHaveBeenCalled();
    const [, , buttons] = probes.alert.mock.calls[0] as [
      string,
      string,
      { text: string; style?: string; onPress?(): void }[],
    ];
    act(() => buttons.find((button) => button.style === 'destructive')!.onPress!());

    expect(probes.dispatch).toHaveBeenCalledWith({
      type: 'keyboard-remove',
      id: VOICE_KEYBOARD.id,
    });

    const row = renderer.root.findAll(
      (node) => String(node.type) === 'Pressable' && Array.isArray(node.props.accessibilityActions),
    )[1]!;
    act(() => row.props.onAccessibilityAction({ nativeEvent: { actionName: 'remove' } }));

    expect(probes.alert).toHaveBeenCalledTimes(2);
  });

  it('编辑时移除到只剩一个键盘，自动结束编辑并收起减号', () => {
    const renderer = render([VOICE_KEYBOARD, ENGLISH]);
    const edit = renderer.root.findAll(
      (node) => String(node.type) === 'Pressable' && texts(node).includes('Edit'),
    )[0]!;
    act(() => edit.props.onPress());
    const minusButtons = () =>
      renderer.root.findAll(
        (node) =>
          typeof node.type === 'function' &&
          node.props.isIconOnly === true &&
          node.props.accessibilityLabel === 'Remove',
      );
    expect(minusButtons()).toHaveLength(2);
    act(() => minusButtons()[1]!.props.onPress());
    const buttons = probes.alert.mock.calls[0]![2] as { style: string; onPress?(): void }[];
    act(() => {
      buttons.find((button) => button.style === 'destructive')!.onPress!();
      probes.keyboards = [VOICE_KEYBOARD];
      renderer.update(
        <LocaleProvider locale="en-US">
          <KeyboardsScreen onBack={() => undefined} />
        </LocaleProvider>,
      );
    });
    expect(probes.dispatch).toHaveBeenCalledWith({ type: 'keyboard-remove', id: ENGLISH.id });
    expect(minusButtons()).toHaveLength(0);
    expect(texts(renderer.root)).toContain('Edit');
    expect(handles(renderer.root)).toHaveLength(0);
  });

  it('只剩一项或编辑态下不可左滑：没有左滑动作', () => {
    const single = render([VOICE_KEYBOARD]);

    expect(removeButtons(single.root)).toHaveLength(0);

    const renderer = render([VOICE_KEYBOARD, ENGLISH]);
    const edit = renderer.root.findAll(
      (node) => String(node.type) === 'Pressable' && texts(node).includes('Edit'),
    )[0]!;
    act(() => edit.props.onPress());
    // In the editing state, only the minus sign button at the top of the line remains (same name as "Remove"), and there are no actions in the left-sliding tray.
    expect(removeButtons(renderer.root)).toHaveLength(0);
    expect(
      renderer.root.findAll(
        (node) =>
          typeof node.type === 'function' &&
          node.props.isIconOnly === true &&
          node.props.accessibilityLabel === 'Remove',
      ),
    ).toHaveLength(2);
  });
});

describe('键盘页页头与末行入口', () => {
  it('页头是返回、居中标题与右侧「编辑」；末行「添加新键盘」是 Native 链接，标签取 accent-soft-foreground、不加下划线', () => {
    const renderer = render([VOICE_KEYBOARD, ENGLISH]);
    const header = renderer.root.findAll((node) => node.type === PageHeader);

    expect(header).toHaveLength(1);
    expect(header[0]!.props.title).toBe('键盘');
    expect(typeof header[0]!.props.onBack).toBe('function');
    expect(texts(header[0]!)).toContain('Edit');
    const add = renderer.root.findAll(
      (node) => String(node.type) === 'Pressable' && texts(node).includes('Add new keyboard'),
    );

    expect(add.length).toBeGreaterThan(0);
    const labels = add[0]!.findAll((node) => String(node.type) === 'Text');

    expect(labels.length).toBeGreaterThan(0);
    for (const label of labels) {
      expect(label.props.className).toBe('text-accent-soft-foreground');
      const style = Object.assign(
        {},
        ...[label.props.style].flat(Infinity as 1).filter(Boolean),
      ) as { textDecorationLine?: string };
      expect(style.textDecorationLine).toBeUndefined();
    }
    // It opens the add panel, and the button is read aloud via screen reading.
    expect(add[0]!.props.accessibilityRole).toBe('button');
  });
});
