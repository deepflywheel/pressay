import React from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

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
// The dialog boxes in HeroUI Native rely on Reanimated and native gesture modules. In the test case, a modal equivalent to Dialog is used instead.
vi.mock('heroui-native', () => import('../test-support/heroui-native'));
vi.mock('react-native-safe-area-context', () => import('../test-support/safe-area-context'));
vi.mock('./KeyboardInsetView', () => import('../test-support/keyboard-inset'));
vi.mock('./Icon', async () => {
  const ReactModule = await import('react');
  return { Icon: (props: Record<string, unknown>) => ReactModule.createElement('Icon', props) };
});

import { AlertHost, showAlert } from './AlertDialog';
import { LocaleProvider } from './i18n';

let renderer: ReactTestRenderer | null = null;

function render(): ReactTestRenderer {
  act(() => {
    renderer = create(
      <LocaleProvider locale="en-US">
        <AlertHost />
      </LocaleProvider>,
    );
  });
  return renderer!;
}

function visible(root: ReactTestInstance): boolean {
  return Boolean(root.find((node) => String(node.type) === 'Modal').props.visible);
}

function buttons(root: ReactTestInstance): ReactTestInstance[] {
  return root.findAll(
    (node) => String(node.type) === 'Pressable' && node.props.accessibilityRole === 'button',
  );
}

function button(root: ReactTestInstance, label: string): ReactTestInstance {
  const found = buttons(root).find((candidate) => candidate.props.accessibilityLabel === label);
  if (!found) throw new Error(`找不到按钮：${label}`);
  return found;
}

/** Dialog box mask: There are no non-accessible characters in the stand-in. */
function overlay(root: ReactTestInstance): ReactTestInstance {
  return root.find(
    (node) => String(node.type) === 'Pressable' && node.props.accessibilityRole === undefined,
  );
}

afterEach(() => {
  act(() => renderer?.unmount());
  renderer = null;
});

describe('AlertHost 照 HeroUI Native 官方示例 App 的两种对话框组合', () => {
  it('知会（只有一个按钮）照基础对话框：右上角关闭钮，点遮罩即收起，唯一的按钮是对话框里的 tertiary', () => {
    const root = render().root;
    const acknowledged = vi.fn();
    act(() =>
      showAlert('Weekly allowance', 'Resets every Monday.', [
        { text: 'OK', onPress: acknowledged },
      ]),
    );

    expect(visible(root)).toBe(true);
    expect(buttons(root).map((candidate) => candidate.props.accessibilityLabel)).toEqual([
      'Close',
      'OK',
    ]);
    expect(button(root, 'OK').props.className).toBe('bg-overlay-foreground/5');
    // Point mask and that button are synonymous: collapse and call back as usual.
    act(() => overlay(root).props.onPress());

    expect(visible(root)).toBe(false);
    expect(acknowledged).toHaveBeenCalledTimes(1);
  });

  it('确认（两个及以上按钮）照删除确认：没有关闭钮，点遮罩不关，破坏性在上、取消在下且取 overlay 5% 底', () => {
    const root = render().root;
    const deleted = vi.fn();
    act(() =>
      showAlert(
        'Delete this entry?',
        'This cannot be undone.',
        [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Delete', style: 'destructive', onPress: deleted },
        ],
        { icon: 'trash' },
      ),
    );

    expect(buttons(root).map((candidate) => candidate.props.accessibilityLabel)).toEqual([
      'Delete',
      'Cancel',
    ]);
    expect(button(root, 'Cancel').props.className).toBe('bg-overlay-foreground/5');
    expect(button(root, 'Delete').props.className).toBeUndefined();
    act(() => overlay(root).props.onPress());

    expect(visible(root)).toBe(true);
    act(() => button(root, 'Delete').props.onPress());

    expect(visible(root)).toBe(false);
    expect(deleted).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['破坏性确认', 'destructive', 'bg-danger-soft', 'theme:danger-soft-foreground'],
    ['普通确认', 'default', 'bg-accent-soft', 'theme:accent-soft-foreground'],
  ] as const)(
    '%s的状态图标：破坏性取 danger 软底，表单与确认类取 accent 软底，图标取同色软底前景',
    (_name, style, background, iconColor) => {
      const root = render().root;
      act(() =>
        showAlert(
          'Title',
          'Body',
          [
            { text: 'Cancel', style: 'cancel' },
            { text: 'Go', style },
          ],
          { icon: 'trash' },
        ),
      );
      const icon = root.find((node) => String(node.type) === 'Icon');

      expect(icon.props.color).toBe(iconColor);
      const circle = icon.parent!.parent!;
      const holder = [icon.parent!, circle].find(
        (node) => typeof node.props.className === 'string',
      )!;

      expect(holder.props.className).toBe(background);
      expect(holder.props.className).not.toContain('overlay-foreground');
    },
  );

  it('与破坏性动作并列的普通动作和「取消」等权，同取对话框里的 tertiary，不取近似禁用的 secondary', () => {
    const root = render().root;
    act(() =>
      showAlert('Shorten history?', undefined, [
        { text: 'Keep for now' },
        { text: 'Shorten', style: 'destructive' },
        { text: 'Cancel', style: 'cancel' },
      ]),
    );

    expect(buttons(root).map((candidate) => candidate.props.accessibilityLabel)).toEqual([
      'Keep for now',
      'Shorten',
      'Cancel',
    ]);
    expect(button(root, 'Keep for now').props.className).toBe('bg-overlay-foreground/5');
    expect(button(root, 'Cancel').props.className).toBe('bg-overlay-foreground/5');
  });
});
