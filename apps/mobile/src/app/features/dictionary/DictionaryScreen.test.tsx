import React from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { DictionaryEntry } from '../../../domain/mobile-state';

const probes = vi.hoisted(() => ({
  dispatch: vi.fn(),
  alert: vi.fn(),
  dictionary: [] as DictionaryEntry[],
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
    KeyboardAvoidingView: host('KeyboardAvoidingView'),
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
        interpolate(options: unknown) {
          return options;
        }
      },
      spring: () => ({ start: () => undefined }),
    },
    // The gesture configuration is left on the host, and the test case directly drives its callback, equivalent to a real swipe.
    PanResponder: { create: (config: unknown) => ({ panHandlers: { panConfig: config } }) },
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
// The HeroUI Native component and its bottom panel rely on Reanimated and gesture native modules. In the test case, a RN host proxy with the same semantics is used instead.
vi.mock('heroui-native', () => import('../../../test-support/heroui-native'));
vi.mock('react-native-safe-area-context', () => import('../../../test-support/safe-area-context'));
vi.mock('../../../ui/KeyboardInsetView', () => import('../../../test-support/keyboard-inset'));
// The confirmation dialog is a HeroUI Dialog, with the calling syntax identical to the system's Alert.alert; the test case directly calls it, equivalent to the user seeing the dialog.
vi.mock('../../../ui/AlertDialog', () => ({ showAlert: probes.alert }));
vi.mock('../../../ui/Icon', async () => {
  const ReactModule = await import('react');
  return { Icon: (props: Record<string, unknown>) => ReactModule.createElement('Icon', props) };
});
vi.mock('../../AppProvider', () => ({
  useApp: () => ({
    state: { ownerId: 'account', dictionary: probes.dictionary },
    dispatch: probes.dispatch,
  }),
}));

import { LocaleProvider } from '../../../ui/i18n';
import { Button, PageHeader } from '../../../ui/primitives';
import { DictionaryScreen } from './DictionaryScreen';

const NOW = new Date().toISOString();
function entry(id: string, word: string, extra: Partial<DictionaryEntry> = {}): DictionaryEntry {
  return {
    id,
    word,
    source: 'manual',
    createdAt: NOW,
    modifiedAt: NOW,
    heardAs: [],
    frequencyUsed: 0,
    lastUsedAt: null,
    pinned: false,
    deletedAt: null,
    revision: null,
    ...extra,
  };
}
const PRESSAY = entry('w-pressay', 'Pressay');
const LEARNED = entry('w-name', '何康', { source: 'learned', heardAs: ['何堪'] });

interface PanConfig {
  onPanResponderGrant(): void;
  onPanResponderMove(event: unknown, gesture: { dx: number; dy: number }): void;
  onPanResponderRelease(event: unknown, gesture: { dx: number; vx: number }): void;
}

function render(dictionary: DictionaryEntry[]): ReactTestRenderer {
  probes.dictionary = dictionary;
  let renderer!: ReactTestRenderer;
  act(() => {
    renderer = create(
      <LocaleProvider locale="en-US">
        <DictionaryScreen />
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

/** Row of Pressables: The Pressable with accessible actions, in list order. */
function rows(root: ReactTestInstance): ReactTestInstance[] {
  return root.findAll(
    (node) => String(node.type) === 'Pressable' && Array.isArray(node.props.accessibilityActions),
  );
}

function button(root: ReactTestInstance, label: string): ReactTestInstance {
  const found = root.findAll(
    (node) => String(node.type) === 'Pressable' && node.props.accessibilityLabel === label,
  );
  if (!found[0]) throw new Error(`找不到按钮：${label}`);
  return found[0];
}

/** The button in the pop-up does not have accessible labels; find the text inside the button. */
function dialogButton(root: ReactTestInstance, label: string): ReactTestInstance {
  const found = root.findAll(
    (node) => String(node.type) === 'Pressable' && texts(node).includes(label),
  );
  if (!found[0]) throw new Error(`找不到弹窗按钮：${label}`);
  return found[0];
}

function dialog(root: ReactTestInstance): ReactTestInstance {
  return root.findAll((node) => String(node.type) === 'Modal')[0];
}

function input(root: ReactTestInstance): ReactTestInstance {
  return dialog(root).findAll((node) => String(node.type) === 'TextInput')[0];
}

async function press(target: ReactTestInstance): Promise<void> {
  await act(async () => {
    target.props.onPress();
    await Promise.resolve();
  });
}

afterEach(() => {
  vi.clearAllMocks();
});

describe('词典页悬浮添加按钮', () => {
  it('照官方示例 App 的悬浮按钮钉在屏幕上：不在滚动内容里，列表再长也不随之滚走', () => {
    const root = render([PRESSAY, LEARNED]).root;
    const fab = root.findAll(
      (node) =>
        String(node.type) === 'Pressable' && node.props.accessibilityLabel === 'Add to Dictionary',
    );

    expect(fab).toHaveLength(1);
    let ancestor = fab[0]!.parent;
    while (ancestor) {
      expect(String(ancestor.type)).not.toBe('ScrollView');
      ancestor = ancestor.parent;
    }
  });

  it('空态保留同一个悬浮添加入口', async () => {
    const root = render([]).root;
    const entries = root.findAll(
      (node) =>
        String(node.type) === 'Pressable' && node.props.accessibilityLabel === 'Add to Dictionary',
    );

    expect(entries).toHaveLength(1);

    await press(entries[0]!);

    expect(dialog(root).props.visible).toBe(true);
  });
});

describe('空词典', () => {
  it('三个标签与页头搜索照常显示，每个标签空着时各说各的', async () => {
    const renderer = render([]);
    const tab = (label: string) =>
      renderer.root.findAll(
        (node) =>
          String(node.type) === 'Pressable' &&
          node.props.accessibilityRole === 'tab' &&
          node.props.accessibilityLabel === label,
      )[0]!;
    const shown = () => JSON.stringify(renderer.toJSON());

    expect(['All', 'Auto-added', 'Manually-added'].map((label) => Boolean(tab(label)))).toEqual([
      true,
      true,
      true,
    ]);
    expect(
      renderer.root.findAll(
        (node) => String(node.type) === 'Pressable' && node.props.accessibilityLabel === 'Search',
      ),
    ).toHaveLength(1);
    // Empty state copywriting is identical to the desktop version; refer to the Typeless desktop version: three tabs with the same title, each with a separate description.
    const all =
      'Pressay remembers your unique names and words, learned automatically from your edits or added by you.';

    expect(shown()).toContain('No words yet');
    expect(shown()).toContain(all);

    await press(tab('Auto-added'));

    expect(shown()).toContain('No words yet');
    expect(shown()).toContain(
      'When you correct names or words that Pressay writes directly into a field during regular dictation, it can automatically add them to your dictionary.',
    );
    expect(shown()).not.toContain(all);

    await press(tab('Manually-added'));

    expect(shown()).toContain(
      'You can add your unique names and words to your personal dictionary yourself.',
    );
  });
});

describe('词典页行交互', () => {
  it('exposes pin, edit and delete actions to assistive technology', () => {
    const renderer = render([PRESSAY]);

    expect(rows(renderer.root)).toHaveLength(1);
    expect(
      (rows(renderer.root)[0].props.accessibilityActions as { label: string }[]).map(
        (action) => action.label,
      ),
    ).toEqual(['Pin', 'Edit', 'Delete']);
  });

  it('点按一行打开编辑弹窗：只有预填的词形、不显示误听形，词形没变保存时不写入', async () => {
    const renderer = render([LEARNED]);

    await press(rows(renderer.root)[0]);

    expect(dialog(renderer.root).props.visible).toBe(true);
    expect(texts(dialog(renderer.root))).toContain('Edit word');
    expect(texts(dialog(renderer.root)).join(' ')).not.toContain('何堪');
    expect(input(renderer.root).props.value).toBe(LEARNED.word);

    await press(dialogButton(renderer.root, 'Save'));

    expect(probes.dispatch).not.toHaveBeenCalled();
    expect(dialog(renderer.root).props.visible).toBe(false);
  });

  it('编辑后保存按原条目 id 写入', async () => {
    const renderer = render([PRESSAY]);

    await press(button(renderer.root, 'Edit'));
    act(() => input(renderer.root).props.onChangeText('Pressay AI'));
    await press(dialogButton(renderer.root, 'Save'));

    expect(probes.dispatch).toHaveBeenCalledWith({
      type: 'dictionary-save',
      id: PRESSAY.id,
      word: 'Pressay AI',
    });
  });

  it('删除只在左滑里，确认标题显示目标词形，确认后才删', async () => {
    const renderer = render([PRESSAY]);

    await press(button(renderer.root, 'Delete'));

    expect(probes.dispatch).not.toHaveBeenCalled();
    const [title, , actions] = probes.alert.mock.calls[0] as [
      string,
      string,
      { text: string; onPress?: () => void }[],
    ];

    expect(title).toBe('Delete “Pressay”?');

    await act(async () => actions.find((action) => action.text === 'Delete')?.onPress?.());

    expect(probes.dispatch).toHaveBeenCalledWith({ type: 'dictionary-delete', id: PRESSAY.id });
  });

  it('iOS 拼音键盘组词未上屏就点「添加单词」：存下的是敲入的字母，不带音节间的 U+2006 分隔（DF-334）', async () => {
    const renderer = render([]);

    await press(button(renderer.root, 'Add to Dictionary'));
    // Temporary text in the word group: "P res sa y", with U+2006 between syllables.
    act(() =>
      input(renderer.root).props.onChangeText(
        ['P', 're', 's', 'sa', 'y'].join(String.fromCharCode(0x2006)),
      ),
    );
    await press(dialogButton(renderer.root, 'Add word'));

    expect(probes.dispatch).toHaveBeenCalledWith({
      type: 'dictionary-save',
      id: undefined,
      word: 'Pressay',
    });
  });

  it.each([
    ['1234', 'Try another form'],
    ['Pressay', 'This term is already in your dictionary'],
  ])('词条 %s 被拒绝时保留提示并禁用提交，修改后恢复', async (value, message) => {
    const renderer = render([PRESSAY]);
    await press(button(renderer.root, 'Add to Dictionary'));
    const submit = () => dialogButton(renderer.root, 'Add word');
    act(() => input(renderer.root).props.onChangeText(value));
    await press(submit());
    expect(texts(dialog(renderer.root)).join(' ')).toContain(message);
    expect(submit().props.disabled).toBe(true);
    act(() => input(renderer.root).props.onSubmitEditing());
    expect(probes.dispatch).not.toHaveBeenCalled();
    act(() => input(renderer.root).props.onChangeText('MagicGourd'));
    expect(texts(dialog(renderer.root)).join(' ')).not.toContain(message);
    expect(submit().props.disabled).toBe(false);
    await press(submit());
    expect(probes.dispatch).toHaveBeenCalledWith({
      type: 'dictionary-save',
      id: undefined,
      word: 'MagicGourd',
    });
    act(() => renderer.unmount());
  });

  it('添加与编辑同一个弹窗：空白时「添加单词」不可点', async () => {
    const renderer = render([PRESSAY]);

    await press(button(renderer.root, 'Add to Dictionary'));

    expect(texts(dialog(renderer.root))).toContain('Add to Dictionary');
    expect(dialogButton(renderer.root, 'Add word').props.disabled).toBe(true);
    act(() => input(renderer.root).props.onChangeText('   '));

    expect(dialogButton(renderer.root, 'Add word').props.disabled).toBe(true);
    act(() => input(renderer.root).props.onChangeText('DeepFlywheel'));
    await press(dialogButton(renderer.root, 'Add word'));

    expect(probes.dispatch).toHaveBeenCalledWith({
      type: 'dictionary-save',
      id: undefined,
      word: 'DeepFlywheel',
    });
  });

  it('带输入框的弹窗照官方文字输入对话框：右上关闭钮，按钮行靠右是 ghost sm「取消」在左、primary sm 确认在右', async () => {
    const renderer = render([PRESSAY]);

    await press(button(renderer.root, 'Add to Dictionary'));
    const content = dialog(renderer.root);
    const actions = content
      .findAll((node) => node.type === Button)
      .map((node) => ({
        label: node.props.label as string,
        size: node.props.size as string | undefined,
        variant: node.props.variant as string | undefined,
      }));
    // Rendering order: "Cancel" on the left, confirm on the right; this is the default primary color of HeroUI without writing any variants.
    expect(actions).toEqual([
      { label: '取消', size: 'sm', variant: 'ghost' },
      { label: '添加单词', size: 'sm', variant: undefined },
    ]);
    const row = content.findAll((node) => node.type === Button)[0]!.parent!;

    expect(row.props.style).toMatchObject({ flexDirection: 'row', justifyContent: 'flex-end' });
    // The close button is located before the title (in the top-right corner row), and has the same meaning as "Cancel": only collapses, not written.
    const close = button(renderer.root, 'Close');
    const order = content.findAll(
      (node) =>
        node === close ||
        (String(node.type) === 'Text' && texts(node).includes('Add to Dictionary')),
    );

    expect(order[0]).toBe(close);
    act(() => input(renderer.root).props.onChangeText('DeepFlywheel'));
    await press(close);

    expect(dialog(renderer.root).props.visible).toBe(false);
    expect(probes.dispatch).not.toHaveBeenCalled();
  });

  it('页头照官方 Stack 页头：标题「词典」居中，搜索挂在右侧；搜索时整条页头换成搜索框', async () => {
    const renderer = render([PRESSAY]);
    const header = renderer.root.findAll((node) => node.type === PageHeader);

    expect(header).toHaveLength(1);
    expect(header[0]!.props.title).toBe('词典');
    expect(header[0]!.props.onBack).toBeUndefined();
    // Header not in scroll content: It remains at the top when the content scrolls.
    let ancestor = header[0]!.parent;
    while (ancestor) {
      expect(String(ancestor.type)).not.toBe('ScrollView');
      ancestor = ancestor.parent;
    }
    const search = header[0]!.findAll(
      (node) => String(node.type) === 'Pressable' && node.props.accessibilityLabel === 'Search',
    );

    expect(search).toHaveLength(1);

    await press(search[0]!);
    expect(
      renderer.root.findAll((node) => node.props.accessibilityLabel === 'Add to Dictionary'),
    ).toHaveLength(0);

    expect(renderer.root.findAll((node) => node.type === PageHeader)).toHaveLength(0);
    expect(
      renderer.root.findAll(
        (node) => String(node.type) === 'TextInput' && node.props.accessibilityRole === 'search',
      ),
    ).toHaveLength(1);
  });

  it('横滑拉开一行后，点任一行只合上它，不打开编辑', async () => {
    const renderer = render([PRESSAY, LEARNED]);
    const front = renderer.root.findAll((node) => String(node.type) === 'AnimatedView')[0]!;
    const pan = front.props.panConfig as PanConfig;
    expect(front.props.style[1]).toMatchObject({
      marginRight: { inputRange: [-246, 0], outputRange: [246, 0], extrapolate: 'clamp' },
    });

    act(() => {
      pan.onPanResponderGrant();
      pan.onPanResponderMove(null, { dx: -200, dy: 2 });
      pan.onPanResponderRelease(null, { dx: -200, vx: -1 });
    });
    await press(rows(renderer.root)[1]);

    expect(dialog(renderer.root).props.visible).toBe(false);

    await press(rows(renderer.root)[1]);

    expect(dialog(renderer.root).props.visible).toBe(true);
  });
});

it('sorts pins first, exposes usage and lets the user unpin', async () => {
  const root = render([PRESSAY, { ...LEARNED, pinned: true, frequencyUsed: 7 }]).root;
  expect(rows(root)[0]?.props.accessibilityLabel).toBe(LEARNED.word);
  await press(button(root, 'Unpin'));
  expect(probes.dispatch).toHaveBeenCalledWith({
    type: 'dictionary-pin',
    id: LEARNED.id,
    pinned: false,
  });
  await press(rows(root)[0]!);
  expect(texts(root)).toContain('Used 7 times');
});

it('normalizes search and keeps hidden selections through bulk confirmation', async () => {
  const root = render([PRESSAY, LEARNED]).root;
  await press(button(root, 'Select multiple'));
  await press(button(root, LEARNED.word));
  await press(button(root, 'Search'));
  const search = root.findAll(
    (node) => String(node.type) === 'TextInput' && node.props.accessibilityRole === 'search',
  )[0]!;
  act(() => search.props.onChangeText(' ＰＲＥ '));
  expect(texts(root)).toContain('1 selected outside these results');
  await press(button(root, 'Select all results'));
  await press(button(root, 'Delete 2'));
  expect(probes.dispatch).not.toHaveBeenCalled();
  const [title, , actions] = probes.alert.mock.calls[0] as [
    string,
    string,
    { style: string; onPress?: () => void }[],
  ];
  expect(title).toContain('2');
  act(() => actions.find((action) => action.style === 'destructive')?.onPress?.());
  expect(probes.dispatch).toHaveBeenCalledExactlyOnceWith({
    type: 'dictionary-delete-many',
    ownerId: 'account',
    ids: [PRESSAY.id, LEARNED.id],
  });
});
