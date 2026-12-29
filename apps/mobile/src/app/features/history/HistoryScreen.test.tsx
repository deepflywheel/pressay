import React from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { HistoryEntry } from '../../../domain/mobile-state';
import type { RecordingManifest } from '@pressay/local-storage';
import { DEFAULT_MY_PREFERENCES, type DisplayLocale, type MyPreferences } from '@pressay/contracts';
import { RadioList } from '../../../ui/primitives';
import { ApiError } from '../../../services/api-error';

const probes = vi.hoisted(() => ({
  captureRunOwnerStage: (): (() => boolean) => () => true,
  copyText: vi.fn(),
  confirmCopied: vi.fn(),
  deleteHistory: vi.fn(),
  saveRetried: vi.fn(),
  refine: vi.fn(),
  alert: vi.fn(),
  updatePreferences: vi.fn(),
  preferences: null as MyPreferences | null,
  history: [] as HistoryEntry[],
  recordings: [] as RecordingManifest[],
  authenticated: false,
  auth: { session: { accessToken: 'test-token' } },
  listRecordings: vi.fn(),
  appState: new Set<(next: string) => void>(),
  /** Record the status of the line when assembling the attached documents, in the order of call. */
  entryRecordingStates: [] as (string | null)[],
  recover: vi.fn(),
  removeRecording: vi.fn(),
  cleanup: vi.fn(),
  feedbackCapabilities: undefined as
    | { enabled: boolean; audio: boolean; maxAudioBytes: number }
    | undefined,
  submitFeedback: vi.fn(),
  probeFeedbackAudio: vi.fn(),
  showToast: vi.fn(),
  adjudicate: vi.fn(() => false),
  makeUuid: vi.fn(),
  spring: vi.fn(),
  speechFileEnabled: true,
}));

const platform = vi.hoisted(() => ({ harmony: false }));
vi.mock(import('../../../native/platform'), async (importOriginal) => ({
  ...(await importOriginal()),
  get IS_HARMONY() {
    return platform.harmony;
  },
}));
beforeEach(() => {
  platform.harmony = false;
});

vi.mock('react-native', async () => {
  const ReactModule = await import('react');
  const host = (name: string) =>
    ReactModule.forwardRef((props: Record<string, unknown>, ref) =>
      ReactModule.createElement(name, { ...props, ref }, props['children'] as React.ReactNode),
    );
  return {
    ActivityIndicator: host('ActivityIndicator'),
    Dimensions: { get: () => ({ width: 393, height: 852, fontScale: 1 }) },
    Image: host('Image'),
    Modal: host('Modal'),
    Pressable: host('Pressable'),
    SafeAreaView: host('SafeAreaView'),
    ScrollView: host('ScrollView'),
    Text: host('Text'),
    TextInput: host('TextInput'),
    View: host('View'),
    // Return to the foreground and reread the recording list: The test case is triggered by probes.appState.
    AppState: {
      currentState: 'active',
      addEventListener: (_type: string, listener: (next: string) => void) => {
        probes.appState.add(listener);
        return {
          remove: () => {
            probes.appState.delete(listener);
          },
        };
      },
    },
    Animated: {
      View: host('AnimatedView'),
      Value: class {
        setValue(): void {}
      },
      // Record the target displacement of each rebound: Use this information to determine the movement of the breakage.
      spring: (_value: unknown, config: { toValue: number }) => {
        probes.spring(config.toValue);
        return { start: () => undefined };
      },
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
vi.mock('../../../services/file-recovery', () => ({
  retranscribeRecording: probes.recover,
  removeRecording: probes.removeRecording,
  cleanupAbandonedRecordings: probes.cleanup,
}));
vi.mock('../../../ui/Toast', () => ({
  confirmCopied: probes.confirmCopied,
  showToast: probes.showToast,
  ToastHost: () => null,
}));
vi.mock('../../../services/uuid', () => ({ makeUuid: probes.makeUuid }));
// The assembly and delivery of the attached content are detailed in feedback.test.ts; here, we capture the call and assert which line and which option the form is submitted to.
vi.mock('./feedback', () => ({
  submitFeedback: probes.submitFeedback,
  probeFeedbackAudio: probes.probeFeedbackAudio,
  readFeedbackEnvironment: async (locale: string) => ({ locale }),
  buildFeedbackEntry: (
    row: { id: string; text: string; recording?: { state: string } },
    stored: unknown,
  ) => {
    probes.entryRecordingStates.push(row.recording?.state ?? null);
    return { id: row.id, text: row.text, hasHistoryRow: stored !== null };
  },
}));
vi.mock('../../../native/mobile-runtime', () => ({
  mobileRuntime: { copyText: probes.copyText },
  mobileRecordings: { list: probes.listRecordings },
}));
vi.mock('../../AppProvider', () => ({
  useApp: () => ({
    state: {
      account: probes.preferences ? { preferences: probes.preferences } : null,
      history: probes.history,
      auth: probes.authenticated ? probes.auth : null,
    },
    stats: {
      speechFileCapabilities: { enabled: probes.speechFileEnabled },
      ...(probes.feedbackCapabilities ? { feedbackCapabilities: probes.feedbackCapabilities } : {}),
    },
    captureRunOwnerStage: probes.captureRunOwnerStage,
    adjudicateSessionError: probes.adjudicate,
    updatePreferences: probes.updatePreferences,
    deleteHistory: probes.deleteHistory,
    saveRetriedHistory: probes.saveRetried,
    refineRecoveredText: probes.refine,
  }),
}));

import { LocaleProvider } from '../../../ui/i18n';
import { HistoryScreen } from './HistoryScreen';

const NOW = new Date().toISOString();
const DICTATION: HistoryEntry = {
  id: 'run-dictation',
  status: 'inserted',
  text: '明天下午三点开会',
  mode: 'dictation',
  appName: null,
  detectedLanguage: 'zh',
  durationMs: 2_000,
  wordCount: 8,
  createdAt: NOW,
};
const COMMAND: HistoryEntry = {
  id: 'run-command',
  status: 'inserted',
  text: 'Meeting at 3 pm tomorrow',
  mode: 'command',
  command: { original: '明天下午三点开会', instruction: '翻译成英文' },
  appName: null,
  detectedLanguage: null,
  durationMs: 1_500,
  wordCount: 5,
  createdAt: NOW,
};
const LEGACY: HistoryEntry = {
  id: 'run-legacy',
  status: 'inserted',
  text: '旧记录没有模式',
  appName: null,
  detectedLanguage: 'zh',
  durationMs: 1_000,
  wordCount: 7,
  createdAt: NOW,
};

interface PanConfig {
  onPanResponderGrant(): void;
  onPanResponderMove(event: unknown, gesture: { dx: number; dy: number }): void;
  onPanResponderRelease(event: unknown, gesture: { dx: number; vx: number }): void;
}

function render(history: HistoryEntry[], locale: DisplayLocale = 'en-US'): ReactTestRenderer {
  probes.history = history;
  let renderer!: ReactTestRenderer;
  act(() => {
    renderer = create(
      <LocaleProvider locale={locale}>
        <HistoryScreen />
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

function labelsOf(row: ReactTestInstance): string[] {
  return (row.props.accessibilityActions as { label: string }[]).map((action) => action.label);
}

function button(root: ReactTestInstance, label: string, nth = 0): ReactTestInstance {
  const found = root.findAll(
    (node) => String(node.type) === 'Pressable' && node.props.accessibilityLabel === label,
  );
  if (!found[nth]) throw new Error(`找不到按钮：${label}`);
  return found[nth];
}

/** The page-style panel is the HeroUI BottomSheet (a proxy that adopts the same name as the host, with its open and closed states located at `isOpen`). */
function sheet(root: ReactTestInstance, title: string): ReactTestInstance {
  const found = root
    .findAll((node) => String(node.type) === 'BottomSheet')
    .find((panel) => texts(panel).includes(title));
  if (!found) throw new Error(`找不到面板：${title}`);
  return found;
}

/** Button in the left-sliding tray, arranged in the order given, with text and HeroUI variants (the `variant` remains on the component node, not falling to the host). */
function tray(root: ReactTestInstance): { label: string; variant: string; width: number }[] {
  return root
    .findAll(
      (node) =>
        typeof node.type !== 'string' &&
        typeof node.props.variant === 'string' &&
        typeof node.props.accessibilityLabel === 'string' &&
        (node.props.style as { height?: number } | undefined)?.height === 46,
    )
    .map((node) => ({
      label: node.props.accessibilityLabel as string,
      variant: node.props.variant as string,
      width: (node.props.style as { width: number }).width,
    }));
}

/** A full-page "More" menu (located in the bottom panel of HeroUI `Menu`), controlled by the current line. */
function openMenu(root: ReactTestInstance): ReactTestInstance {
  const menus = root.findAll((node) => String(node.type) === 'Menu');
  if (menus.length !== 1) throw new Error(`应当只有一份菜单，实际 ${menus.length}`);
  return menus[0]!;
}

/** Menu content container: Bottom panel displayed (`presentation="bottom-sheet"`). */
function menuContent(root: ReactTestInstance): ReactTestInstance {
  return openMenu(root).findAll(
    (node) => String(node.type) === 'View' && node.props.presentation === 'bottom-sheet',
  )[0]!;
}

/** Items in the "More" menu: copy text, preceding icon, and whether it is disabled, arranged in order. */
function menuItems(root: ReactTestInstance): { label: string; icon: string; disabled: boolean }[] {
  return menuContent(root)
    .findAll(
      (node) =>
        String(node.type) === 'Pressable' &&
        typeof node.props.accessibilityLabel === 'string' &&
        node.props.accessibilityRole === 'button',
    )
    .map((item) => ({
      label: item.props.accessibilityLabel as string,
      icon: (item.children[0] as ReactTestInstance).props.name as string,
      disabled: item.props.disabled === true,
    }));
}

async function press(target: ReactTestInstance): Promise<void> {
  await act(async () => {
    target.props.onPress();
    await Promise.resolve();
  });
}

beforeEach(() => {
  probes.authenticated = false;
  probes.recordings = [];
  probes.listRecordings.mockImplementation(async () => probes.recordings);
  probes.removeRecording.mockResolvedValue(undefined);
  probes.cleanup.mockResolvedValue(undefined);
  probes.copyText.mockResolvedValue(undefined);
  probes.preferences = null;
  probes.updatePreferences.mockResolvedValue(undefined);
  probes.saveRetried.mockResolvedValue(undefined);
  probes.refine.mockResolvedValue({ text: '整理后的成稿。', wordCount: 6, detectedLanguage: 'zh' });
  probes.feedbackCapabilities = undefined;
  probes.speechFileEnabled = true;
  probes.probeFeedbackAudio.mockResolvedValue(null);
  probes.adjudicate.mockReturnValue(false);
  let serial = 0;
  probes.makeUuid.mockImplementation(
    () => `00000000-0000-4000-8000-${String(++serial).padStart(12, '0')}`,
  );
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('历史页行交互', () => {
  it('labels HarmonyOS results separately from copied text and command inputs', async () => {
    platform.harmony = true;
    const renderer = render([DICTATION, COMMAND]);
    expect(texts(renderer.root).filter((text) => text === 'AI-generated')).toHaveLength(2);
    await press(rows(renderer.root)[0]);
    expect(probes.copyText).toHaveBeenCalledWith(DICTATION.text);
    await press(rows(renderer.root)[1]);
    const detail = texts(sheet(renderer.root, 'Details'));
    expect(detail.filter((text) => text === 'AI-generated')).toHaveLength(1);
    expect(detail[detail.indexOf('AI-generated') + 1]).toBe(COMMAND.text);
  });

  it('按页显示历史，可以继续加载更早的记录', async () => {
    const history = Array.from({ length: 101 }, (_, index) => ({
      ...DICTATION,
      id: `row-${index}`,
      text: `存量记录-${index}`,
      createdAt: new Date(Date.parse(NOW) - index * 1_000).toISOString(),
    }));
    const renderer = render(history);

    expect(rows(renderer.root)).toHaveLength(100);
    expect(texts(renderer.root)).not.toContain('存量记录-100');

    await press(button(renderer.root, 'Load earlier records'));

    expect(rows(renderer.root)).toHaveLength(101);
    expect(texts(renderer.root)).toContain('存量记录-100');
  });

  it.each([
    ['en-US', 'Keep history', 'Don’t keep'],
    ['zh-CN', '保存历史', '不保存'],
    ['zh-TW', '保存歷史紀錄', '不保存'],
  ] as const)('历史保存设置统一用 keep / 保存：%s', (locale, title, none) => {
    const renderer = render([], locale);

    expect(texts(renderer.root)).toContain(title);
    expect(texts(renderer.root).join(' ')).not.toMatch(/保留|retention/iu);
    const picker = renderer.root.findByType(RadioList);

    expect(picker.props.options.at(-1).label).toBe(none);
    act(() => renderer.unmount());
  });

  it('保留选项从长到短，未设置默认永远，缩短仍先确认', async () => {
    const renderer = render([DICTATION]);
    const picker = renderer.root.findByType(RadioList);

    expect(picker.props.options.map((option: { value: string }) => option.value)).toEqual([
      'forever',
      '30d',
      '7d',
      '1d',
      'none',
    ]);
    expect(picker.props.value).toBe('forever');

    await act(async () => {
      picker.props.onChange('30d');
    });

    expect(probes.updatePreferences).not.toHaveBeenCalled();
    expect(probes.alert).toHaveBeenCalledOnce();
    expect(probes.alert.mock.calls[0][0]).toBe('Keep history for less time?');
    expect(probes.alert.mock.calls[0][1]).not.toMatch(/retention/iu);
    const actions = probes.alert.mock.calls[0][2] as { style: string; onPress?: () => void }[];
    await act(async () => {
      actions.find((action) => action.style === 'destructive')!.onPress!();
    });

    expect(probes.updatePreferences).toHaveBeenCalledWith({ historyRetention: '30d' });
    act(() => renderer.unmount());
  });

  it.each([
    [
      'en-US',
      'Stop keeping history?',
      'All recordings and text',
      'New entries will no longer be saved.',
      'Delete and turn off',
    ],
    ['zh-CN', '不再保存历史？', '录音和文字将立即永久删除', '不会保存新记录', '删除并关闭'],
    ['zh-TW', '不再保存歷史紀錄？', '錄音和文字將立即永久刪除', '不會再保存新紀錄', '刪除並關閉'],
  ] as const)(
    '已有记录时关闭保存需说明同时清理本机录音与文字 %s',
    async (locale, title, deletion, future, confirm) => {
      const renderer = render([DICTATION], locale);
      const picker = renderer.root.findByType(RadioList);
      act(() => picker.props.onChange('none'));
      expect(probes.updatePreferences).not.toHaveBeenCalled();
      const [heading, body, actions] = probes.alert.mock.calls[0] as [
        string,
        string,
        { style: string; text: string; onPress?(): void }[],
      ];
      expect(heading).toBe(title);
      expect(body).toContain(deletion);
      expect(body).toContain(future);
      const action = actions.find((item) => item.style === 'destructive')!;
      expect(action.text).toBe(confirm);
      await act(async () => action.onPress!());
      expect(probes.updatePreferences).toHaveBeenCalledWith({ historyRetention: 'none' });
      act(() => renderer.unmount());
    },
  );

  it('已设置的保留值原样显示，延长到永远不弹删除确认', async () => {
    probes.preferences = { ...DEFAULT_MY_PREFERENCES, historyRetention: '7d' };
    const renderer = render([DICTATION]);
    const picker = renderer.root.findByType(RadioList);

    expect(picker.props.value).toBe('7d');

    await act(async () => {
      picker.props.onChange('forever');
    });

    expect(probes.alert).not.toHaveBeenCalled();
    expect(probes.updatePreferences).toHaveBeenCalledWith({ historyRetention: 'forever' });
    act(() => renderer.unmount());
  });

  it('口述行点按即复制正文，回执只交给「已复制」提示，行内不另标', async () => {
    const renderer = render([DICTATION]);

    await press(rows(renderer.root)[0]);

    expect(probes.copyText).toHaveBeenCalledWith(DICTATION.text);
    expect(probes.confirmCopied).toHaveBeenCalledTimes(1);
    expect(texts(renderer.root)).not.toContain('Copied');
  });

  it('缺模式的旧记录按口述行处理', async () => {
    const renderer = render([LEGACY]);

    expect(labelsOf(rows(renderer.root)[0])).toEqual(['Copy', 'Feedback', 'More']);

    await press(rows(renderer.root)[0]);

    expect(probes.copyText).toHaveBeenCalledWith(LEGACY.text);
  });

  it('能力缺席时左滑仍有反馈：口述是复制，指令是复制结果；删除不在左滑里', () => {
    const renderer = render([DICTATION, COMMAND]);
    const [dictation, command] = rows(renderer.root);

    expect(labelsOf(dictation)).toEqual(['Copy', 'Feedback', 'More']);
    expect(labelsOf(command)).toEqual(['Copy result', 'Feedback', 'More']);
    // The buttons in the left-sliding tray and the screen-reading actions are in the same group, with consistent order; copying is the primary action, while more actions are tertiary.
    expect(tray(renderer.root).map(({ label, variant }) => [label, variant])).toEqual([
      ['Copy', 'primary'],
      ['Feedback', 'tertiary'],
      ['More', 'tertiary'],
      ['Copy result', 'primary'],
      ['Feedback', 'tertiary'],
      ['More', 'tertiary'],
    ]);
    expect(tray(renderer.root).some((action) => /Delete|Play/u.test(action.label))).toBe(false);
    // In-line no pattern: The pattern name only appears in the page header filter.
    for (const row of rows(renderer.root)) {
      expect(texts(row)).not.toContain('Dictation');
      expect(texts(row)).not.toContain('Command');
    }
  });

  it('左滑三枚：复制 primary、反馈（旗帜）与更多 tertiary，单枚宽度不变；读屏动作同组同序', () => {
    probes.feedbackCapabilities = { enabled: true, audio: true, maxAudioBytes: 1_000_000 };
    const renderer = render([DICTATION, COMMAND]);
    const [dictation, command] = rows(renderer.root);

    expect(labelsOf(dictation)).toEqual(['Copy', 'Feedback', 'More']);
    expect(labelsOf(command)).toEqual(['Copy result', 'Feedback', 'More']);
    expect(tray(renderer.root)).toEqual([
      { label: 'Copy', variant: 'primary', width: 76 },
      { label: 'Feedback', variant: 'tertiary', width: 76 },
      { label: 'More', variant: 'tertiary', width: 76 },
      { label: 'Copy result', variant: 'primary', width: 76 },
      { label: 'Feedback', variant: 'tertiary', width: 76 },
      { label: 'More', variant: 'tertiary', width: 76 },
    ]);
    const icons = renderer.root
      .findAll(
        (node) =>
          String(node.type) === 'Icon' &&
          node.props.size === 18 &&
          node.props.name !== 'chevron-right',
      )
      .map((node) => node.props.name);

    expect(icons).toEqual(['copy', 'flag', 'more', 'copy', 'flag', 'more']);
    // Completed line: The only accessible action is the left swipe.
    expect(
      (dictation!.props.accessibilityActions as { name: string }[]).map((action) => action.name),
    ).toEqual(['copy', 'feedback', 'more']);
  });

  it('filters translation separately, keeps unknown legacy modes in All and offers to clear empty filters', async () => {
    // The recording of the notes is also kept outside the oral field, under the inputMode (storage history line).
    const TRANSLATION: HistoryEntry = {
      ...DICTATION,
      id: 'run-translation',
      text: 'See you at three tomorrow',
      inputMode: 'translation',
    };
    const renderer = render([DICTATION, TRANSLATION, COMMAND, LEGACY]);
    const tab = (label: string) =>
      renderer.root.findAll(
        (node) =>
          String(node.type) === 'Pressable' &&
          node.props.accessibilityRole === 'tab' &&
          node.props.accessibilityLabel === label,
      )[0];
    const rowTexts = () => rows(renderer.root).flatMap((row) => texts(row));

    // Same group, same order as desktop history.
    expect(
      renderer.root
        .findAll(
          (node) => String(node.type) === 'Pressable' && node.props.accessibilityRole === 'tab',
        )
        .map((node) => node.props.accessibilityLabel),
    ).toEqual(['All', 'Dictation', 'Translation', 'Command']);
    expect(rows(renderer.root)).toHaveLength(4);

    await press(tab('Dictation'));

    expect(rowTexts()).toContain(DICTATION.text);
    expect(rowTexts()).not.toContain(LEGACY.text);
    expect(rowTexts()).not.toContain(TRANSLATION.text);
    expect(rows(renderer.root)).toHaveLength(1);

    await press(tab('Translation'));

    expect(rows(renderer.root)).toHaveLength(1);
    expect(rowTexts()).toContain(TRANSLATION.text);

    await press(tab('Command'));

    expect(rows(renderer.root)).toHaveLength(1);
    expect(rowTexts()).toContain(COMMAND.text);

    // With test case enabled, only oral records are retained: no records are stored in this mode.
    probes.history = [DICTATION];
    act(() =>
      renderer.update(
        <LocaleProvider locale="en-US">
          <HistoryScreen />
        </LocaleProvider>,
      ),
    );

    expect(rows(renderer.root)).toHaveLength(0);
    expect(texts(renderer.root)).toEqual(
      expect.arrayContaining([
        'No results in this mode yet',
        'Switch to All to see your other results.',
      ]),
    );
    await press(button(renderer.root, 'Show all'));
    expect(rows(renderer.root)).toHaveLength(1);
    expect(rowTexts()).toContain(DICTATION.text);
  });

  it('「删除记录」只在「更多」菜单里，先二次确认，确认后才删', async () => {
    const renderer = render([DICTATION]);

    await press(button(renderer.root, 'More'));
    await press(button(renderer.root, 'Delete entry'));

    expect(probes.deleteHistory).not.toHaveBeenCalled();
    const [, , actions] = probes.alert.mock.calls[0] as [
      string,
      string,
      { text: string; onPress?: () => void }[],
    ];
    await act(async () => actions.find((action) => action.text === 'Delete')?.onPress?.());

    expect(probes.deleteHistory).toHaveBeenCalledWith(DICTATION.id);
  });

  it('指令行点按与右侧详情图标都打开「原文 / 指令 / 结果」三段详情，不复制', async () => {
    const renderer = render([COMMAND]);

    await press(rows(renderer.root)[0]);

    expect(probes.copyText).not.toHaveBeenCalled();
    expect(sheet(renderer.root, 'Details').props.isOpen).toBe(true);
    expect(sheet(renderer.root, 'Details').props.detents).toEqual(['auto']);
    expect(
      sheet(renderer.root, 'Details').findAll((node) => node.props.accessible === false).length,
    ).toBeGreaterThan(0);
    expect(texts(sheet(renderer.root, 'Details'))).toEqual(
      expect.arrayContaining([
        'Original',
        COMMAND.command?.original,
        'Command',
        COMMAND.command?.instruction,
        'Result',
        COMMAND.text,
      ]),
    );

    const sections = texts(sheet(renderer.root, 'Details'));
    expect(sections.indexOf('Original')).toBeLessThan(sections.indexOf('Command'));
    expect(sections.indexOf('Command')).toBeLessThan(sections.indexOf('Result'));
    await press(button(renderer.root, 'Copy command'));

    expect(probes.copyText).toHaveBeenCalledWith(COMMAND.command?.instruction);
  });

  it('长指令详情保留与原生面板手势协调的滚动区域', async () => {
    const renderer = render([{ ...COMMAND, text: '第一段内容。\n'.repeat(80) }]);
    await press(rows(renderer.root)[0]);
    expect(sheet(renderer.root, 'Details').props.scrollableRef).toBeDefined();
    act(() => renderer.unmount());
  });

  it('「更多」是 HeroUI 底部菜单（bottom-sheet），指令行含详情与删除记录；选中一项先收起菜单再执行，删除仍走二次确认', async () => {
    const renderer = render([COMMAND]);
    const menu = () => openMenu(renderer.root);
    const item = (label: string) =>
      menuContent(renderer.root).findAll(
        (node) => String(node.type) === 'Pressable' && node.props.accessibilityLabel === label,
      )[0]!;

    expect(menu().props.isOpen).toBe(false);

    await press(button(renderer.root, 'More'));

    expect(menu().props.isOpen).toBe(true);
    expect(texts(menuContent(renderer.root))).toEqual(['Details', 'Delete entry']);
    // The panel container should not combine menu items into a screen reader accessible element, otherwise screen reader users will not be able to click "Details" or "Delete".
    expect(menu().findAll((node) => node.props.accessible === false).length).toBeGreaterThan(0);
    expect(menu().findAll((node) => node.props.accessible === true)).toHaveLength(0);

    await press(item('Details'));

    expect(menu().props.isOpen).toBe(false);
    expect(sheet(renderer.root, 'Details').props.isOpen).toBe(true);

    await press(button(renderer.root, 'More'));
    await act(async () => {
      item('Delete entry').props.onPress();
      expect(probes.alert).not.toHaveBeenCalled();
    });

    expect(menu().props.isOpen).toBe(false);
    expect(probes.deleteHistory).not.toHaveBeenCalled();
    expect(probes.alert).toHaveBeenCalledTimes(1);
  });

  it('点「更多」这一行保持拉开；菜单是底部面板并带半透明全屏遮罩，点遮罩关闭后行仍拉开，之后点任一行才合上', async () => {
    const renderer = render([DICTATION, LEGACY]);
    const swipeRows = () =>
      renderer.root.findAll(
        (node) => typeof node.type === 'function' && node.type.name === 'SwipeRow',
      );
    const pan = renderer.root.findAll((node) => String(node.type) === 'AnimatedView')[0].props
      .panConfig as PanConfig;
    act(() => {
      pan.onPanResponderGrant();
      pan.onPanResponderMove(null, { dx: -200, dy: 2 });
      pan.onPanResponderRelease(null, { dx: -200, vx: -1 });
    });

    expect(swipeRows().map((row) => row.props.open)).toEqual([true, false]);

    await press(button(renderer.root, 'More', 0));
    // Without retracting, the left-slide action still occurs.
    expect(swipeRows().map((row) => row.props.open)).toEqual([true, false]);
    expect(
      tray(renderer.root)
        .slice(0, 3)
        .map((action) => action.label),
    ).toEqual(['Copy', 'Feedback', 'More']);
    const opened = openMenu(renderer.root);

    expect(opened.props.isOpen).toBe(true);
    // Bottom panel display, not floating menu: entire page, no buttons with anchors in the menu structure.
    expect(
      opened
        .findAll(
          (node) => String(node.type) === 'View' && typeof node.props.presentation === 'string',
        )
        .map((node) => node.props.presentation),
    ).toEqual(['bottom-sheet']);
    expect(
      opened.findAll(
        (node) => String(node.type) === 'Pressable' && node.props.accessibilityLabel === 'More',
      ),
    ).toHaveLength(0);
    expect(menuItems(renderer.root).map((item) => item.label)).toEqual(['Delete entry']);
    // The mask of the native menu follows the theme backdrop; the native close-backup only retracts the menu.
    expect(menuContent(renderer.root).props.dimColor).toBe('theme:backdrop');
    expect(menuContent(renderer.root).props.dimOpacity).toBe(1);
    await act(async () => {
      opened.props.onOpenChange(false);
    });

    expect(openMenu(renderer.root).props.isOpen).toBe(false);
    expect(swipeRows().map((row) => row.props.open)).toEqual([true, false]);
    expect(probes.alert).not.toHaveBeenCalled();

    // Copy and close, behavior unchanged.
    await press(button(renderer.root, 'Copy', 0));

    expect(probes.copyText).toHaveBeenCalledWith(DICTATION.text);
    expect(swipeRows().map((row) => row.props.open)).toEqual([false, false]);
  });

  it('反馈录音能力稍后到达不改变已展开宽度', async () => {
    const renderer = render([DICTATION]);
    const pan = renderer.root.findAll((node) => String(node.type) === 'AnimatedView')[0].props
      .panConfig as PanConfig;
    act(() => {
      pan.onPanResponderGrant();
      pan.onPanResponderMove(null, { dx: -200, dy: 2 });
      pan.onPanResponderRelease(null, { dx: -200, vx: -1 });
    });

    expect(probes.spring).toHaveBeenLastCalledWith(-246);

    probes.feedbackCapabilities = { enabled: true, audio: true, maxAudioBytes: 1_000_000 };
    act(() =>
      renderer.update(
        <LocaleProvider locale="en-US">
          <HistoryScreen />
        </LocaleProvider>,
      ),
    );

    expect(labelsOf(rows(renderer.root)[0])).toEqual(['Copy', 'Feedback', 'More']);
    expect(probes.spring).toHaveBeenLastCalledWith(-246);

    // Rows that are not pulled open will not be pulled open due to changes in the number of actions.
    probes.spring.mockClear();
    const closed = render([LEGACY]);
    probes.feedbackCapabilities = undefined;
    act(() =>
      closed.update(
        <LocaleProvider locale="en-US">
          <HistoryScreen />
        </LocaleProvider>,
      ),
    );

    expect(probes.spring.mock.calls.every(([toValue]) => toValue === 0)).toBe(true);
  });

  it('读屏用户经行上的「更多」无障碍动作打开同一份底部菜单（行未拉开）', async () => {
    const renderer = render([DICTATION, COMMAND]);
    await act(async () => {
      rows(renderer.root)[1]!.props.onAccessibilityAction({ nativeEvent: { actionName: 'more' } });
    });

    expect(openMenu(renderer.root).props.isOpen).toBe(true);
    expect(menuItems(renderer.root).map((item) => item.label)).toEqual(['Details', 'Delete entry']);
    expect(
      renderer.root
        .findAll((node) => typeof node.type === 'function' && node.type.name === 'SwipeRow')
        .map((row) => row.props.open),
    ).toEqual([false, false]);
  });

  it('菜单与面板照官方不设「取消」：读屏的退出手势与点遮罩同义，只收起不执行', async () => {
    const renderer = render([COMMAND]);
    const menu = () => openMenu(renderer.root);
    /** Reader-exit gesture handler: The layer that has onAccessibilityEscape enabled and is not flattened by the renderer. */
    const escapes = (root: ReactTestInstance) =>
      root.findAll(
        (node) =>
          String(node.type) === 'View' &&
          typeof node.props.onAccessibilityEscape === 'function' &&
          node.props.collapsable === false,
      );

    await press(button(renderer.root, 'More'));

    expect(menu().props.isOpen).toBe(true);
    expect(texts(menuContent(renderer.root))).not.toContain('Cancel');
    expect(
      menu().findAll(
        (node) => String(node.type) === 'Pressable' && node.props.accessibilityLabel === 'Cancel',
      ),
    ).toHaveLength(0);
    // Each item in the menu is enclosed within the exit layer: when the focus is on any item, it can be found at any level of the view hierarchy.
    const menuEscape = escapes(menu());

    expect(menuEscape).toHaveLength(1);
    expect(texts(menuEscape[0]!)).toEqual(expect.arrayContaining(['Details', 'Delete entry']));
    // It is not a screen reader element, does not consolidate menu items.
    expect(menuEscape[0]!.props.accessible).toBeUndefined();
    act(() => menuEscape[0]!.props.onAccessibilityEscape());

    expect(menu().props.isOpen).toBe(false);
    expect(probes.alert).not.toHaveBeenCalled();
    expect(sheet(renderer.root, 'Details').props.isOpen).toBe(false);

    // The page-style panel also responds to the exit gesture: both the panel header and the main content are located in the exit layer.
    await press(button(renderer.root, 'Details'));
    const details = sheet(renderer.root, 'Details');

    expect(details.props.isOpen).toBe(true);
    const sheetEscapes = escapes(details);

    expect(sheetEscapes.length).toBeGreaterThan(0);
    expect(sheetEscapes.flatMap(texts)).toEqual(expect.arrayContaining(['Details', 'Result']));
    await act(async () => {
      sheetEscapes[0]!.props.onAccessibilityEscape();
    });

    expect(sheet(renderer.root, 'Details').props.isOpen).toBe(false);
  });

  it('没有原文与指令的指令记录如实说明缺失，只给结果', async () => {
    const renderer = render([{ ...COMMAND, command: undefined }]);

    await press(button(renderer.root, 'Details'));
    const content = texts(sheet(renderer.root, 'Details'));

    expect(content).toContain('This older entry has no saved original or command.');
    expect(content).not.toContain('Original');
    expect(content).toContain(COMMAND.text);
  });

  it('横滑拉开一行后，点任一行只合上它，不复制', async () => {
    const renderer = render([DICTATION, LEGACY]);
    const pan = renderer.root.findAll((node) => String(node.type) === 'AnimatedView')[0].props
      .panConfig as PanConfig;

    act(() => {
      pan.onPanResponderGrant();
      pan.onPanResponderMove(null, { dx: -200, dy: 2 });
      pan.onPanResponderRelease(null, { dx: -200, vx: -1 });
    });
    await press(rows(renderer.root)[1]);

    expect(probes.copyText).not.toHaveBeenCalled();

    await press(rows(renderer.root)[1]);

    expect(probes.copyText).toHaveBeenCalledWith(LEGACY.text);
  });
});

describe('录音历史操作', () => {
  const recording: RecordingManifest = {
    version: 1,
    id: '11111111-1111-4111-8111-111111111111',
    createdAt: NOW,
    mode: 'dictation',
    state: 'incomplete',
    sampleCount: 16000,
  };
  async function renderRecordings(history: HistoryEntry[] = []) {
    probes.authenticated = true;
    probes.recordings = [{ ...recording }];
    const renderer = render(history);
    await act(async () => {
      await Promise.resolve();
    });
    return renderer;
  }
  const menu = openMenu;
  const labelled = (root: ReactTestInstance, label: string) =>
    root.findAll(
      (node) => String(node.type) === 'Pressable' && node.props.accessibilityLabel === label,
    );
  const spinnersIn = (node: ReactTestInstance) =>
    node.findAll((child) => typeof child.type === 'function' && child.type.name === 'Spinner');
  const closeMenu = async (root: ReactTestInstance) => {
    await act(async () => {
      menu(root).props.onOpenChange(false);
    });
  };

  it('仅删除同时存在正文和本机录音的记录时说明会删除两者', async () => {
    const renderer = await renderRecordings([{ ...DICTATION, recordingId: recording.id }]);
    await press(button(renderer.root, 'More'));
    await press(button(renderer.root, 'Delete entry'));
    expect(probes.alert.mock.calls[0]![1]).toContain('This entry and its recording');
    expect(probes.deleteHistory).not.toHaveBeenCalled();
    expect(probes.removeRecording).not.toHaveBeenCalled();
    act(() => renderer.unmount());
  });

  it('没有文字的录音行：行内常显「重试」，左滑不提供复制，「更多」只有删除记录；点按不播放也不复制', async () => {
    const renderer = await renderRecordings();

    expect(labelsOf(rows(renderer.root)[0])).toEqual(['Feedback', 'More', 'Retry']);
    expect(tray(renderer.root).map(({ label, variant }) => [label, variant])).toEqual([
      ['Feedback', 'tertiary'],
      ['More', 'tertiary'],
    ]);
    expect(texts(rows(renderer.root)[0]!)).toContain('Transcription isn’t finished yet.');
    expect(labelled(rows(renderer.root)[0]!, 'Retry')).toHaveLength(1);
    // Time, transcription status and retry are three distinct columns.
    const retryButton = labelled(rows(renderer.root)[0]!, 'Retry')[0]!;
    const line = rows(renderer.root)[0]!.findAll(
      (node) =>
        String(node.type) === 'View' &&
        (node.props.style as { flexDirection?: string; paddingHorizontal?: number } | undefined)
          ?.flexDirection === 'row' &&
        (node.props.style as { paddingHorizontal?: number }).paddingHorizontal === 16,
    )[0]!;
    const [timestamp, body, action] = line.children as ReactTestInstance[];

    expect(texts(body!)).toContain('Transcription isn’t finished yet.');
    expect(body!.findAll((node) => node === retryButton)).toHaveLength(0);
    expect(action!.findAll((node) => node === retryButton)).toHaveLength(1);
    expect(line.children).toHaveLength(3);
    // State description should use a lighter color, and the text body should use a brighter color.
    const status = body!.findAll(
      (node) =>
        String(node.type) === 'Text' &&
        (node.props.children as unknown) === 'Transcription isn’t finished yet.',
    )[0]!;
    const time = timestamp!.findAll((node) => String(node.type) === 'Text')[0]!;
    expect(time.props.children).toMatch(/^\d{2}:\d{2}$/u);

    expect((status.props.style as { color: string }).color).toBe(
      (time.props.style as { color: string }).color,
    );
    expect(labelled(renderer.root, 'Retry')[0]!.props.disabled).toBe(false);

    await press(rows(renderer.root)[0]);

    expect(probes.copyText).not.toHaveBeenCalled();
    expect(menu(renderer.root).props.isOpen).toBe(false);

    await press(button(renderer.root, 'More'));

    expect(menuItems(renderer.root)).toEqual([
      { label: 'Delete entry', icon: 'trash', disabled: false },
    ]);
    act(() => renderer.unmount());
  });

  it.each([
    ['已取消', { cancelled: true }, 'Transcription cancelled.'],
    ['音频无声', { state: 'recovered', noSpeech: true }, 'Audio is silent.'],
    // Clearly no word is preferred over a cancellation mark.
    [
      '既无声又带取消标记',
      { state: 'recovered', noSpeech: true, cancelled: true },
      'Audio is silent.',
    ],
    ['转录未完成', { state: 'incomplete' }, 'Transcription isn’t finished yet.'],
    [
      'noSpeech 为 false 且未取消',
      { noSpeech: false, cancelled: false },
      'Transcription isn’t finished yet.',
    ],
  ] as const)(
    '%s的录音行：状态说明各说各的，同样常显「重试」，左滑是反馈与更多，均为 tertiary',
    async (_name, patch, status) => {
      probes.feedbackCapabilities = { enabled: true, audio: true, maxAudioBytes: 1_000_000 };
      probes.authenticated = true;
      probes.recordings = [{ ...recording, ...patch }];
      const renderer = render([]);
      await act(async () => {
        await Promise.resolve();
      });

      expect(labelsOf(rows(renderer.root)[0])).toEqual(['Feedback', 'More', 'Retry']);
      const statuses = [
        'Audio is silent.',
        'Transcription cancelled.',
        'Transcription isn’t finished yet.',
      ];

      expect(texts(rows(renderer.root)[0]!).filter((text) => statuses.includes(text))).toEqual([
        status,
      ]);
      // The old generalization prompt is no longer present.
      expect(texts(renderer.root).join(' ')).not.toMatch(/Recording saved|No audio detected/u);
      expect(tray(renderer.root).map(({ label, variant }) => [label, variant])).toEqual([
        ['Feedback', 'tertiary'],
        ['More', 'tertiary'],
      ]);
      expect(labelled(rows(renderer.root)[0]!, 'Retry')).toHaveLength(1);

      await press(button(renderer.root, 'More'));

      expect(menuItems(renderer.root).map((item) => item.label)).toEqual(['Delete entry']);
      act(() => renderer.unmount());
    },
  );

  it('历史页不提供播放录音：行内、左滑、无障碍动作与「更多」菜单里都没有', async () => {
    const renderer = await renderRecordings([
      { ...DICTATION, recordingId: recording.id, asrComplete: true },
    ]);
    const row = rows(renderer.root)[0]!;

    expect(labelsOf(row)).toEqual(['Copy', 'Feedback', 'More']);
    expect(labelled(renderer.root, 'Play recording')).toHaveLength(0);
    // The completed lines contain no buttons (nor details icons in the spoken lines).
    expect(row.findAll((node) => String(node.type) === 'Pressable' && node !== row)).toHaveLength(
      0,
    );

    await press(button(renderer.root, 'More'));

    expect(menuItems(renderer.root)).toEqual([
      { label: 'Retry transcription', icon: 'history', disabled: false },
      { label: 'Delete entry', icon: 'trash', disabled: false },
    ]);
    expect(labelled(renderer.root, 'Play recording')).toHaveLength(0);
    act(() => renderer.unmount());
  });

  it('翻译记录不提供「重试转录」：正文是译文，重新识别会把它换成识别原文', async () => {
    const renderer = await renderRecordings([
      { ...DICTATION, inputMode: 'translation', recordingId: recording.id, asrComplete: true },
    ]);

    expect(labelsOf(rows(renderer.root)[0])).toEqual(['Copy', 'Feedback', 'More']);

    await press(button(renderer.root, 'More'));

    expect(menuItems(renderer.root).map((item) => item.label)).toEqual(['Delete entry']);
    act(() => renderer.unmount());
  });

  it('「重试转录」只给本机录音仍可用的已完成口述行：没有录音的行与指令行不提供', async () => {
    const renderer = await renderRecordings([
      { ...COMMAND, recordingId: recording.id },
      { ...LEGACY, createdAt: new Date(Date.parse(NOW) - 1_000).toISOString() },
    ]);
    await press(button(renderer.root, 'More', 0));

    expect(menuItems(renderer.root).map((item) => item.label)).toEqual(['Details', 'Delete entry']);
    await closeMenu(renderer.root);
    await press(button(renderer.root, 'More', 1));

    expect(menuItems(renderer.root).map((item) => item.label)).toEqual(['Delete entry']);
    act(() => renderer.unmount());
  });

  it('文件识别能力未开放时行内「重试」与菜单「重试转录」照常列出但禁用', async () => {
    probes.speechFileEnabled = false;
    const silent = await renderRecordings();

    expect(labelled(silent.root, 'Retry')[0]!.props.disabled).toBe(true);
    expect(labelsOf(rows(silent.root)[0])).toEqual(['Feedback', 'More']);
    act(() => silent.unmount());

    const renderer = await renderRecordings([{ ...DICTATION, recordingId: recording.id }]);
    await press(button(renderer.root, 'More'));

    expect(menuItems(renderer.root)).toContainEqual({
      label: 'Retry transcription',
      icon: 'history',
      disabled: true,
    });
    act(() => renderer.unmount());
  });

  it.each([
    [
      'en-US',
      'More',
      'Retry',
      'Retry transcription',
      'Delete entry',
      ['Audio is silent.', 'Transcription cancelled.', 'Transcription isn’t finished yet.'],
    ],
    [
      'zh-CN',
      '更多',
      '重试',
      '重试转录',
      '删除记录',
      ['音频无声。', '转录已被取消。', '转录尚未完成。'],
    ],
    [
      'zh-TW',
      '更多',
      '重試',
      '重試轉錄',
      '刪除紀錄',
      ['音訊無聲。', '轉錄已被取消。', '轉錄尚未完成。'],
    ],
  ] as const)(
    '行内「重试」、三种状态说明、菜单「重试转录」与「删除记录」三语：%s',
    async (locale, more, retry, retranscribe, remove, statuses) => {
      probes.authenticated = true;
      probes.recordings = [
        { ...recording, id: '44444444-4444-4444-8444-444444444441', noSpeech: true },
        { ...recording, id: '44444444-4444-4444-8444-444444444442', cancelled: true },
        { ...recording, id: '44444444-4444-4444-8444-444444444443' },
      ];
      const statusRows = render([], locale);
      await act(async () => {
        await Promise.resolve();
      });

      expect(texts(statusRows.root)).toEqual(expect.arrayContaining([...statuses]));
      expect(texts(statusRows.root).join(' ')).not.toMatch(
        /录音已保存|錄音已保存|没有听到内容|沒有聽到內容/u,
      );
      act(() => statusRows.unmount());

      probes.authenticated = true;
      probes.recordings = [
        { ...recording },
        { ...recording, id: '33333333-3333-4333-8333-333333333333' },
      ];
      const renderer = render([{ ...DICTATION, recordingId: recording.id }], locale);
      await act(async () => {
        await Promise.resolve();
      });

      expect(labelled(renderer.root, retry)).toHaveLength(1);

      await press(button(renderer.root, more, 0));

      expect(menuItems(renderer.root).map((item) => item.label)).toEqual([retranscribe, remove]);
      act(() => renderer.unmount());
    },
  );

  const TASK_ID = '55555555-5555-4555-8555-555555555555';
  const settle = async () => {
    await act(async () => {
      for (let turn = 0; turn < 6; turn += 1) await Promise.resolve();
    });
  };

  it.each(['Retry transcription', 'Delete entry'] as const)(
    '长列表中 %s 失败时收起滑动操作，在对应正文旁告警，再次尝试后清除',
    async (action) => {
      const renderer = await renderRecordings([
        { ...DICTATION, recordingId: recording.id },
        ...Array.from({ length: 15 }, (_, index) => ({
          ...LEGACY,
          id: `older-${index}`,
          createdAt: new Date(Date.parse(NOW) - (index + 1) * 1_000).toISOString(),
        })),
      ]);
      const perform = async () => {
        await press(button(renderer.root, 'More'));
        await press(button(renderer.root, action));
        if (action === 'Delete entry') {
          const actions = probes.alert.mock.calls.at(-1)![2] as {
            text: string;
            onPress?(): void;
          }[];
          act(() => actions.find((item) => item.text === 'Delete')!.onPress!());
        }
        await settle();
      };
      const pan = renderer.root.findAll((node) => String(node.type) === 'AnimatedView')[0]!.props
        .panConfig as PanConfig;
      act(() => {
        pan.onPanResponderGrant();
        pan.onPanResponderRelease(null, { dx: -200, vx: -1 });
      });
      const target = () => rows(renderer.root)[0]!;
      const message = 'This recording could not be processed. Try again later.';
      const operation = action === 'Delete entry' ? probes.removeRecording : probes.recover;
      operation.mockRejectedValueOnce(new Error('mobile.recording.unavailable'));
      await perform();
      expect(probes.spring).toHaveBeenLastCalledWith(0);
      expect(texts(target())).toEqual(expect.arrayContaining([DICTATION.text, message]));
      expect(texts(renderer.root).filter((text) => text === message)).toHaveLength(1);
      expect(probes.deleteHistory).not.toHaveBeenCalled();
      if (action === 'Retry transcription')
        probes.recover.mockResolvedValueOnce({ manifest: recording, text: null });
      await perform();
      expect(texts(renderer.root)).not.toContain(message);
      act(() => renderer.unmount());
    },
  );

  it('行内重试（只有录音的口述行）：识别后再整理，整个过程禁用重复提交并显示等待；成功后行内是成稿，口述原文是识别结果，身份与时间取录音的', async () => {
    let finishAsr!: () => void;
    let finishRefine!: () => void;
    probes.recover.mockImplementation(
      () =>
        new Promise<{ manifest: RecordingManifest; text: string | null }>((resolve) => {
          finishAsr = () => {
            const manifest: RecordingManifest = {
              ...recording,
              state: 'recovered',
              recoveredText: '嗯完整恢复原文',
              taskId: TASK_ID,
            };
            probes.recordings = [manifest];
            resolve({ manifest, text: '嗯完整恢复原文' });
          };
        }),
    );
    probes.refine.mockImplementation(
      () =>
        new Promise((resolve) => {
          finishRefine = () =>
            resolve({ text: '完整恢复原文。', wordCount: 6, detectedLanguage: 'zh' });
        }),
    );
    probes.saveRetried.mockImplementation(
      async (
        _id: string,
        result: { text: string; transcript: string; wordCount: number },
        fallback: HistoryEntry,
      ) => {
        probes.history = [
          {
            ...fallback,
            text: result.text,
            transcript: result.transcript,
            wordCount: result.wordCount,
          },
        ];
      },
    );
    probes.authenticated = true;
    probes.recordings = [{ ...recording, state: 'recovered', noSpeech: true }];
    const renderer = render([]);
    await act(async () => {
      await Promise.resolve();
    });

    expect(texts(renderer.root)).toContain('Audio is silent.');

    await press(labelled(renderer.root, 'Retry')[0]!);

    expect(probes.recover).toHaveBeenCalledOnce();
    // Only recordings are present without original text: The blank results are still recorded as silent.
    expect(probes.recover.mock.calls[0]).toEqual([
      recording.id,
      expect.objectContaining({ token: 'test-token' }),
      false,
    ]);
    const pending = () => button(renderer.root, 'Transcribing');

    expect(pending().props.disabled).toBe(true);
    expect(spinnersIn(pending())).toHaveLength(1);
    expect(labelsOf(rows(renderer.root)[0])).toEqual(['Feedback', 'More']);

    await press(pending());

    expect(probes.recover).toHaveBeenCalledOnce();

    // Identification completed, organization in progress: Still waiting, cannot initiate again; the organized data includes file tasks and the entire identified text.
    await act(async () => {
      finishAsr();
    });
    await settle();

    expect(probes.refine).toHaveBeenCalledExactlyOnceWith(
      TASK_ID,
      '嗯完整恢复原文',
      expect.any(AbortSignal),
    );
    expect(probes.saveRetried).not.toHaveBeenCalled();
    expect(
      renderer.root.findAll(
        (node) =>
          String(node.type) === 'Pressable' &&
          node.props.accessibilityLabel === 'Transcribing' &&
          node.props.disabled === true,
      ),
    ).toHaveLength(1);

    await act(async () => {
      finishRefine();
    });
    await settle();

    expect(probes.saveRetried).toHaveBeenCalledExactlyOnceWith(
      recording.id,
      {
        text: '完整恢复原文。',
        transcript: '嗯完整恢复原文',
        wordCount: 6,
        detectedLanguage: 'zh',
      },
      expect.objectContaining({
        id: recording.id,
        recordingId: recording.id,
        createdAt: recording.createdAt,
        status: 'closed',
        mode: 'dictation',
      }),
    );
    expect(rows(renderer.root)).toHaveLength(1);
    // The text within is the final version, not a recognition of the original text.
    expect(texts(rows(renderer.root)[0]!)).toContain('完整恢复原文。');
    expect(texts(renderer.root)).not.toContain('嗯完整恢复原文');
    expect(labelled(renderer.root, 'Retry')).toHaveLength(0);

    await press(rows(renderer.root)[0]);

    expect(probes.copyText).toHaveBeenCalledWith('完整恢复原文。');
    act(() => renderer.unmount());
  });

  it('只有录音的口述行整理失败：以识别原文保全（录音清单承载），不写历史行、不报错，可再次重试', async () => {
    probes.recover.mockImplementation(async () => {
      const manifest: RecordingManifest = {
        ...recording,
        state: 'recovered',
        recoveredText: '嗯完整恢复原文',
        taskId: TASK_ID,
      };
      probes.recordings = [manifest];
      return { manifest, text: '嗯完整恢复原文' };
    });
    probes.refine.mockRejectedValue(new Error('语音服务暂时不可用，请重试'));
    const renderer = await renderRecordings();
    await press(labelled(renderer.root, 'Retry')[0]!);
    await settle();

    expect(probes.refine).toHaveBeenCalledOnce();
    expect(probes.saveRetried).not.toHaveBeenCalled();
    expect(texts(rows(renderer.root)[0]!)).toContain('嗯完整恢复原文');
    expect(renderer.root.findAll((node) => node.props.accessibilityRole === 'alert')).toHaveLength(
      0,
    );

    await press(button(renderer.root, 'More'));

    expect(menuItems(renderer.root)).toContainEqual({
      label: 'Retry transcription',
      icon: 'history',
      disabled: false,
    });
    act(() => renderer.unmount());
  });

  it('已完成口述行经菜单「重试转录」：识别加整理期间行内只显示等待（不是按钮）、菜单项禁用；成功后正文换成新成稿、口述原文换成新识别结果，身份与时间不变', async () => {
    let finish!: (text: string | null) => void;
    let finishRefine!: () => void;
    probes.recover.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = (text) => resolve({ manifest: { ...recording, taskId: TASK_ID }, text });
        }),
    );
    probes.refine.mockImplementation(
      () =>
        new Promise((resolve) => {
          finishRefine = () =>
            resolve({ text: '重新整理出的成稿。', wordCount: 9, detectedLanguage: 'zh' });
        }),
    );
    const history = {
      ...DICTATION,
      recordingId: recording.id,
      asrComplete: true,
      transcript: '旧原文',
    };
    const renderer = await renderRecordings([history]);
    const row = () => rows(renderer.root)[0]!;

    await press(button(renderer.root, 'More'));
    await press(labelled(renderer.root, 'Retry transcription')[0]!);

    expect(menu(renderer.root).props.isOpen).toBe(false);
    // The status of the blank result cannot be changed.
    expect(probes.recover.mock.calls[0]).toEqual([
      recording.id,
      expect.objectContaining({ token: 'test-token' }),
      true,
    ]);
    const waiting = async () => {
      expect(spinnersIn(row())).toHaveLength(1);
      expect(texts(row())).toEqual(expect.arrayContaining([DICTATION.text, 'Transcribing']));
      expect(labelled(renderer.root, 'Transcribing')).toHaveLength(0);
      await press(button(renderer.root, 'More'));
      expect(menuItems(renderer.root)).toContainEqual({
        label: 'Retry transcription',
        icon: 'history',
        disabled: true,
      });
      await closeMenu(renderer.root);
    };
    await waiting();
    await act(async () => {
      finish('嗯重新识别出的全文');
    });
    await settle();
    // Pending: Still in transit.
    expect(probes.refine).toHaveBeenCalledExactlyOnceWith(
      TASK_ID,
      '嗯重新识别出的全文',
      expect.any(AbortSignal),
    );
    await waiting();

    await act(async () => {
      finishRefine();
    });
    await settle();

    expect(probes.saveRetried).toHaveBeenCalledExactlyOnceWith(
      history.id,
      {
        text: '重新整理出的成稿。',
        transcript: '嗯重新识别出的全文',
        wordCount: 9,
        detectedLanguage: 'zh',
      },
      history,
    );
    expect(spinnersIn(row())).toHaveLength(0);
    expect(probes.copyText).not.toHaveBeenCalled();
    expect(renderer.root.findAll((node) => node.props.accessibilityRole === 'alert')).toHaveLength(
      0,
    );
    act(() => renderer.unmount());
  });

  it.each([
    [
      '通道或模型失败',
      () => new Error('语音服务暂时不可用，请重试'),
      'Retry didn’t succeed. The existing text was kept.',
    ],
    ['额度耗尽', () => Object.assign(new ApiError('quota', 403, 'quota_exhausted')), null],
  ] as const)(
    '已完成口述行识别成功但整理失败（%s）：原正文与原口述原文不动，并提示重试未成功',
    async (_name, failure, message) => {
      probes.recover.mockResolvedValue({
        manifest: { ...recording, taskId: TASK_ID },
        text: '嗯重新识别出的全文',
      });
      const error = failure();
      probes.refine.mockRejectedValue(error);
      const renderer = await renderRecordings([
        { ...DICTATION, recordingId: recording.id, asrComplete: true, transcript: '旧原文' },
      ]);
      await press(button(renderer.root, 'More'));
      await press(labelled(renderer.root, 'Retry transcription')[0]!);
      await settle();

      expect(probes.refine).toHaveBeenCalledOnce();
      expect(probes.saveRetried).not.toHaveBeenCalled();
      expect(texts(rows(renderer.root)[0]!)).toContain(DICTATION.text);
      expect(texts(renderer.root)).not.toContain('嗯重新识别出的全文');
      const alerts = rows(renderer.root)[0]!.findAll(
        (node) => String(node.type) === 'Text' && node.props.accessibilityRole === 'alert',
      );

      expect(alerts).toHaveLength(1);
      // Use the existing error-to-copy mapping for actionable errors. Otherwise show the retry-failed message.
      if (message) expect(texts(alerts[0]!)).toEqual([message]);
      else
        expect(texts(alerts[0]!)).not.toEqual([
          'Retry didn’t succeed. The existing text was kept.',
        ]);

      expect(probes.adjudicate).toHaveBeenCalledWith(error);
      // Entry restoration is available again.
      await press(button(renderer.root, 'More'));

      expect(menuItems(renderer.root)).toContainEqual({
        label: 'Retry transcription',
        icon: 'history',
        disabled: false,
      });
      act(() => renderer.unmount());
    },
  );

  it.each([
    ['得到空白', () => Promise.resolve({ manifest: recording, text: null }), false],
    ['失败', () => Promise.reject(new Error('mobile.recording.unavailable')), true],
  ] as const)(
    '已完成口述行重新识别%s：保留原正文与原状态，不整理、不替换',
    async (_name, outcome, reportsError) => {
      probes.recover.mockImplementation(outcome);
      const renderer = await renderRecordings([
        { ...DICTATION, recordingId: recording.id, asrComplete: true },
      ]);
      await press(button(renderer.root, 'More'));
      await press(labelled(renderer.root, 'Retry transcription')[0]!);
      await settle();

      expect(probes.refine).not.toHaveBeenCalled();
      expect(probes.saveRetried).not.toHaveBeenCalled();
      expect(texts(rows(renderer.root)[0]!)).toContain(DICTATION.text);
      expect(texts(renderer.root)).not.toContain('Audio is silent.');
      expect(
        texts(renderer.root).includes('This recording could not be processed. Try again later.'),
      ).toBe(reportsError);
      act(() => renderer.unmount());
    },
  );

  it('指令录音的重试只恢复识别文字：不走整理、不写历史行、不执行', async () => {
    probes.authenticated = true;
    probes.recordings = [{ ...recording, mode: 'command', state: 'incomplete' }];
    probes.recover.mockImplementation(async () => {
      const manifest: RecordingManifest = {
        ...recording,
        mode: 'command',
        state: 'recovered',
        recoveredText: '翻译成英文',
        taskId: TASK_ID,
      };
      probes.recordings = [manifest];
      return { manifest, text: '翻译成英文' };
    });
    const renderer = render([]);
    await act(async () => {
      await Promise.resolve();
    });
    await press(labelled(renderer.root, 'Retry')[0]!);
    await settle();

    expect(probes.recover).toHaveBeenCalledOnce();
    expect(probes.refine).not.toHaveBeenCalled();
    expect(probes.saveRetried).not.toHaveBeenCalled();
    expect(texts(rows(renderer.root)[0]!)).toContain('翻译成英文');
    act(() => renderer.unmount());
  });

  it('离开历史页即中止在途的重试：交给识别与整理的是同一个中止信号', async () => {
    let signal!: AbortSignal;
    probes.recover.mockImplementation((_id: string, options: { signal: AbortSignal }) => {
      signal = options.signal;
      return new Promise(() => undefined);
    });
    const renderer = await renderRecordings();
    await press(labelled(renderer.root, 'Retry')[0]!);

    expect(signal.aborted).toBe(false);
    act(() => renderer.unmount());

    expect(signal.aborted).toBe(true);
  });

  it('删除合并记录需要确认，并同时删除录音与文字', async () => {
    const history = { ...DICTATION, recordingId: recording.id };
    const renderer = await renderRecordings([history]);

    expect(rows(renderer.root)).toHaveLength(1);
    await press(button(renderer.root, 'More'));
    await press(button(renderer.root, 'Delete entry'));

    expect(probes.removeRecording).not.toHaveBeenCalled();
    const actions = probes.alert.mock.calls[0][2] as { text: string; onPress?: () => void }[];
    await act(async () => {
      actions.find((action) => action.text === 'Delete')?.onPress?.();
      await Promise.resolve();
    });

    expect(probes.removeRecording).toHaveBeenCalledWith(
      recording.id,
      expect.objectContaining({ token: 'test-token' }),
    );
    expect(probes.deleteHistory).toHaveBeenCalledWith(history.id);
    act(() => renderer.unmount());
  });
});

describe('历史记录反馈', () => {
  const recording: RecordingManifest = {
    version: 1,
    id: '11111111-1111-4111-8111-111111111111',
    createdAt: NOW,
    mode: 'dictation',
    state: 'sealed',
    sampleCount: 16000,
  };
  const CAPABILITIES = { enabled: true, audio: true, maxAudioBytes: 1_000_000 };
  const menu = openMenu;
  const input = (root: ReactTestInstance) =>
    sheet(root, 'Feedback').findAll((node) => String(node.type) === 'TextInput')[0]!;
  const type = async (root: ReactTestInstance, text: string) => {
    await act(async () => {
      input(root).props.onChangeText(text);
    });
  };
  const flush = async () => {
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
  };
  /** Simulate user closing the native panel. */
  const dismiss = async (root: ReactTestInstance) => {
    await act(async () => {
      sheet(root, 'Feedback').props.onDidDismiss();
    });
  };

  async function openFeedback(
    history: HistoryEntry[],
    recordings: RecordingManifest[] = [],
    nth = 0,
  ) {
    probes.feedbackCapabilities = CAPABILITIES;
    probes.authenticated = true;
    probes.recordings = recordings;
    const renderer = render(history);
    await flush();
    // "Feedback" is a swipe left action, not located in the "More" menu.
    await press(button(renderer.root, 'Feedback', nth));
    await flush();
    return renderer;
  }

  it('能力缺席时反馈仍在左滑操作中，更多菜单不重复', async () => {
    for (const capabilities of [undefined, { ...CAPABILITIES, enabled: false }]) {
      probes.feedbackCapabilities = capabilities;
      const renderer = render([DICTATION, COMMAND]);
      expect(rows(renderer.root).map(labelsOf)).toEqual([
        ['Copy', 'Feedback', 'More'],
        ['Copy result', 'Feedback', 'More'],
      ]);
      await press(button(renderer.root, 'More', 0));
      expect(texts(menuContent(renderer.root))).toEqual(['Delete entry']);
      await act(async () => {
        menu(renderer.root).props.onOpenChange(false);
      });
      await press(button(renderer.root, 'More', 1));
      expect(texts(menuContent(renderer.root))).toEqual(['Details', 'Delete entry']);
      expect(sheet(renderer.root, 'Feedback').props.isOpen).toBe(false);
      await act(async () => {
        menu(renderer.root).props.onOpenChange(false);
      });
      await press(button(renderer.root, 'Feedback', 0));
      expect(sheet(renderer.root, 'Feedback').props.isOpen).toBe(true);
      act(() => renderer.unmount());
    }
  });

  it('「反馈」在左滑里；菜单依次是详情（仅有文字的指令行）、重试转录（有录音的口述行）、删除记录，每项图标在前，不含反馈', async () => {
    probes.feedbackCapabilities = CAPABILITIES;
    probes.authenticated = true;
    probes.recordings = [
      recording,
      {
        ...recording,
        id: '33333333-3333-4333-8333-333333333333',
        mode: 'command',
        state: 'incomplete',
      },
    ];
    const renderer = render([{ ...DICTATION, recordingId: recording.id }, COMMAND]);
    await flush();

    expect(rows(renderer.root).map(labelsOf)).toEqual([
      ['Copy', 'Feedback', 'More'],
      ['Copy result', 'Feedback', 'More'],
      ['Feedback', 'More', 'Retry'],
    ]);

    await press(button(renderer.root, 'More', 0));

    expect(menuItems(renderer.root).map((item) => [item.label, item.icon])).toEqual([
      ['Retry transcription', 'history'],
      ['Delete entry', 'trash'],
    ]);
    await act(async () => {
      menu(renderer.root).props.onOpenChange(false);
    });
    await press(button(renderer.root, 'More', 1));

    expect(menuItems(renderer.root).map((item) => [item.label, item.icon])).toEqual([
      ['Details', 'eye'],
      ['Delete entry', 'trash'],
    ]);
    await act(async () => {
      menu(renderer.root).props.onOpenChange(false);
    });
    // No text instructions, recording lines provide no details, only deletion records.
    await press(button(renderer.root, 'More', 2));

    expect(menuItems(renderer.root).map((item) => [item.label, item.icon])).toEqual([
      ['Delete entry', 'trash'],
    ]);
    act(() => renderer.unmount());
  });

  it.each([
    [
      'en-US',
      'Feedback',
      'What’s included',
      "This transcript and its corresponding audio file, the context read when you dictated (app and the text around the cursor), along with device and version information and any available timing and error categories, will be included with your feedback. This helps us improve transcription quality and won't be used for model training.",
      "This transcript, the context read when you dictated (app and the text around the cursor), along with device and version information and any available timing and error categories, will be included with your feedback. This helps us improve transcription quality and won't be used for model training.",
    ],
    [
      'zh-CN',
      '反馈',
      '随附内容说明',
      '这条转录及其对应的录音、口述时读取到的上下文（应用与光标前后的文字），设备与版本信息，以及可用的处理耗时和错误分类，会随反馈一并提交。它们用于帮助我们提升转录质量，不会用于模型训练。',
      '这条转录、口述时读取到的上下文（应用与光标前后的文字），设备与版本信息，以及可用的处理耗时和错误分类，会随反馈一并提交。它们用于帮助我们提升转录质量，不会用于模型训练。',
    ],
    [
      'zh-TW',
      '回饋',
      '隨附內容說明',
      '這筆轉錄及其對應的錄音、口述時讀取到的上下文（應用程式與游標前後的文字），裝置與版本資訊，以及可用的處理耗時和錯誤分類，會隨回饋一併提交。它們用於協助我們提升轉錄品質，不會用於模型訓練。',
      '這筆轉錄、口述時讀取到的上下文（應用程式與游標前後的文字），裝置與版本資訊，以及可用的處理耗時和錯誤分類，會隨回饋一併提交。它們用於協助我們提升轉錄品質，不會用於模型訓練。',
    ],
  ] as const)(
    '表单与随附内容说明三语：%s（表单里不写说明文字，说明按有无可附录音取两条之一）',
    async (locale, title, infoLabel, withAudio, withoutAudio) => {
      for (const [bytes, note, other] of [
        [null, withoutAudio, withAudio],
        [4_096, withAudio, withoutAudio],
      ] as const) {
        probes.feedbackCapabilities = CAPABILITIES;
        probes.authenticated = true;
        probes.probeFeedbackAudio.mockResolvedValue(bytes);
        probes.recordings = bytes === null ? [] : [recording];
        const renderer = render(
          [{ ...DICTATION, ...(bytes === null ? {} : { recordingId: recording.id }) }],
          locale,
        );
        await flush();
        await press(button(renderer.root, title));
        await flush();
        const panel = sheet(renderer.root, title);
        expect(panel.props.isOpen).toBe(true);
        expect(texts(panel)).toEqual(expect.arrayContaining([title, DICTATION.text]));
        // placeholder text is identical to the desktop version.
        expect(
          panel.findAll((node) => String(node.type) === 'TextInput')[0]!.props.placeholder,
        ).toBe(
          {
            'en-US': 'What went wrong? Please provide details about your feedback.',
            'zh-CN': '哪里出了问题？请详细描述你的反馈。',
            'zh-TW': '哪裡出了問題？請詳細描述你的意見回饋。',
          }[locale],
        );
        // The form does not include any accompanying instructions, nor does it have a playback button.
        expect(texts(renderer.root)).not.toContain(note);
        expect(
          panel.findAll(
            (node) =>
              String(node.type) === 'Pressable' &&
              /播放|Play/u.test(String(node.props.accessibilityLabel ?? '')),
          ),
        ).toHaveLength(0);
        await press(button(renderer.root, infoLabel));
        const info = sheet(renderer.root, infoLabel);
        expect(info.props.isOpen).toBe(true);
        expect(texts(info)).toContain(note);
        expect(texts(info)).not.toContain(other);
        act(() => renderer.unmount());
      }
    },
  );

  it('引用与文字区同在一个输入容器里：信息图标钮在引用标题行，引用正文带左侧竖线；说明是叠在表单上的第二张底部面板（带遮罩），关闭后表单仍在、草稿不丢', async () => {
    const renderer = await openFeedback([DICTATION]);
    const panel = () => sheet(renderer.root, 'Feedback');
    await type(renderer.root, '写到一半的草稿');

    const infoButton = button(renderer.root, 'What’s included');
    const preview = panel().findAll(
      (node) => String(node.type) === 'Text' && node.props.numberOfLines === 2,
    )[0]!;
    const flat = (style: unknown): Record<string, unknown> =>
      Object.assign({}, ...[style].flat(Infinity as 1).filter(Boolean));
    const holds = (node: ReactTestInstance, child: ReactTestInstance) =>
      node.findAll((item) => item === child).length > 0;
    // The title row is horizontal: the title comes first, followed by the information icon button.
    const header = panel().findAll(
      (node) =>
        String(node.type) === 'View' &&
        flat(node.props.style).flexDirection === 'row' &&
        holds(node, infoButton),
    )[0]!;

    expect(texts(header)).toContain('Feedback for this transcription');
    expect(holds(header, preview)).toBe(false);
    // The reference text is enclosed in a block with a vertical line on the left.
    const quoteBody = panel().findAll(
      (node) =>
        String(node.type) === 'View' &&
        flat(node.props.style).borderLeftWidth === 2 &&
        holds(node, preview),
    )[0]!;

    expect(quoteBody).toBeDefined();
    // The text area is placed in the same outlined container as the reference area, with the text area not having its own background or borders.
    const composer = panel().findAll(
      (node) =>
        String(node.type) === 'View' &&
        flat(node.props.style).borderWidth === 2 &&
        holds(node, preview) &&
        holds(node, input(renderer.root)),
    )[0]!;

    expect(composer).toBeDefined();
    expect(flat(input(renderer.root).props.style)).toMatchObject({
      borderWidth: 0,
      backgroundColor: 'transparent',
    });
    expect(
      infoButton.findAll((node) => String(node.type) === 'Icon' && node.props.name === 'info'),
    ).toHaveLength(1);

    const sheets = () => renderer.root.findAll((node) => String(node.type) === 'BottomSheet');
    const info = () => sheet(renderer.root, 'What’s included');

    expect(info().props.isOpen).toBe(false);

    await press(infoButton);

    expect(info().props.isOpen).toBe(true);
    expect(panel().props.isOpen).toBe(true);
    // The description panel is displayed after the form (overlaid on top of it), not within the form.
    expect(sheets().indexOf(info())).toBeGreaterThan(sheets().indexOf(panel()));
    expect(panel().findAll((node) => node === info())).toHaveLength(0);
    expect(info().props.dimColor).toBe('theme:backdrop');
    expect(info().props.dimOpacity).toBe(1);
    await act(async () => {
      info().props.onDidDismiss();
    });

    expect(info().props.isOpen).toBe(false);
    expect(panel().props.isOpen).toBe(true);
    expect(input(renderer.root).props.value).toBe('写到一半的草稿');
    expect(probes.submitFeedback).not.toHaveBeenCalled();
    act(() => renderer.unmount());
  });

  it('文字框聚焦描边不被裁切：面板的滚动内容四周留出描边空间，滚动容器向外扩同样宽度，输入框不贴裁切边', async () => {
    const renderer = await openFeedback([DICTATION]);
    const panel = sheet(renderer.root, 'Feedback');
    const scroll = panel.findAll((node) => String(node.type) === 'ScrollView')[0]!;

    expect(panel.props.scrollableRef).toBeDefined();
    expect(panel.props.style).toMatchObject({ flex: 1 });
    expect(scroll.findAll((node) => String(node.type) === 'TextInput')).toHaveLength(1);
    const content = scroll.props.contentContainerStyle as {
      paddingHorizontal: number;
      paddingTop: number;
    };
    const frame = scroll.props.style as { marginHorizontal: number; marginTop: number };

    expect(content.paddingHorizontal).toBeGreaterThanOrEqual(2);
    expect(content.paddingTop).toBe(content.paddingHorizontal);
    // The outward expansion is offset by the reserved space, and the position of the content remains unchanged; it does not exceed the 20-pixel padding of the panel's content area.
    expect(frame.marginHorizontal).toBe(-content.paddingHorizontal);
    expect(frame.marginTop).toBe(-content.paddingTop);
    expect(content.paddingHorizontal).toBeLessThan(20);
    act(() => renderer.unmount());
  });

  it('表单：引用正文只读、最多两行，文字必填，没有可回听录音时只发文字', async () => {
    const renderer = await openFeedback([DICTATION]);
    const panel = sheet(renderer.root, 'Feedback');

    expect(panel.props.isOpen).toBe(true);
    const card = panel.findAll(
      (node) => String(node.type) === 'Text' && node.props.numberOfLines === 2,
    );

    expect(card).toHaveLength(1);
    expect(texts(card[0]!)).toEqual([DICTATION.text]);
    expect(input(renderer.root).props.multiline).toBe(true);
    expect(input(renderer.root).props.maxLength).toBeUndefined();
    await type(renderer.root, 'x'.repeat(2001));
    expect(button(renderer.root, 'Send').props.disabled).toBe(true);
    expect(texts(panel)).toContain('Keep your feedback within 2000 characters.');
    await type(renderer.root, ' ' + '😀'.repeat(1000) + ' ');
    expect(button(renderer.root, 'Send').props.disabled).toBe(false);
    await type(renderer.root, '');
    expect(texts(panel)).not.toContain('Attach this recording');
    expect(button(renderer.root, 'Send').props.disabled).toBe(true);

    await type(renderer.root, '   ');

    expect(button(renderer.root, 'Send').props.disabled).toBe(true);

    await type(renderer.root, ' 少了一句话 ');

    expect(button(renderer.root, 'Send').props.disabled).toBe(false);
    act(() => renderer.unmount());
  });

  it('没有正文的行，卡片显示历史里的同一句状态说明；只有录音时不带历史行', async () => {
    probes.submitFeedback.mockResolvedValue('sent');
    const renderer = await openFeedback([], [{ ...recording, state: 'incomplete' }]);

    expect(texts(sheet(renderer.root, 'Feedback'))).toContain('Transcription isn’t finished yet.');
    await type(renderer.root, '没有识别出来');
    await press(button(renderer.root, 'Send'));
    await flush();

    expect(probes.submitFeedback.mock.calls[0]![0].body.entry).toEqual({
      id: recording.id,
      text: '',
      hasHistoryRow: false,
    });
    act(() => renderer.unmount());
  });

  it('全部成功：提交 trim 后的文字与打开时生成的反馈 id，关闭面板并弹「反馈已发送」', async () => {
    probes.submitFeedback.mockResolvedValue('sent');
    const renderer = await openFeedback([DICTATION]);
    await type(renderer.root, ' 少了一句话 ');
    await press(button(renderer.root, 'Send'));
    await flush();

    expect(probes.submitFeedback).toHaveBeenCalledOnce();
    const request = probes.submitFeedback.mock.calls[0]![0];

    expect(request).toMatchObject({ token: 'test-token', recordingId: null });
    expect(request.body).toEqual({
      feedbackId: '00000000-0000-4000-8000-000000000001',
      message: '少了一句话',
      entry: { id: DICTATION.id, text: DICTATION.text, hasHistoryRow: true },
      environment: { locale: 'en-US' },
      audioBytes: null,
    });
    expect(sheet(renderer.root, 'Feedback').props.isOpen).toBe(false);
    expect(probes.showToast).toHaveBeenCalledWith('mobile.feedback.sent');

    // Opening it again reveals a new form: the draft has been discarded, and the feedback ID has been regenerated.
    await press(button(renderer.root, 'Feedback'));

    expect(input(renderer.root).props.value).toBe('');
    await type(renderer.root, '第二条');
    await press(button(renderer.root, 'Send'));
    await flush();

    expect(probes.submitFeedback.mock.calls[1]![0].body.feedbackId).toBe(
      '00000000-0000-4000-8000-000000000002',
    );
    act(() => renderer.unmount());
  });

  it('随附的录音状态取打开反馈当刻的事实：列表里还是采集中的旧快照，重读后按已封口上报；回到前台也重读清单', async () => {
    probes.probeFeedbackAudio.mockResolvedValue(4_096);
    probes.submitFeedback.mockResolvedValue('sent');
    const capturing: RecordingManifest = { ...recording, state: 'capturing' };
    probes.feedbackCapabilities = CAPABILITIES;
    probes.authenticated = true;
    probes.recordings = [capturing];
    const renderer = render([{ ...DICTATION, recordingId: recording.id }]);
    await flush();
    const reads = probes.listRecordings.mock.calls.length;
    await act(async () => {
      for (const listener of [...probes.appState]) listener('active');
    });

    expect(probes.listRecordings.mock.calls.length).toBeGreaterThan(reads);
    act(() => renderer.unmount());

    // The oral completion and recording sealing occurred after the last read of the list: the list row still has capturing.
    probes.recordings = [capturing];
    const opened = render([{ ...DICTATION, recordingId: recording.id }]);
    await flush();
    probes.recordings = [{ ...recording, state: 'sealed' }];
    await press(button(opened.root, 'Feedback'));
    await flush();
    await type(opened.root, '状态对吗');
    await press(button(opened.root, 'Send'));
    await flush();

    expect(probes.entryRecordingStates.at(-1)).toBe('sealed');
    act(() => opened.unmount());
  });

  it('Waits for the original audio probe before sending, even on a double tap', async () => {
    let resolve!: (value: number) => void;
    probes.probeFeedbackAudio.mockReturnValueOnce(
      new Promise<number>((r) => {
        resolve = r;
      }),
    );
    probes.submitFeedback.mockResolvedValue('sent');
    const renderer = await openFeedback([{ ...DICTATION, recordingId: recording.id }], [recording]);
    await type(renderer.root, 'test');
    const send = button(renderer.root, 'Send').props.onPress;
    await act(async () => {
      send();
      send();
    });
    expect(probes.submitFeedback).not.toHaveBeenCalled();
    await act(async () => resolve(4096));
    await flush();
    expect(probes.submitFeedback).toHaveBeenCalledOnce();
    expect(probes.submitFeedback.mock.calls[0]![0].body.audioBytes).toBe(4096);
    act(() => renderer.unmount());
  });

  it('录音必传：表单里没有录音开关也不提供播放，有可回听录音就随附', async () => {
    probes.probeFeedbackAudio.mockResolvedValue(4_096);
    probes.submitFeedback.mockResolvedValue('sent');
    const history = { ...DICTATION, recordingId: recording.id };
    const renderer = await openFeedback([history], [recording]);
    const panel = () => sheet(renderer.root, 'Feedback');

    expect(probes.probeFeedbackAudio).toHaveBeenCalledWith(
      expect.objectContaining({ id: history.id }),
      CAPABILITIES,
    );
    expect(
      panel().findAll(
        (node) => String(node.type) === 'Pressable' && node.props.accessibilityRole === 'checkbox',
      ),
    ).toHaveLength(0);
    expect(texts(panel())).not.toContain('Attach this recording');
    expect(
      panel().findAll(
        (node) =>
          String(node.type) === 'Pressable' && node.props.accessibilityLabel === 'Play recording',
      ),
    ).toHaveLength(0);

    // The input box focuses only after it is fully displayed in the native panel.
    expect(input(renderer.root).props.autoFocus).toBeUndefined();
    expect(() =>
      act(() => {
        panel().props.onDidPresent();
      }),
    ).not.toThrow();
    await type(renderer.root, '识别错了');
    await press(button(renderer.root, 'Send'));
    await flush();

    expect(probes.submitFeedback.mock.calls[0]![0]).toMatchObject({
      recordingId: recording.id,
      body: { audioBytes: 4_096 },
    });
    act(() => renderer.unmount());
  });

  it('发送中锁住「发送」与关闭；文字提交失败就地报错并保留草稿，可用同一反馈 id 重发', async () => {
    let fail!: (error: Error) => void;
    probes.submitFeedback.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          fail = reject;
        }),
    );
    const renderer = await openFeedback([DICTATION]);
    await type(renderer.root, '少了一句话');
    await press(button(renderer.root, 'Send'));
    await flush();

    expect(button(renderer.root, 'Send').props.disabled).toBe(true);
    expect(button(renderer.root, 'Cancel').props.disabled).toBe(true);

    await dismiss(renderer.root);

    expect(sheet(renderer.root, 'Feedback').props.isOpen).toBe(true);

    await press(button(renderer.root, 'Send'));

    expect(probes.submitFeedback).toHaveBeenCalledOnce();

    await act(async () => {
      fail(new Error('offline'));
      await Promise.resolve();
    });
    await flush();

    expect(sheet(renderer.root, 'Feedback').props.isOpen).toBe(true);
    expect(texts(sheet(renderer.root, 'Feedback'))).toContain(
      'Feedback could not be sent. Try again later.',
    );
    expect(input(renderer.root).props.value).toBe('少了一句话');
    expect(probes.showToast).not.toHaveBeenCalled();

    probes.submitFeedback.mockResolvedValue('sent');
    await press(button(renderer.root, 'Send'));
    await flush();

    expect(probes.submitFeedback.mock.calls[1]![0].body.feedbackId).toBe(
      probes.submitFeedback.mock.calls[0]![0].body.feedbackId,
    );
    expect(sheet(renderer.root, 'Feedback').props.isOpen).toBe(false);
    act(() => renderer.unmount());
  });

  it('文字成功但录音失败：提示「反馈已发送，录音未能上传」，重试复用同一请求体，成功后关闭并提示', async () => {
    probes.probeFeedbackAudio.mockResolvedValue(4_096);
    probes.submitFeedback.mockResolvedValue('audio_failed');
    const renderer = await openFeedback([{ ...DICTATION, recordingId: recording.id }], [recording]);
    await type(renderer.root, '识别错了');
    await press(button(renderer.root, 'Send'));
    await flush();

    const panel = () => sheet(renderer.root, 'Feedback');

    expect(panel().props.isOpen).toBe(true);
    expect(panel().props.detents).toEqual(['auto']);
    expect(texts(panel())).toContain('Feedback sent, but the recording could not be uploaded.');
    expect(panel().findAll((node) => String(node.type) === 'TextInput')).toHaveLength(0);
    expect(probes.showToast).not.toHaveBeenCalled();

    // Retry failed again (including failure in re-submission itself): Stay in the same state.
    probes.submitFeedback.mockRejectedValueOnce(new Error('offline'));
    await press(button(renderer.root, 'Retry'));
    await flush();

    expect(texts(panel())).toContain('Feedback sent, but the recording could not be uploaded.');

    probes.submitFeedback.mockResolvedValue('sent');
    await press(button(renderer.root, 'Retry'));
    await flush();

    expect(probes.submitFeedback).toHaveBeenCalledTimes(3);
    expect(probes.submitFeedback.mock.calls[2]![0].body).toBe(
      probes.submitFeedback.mock.calls[0]![0].body,
    );
    expect(panel().props.isOpen).toBe(false);
    expect(probes.showToast).toHaveBeenCalledWith('mobile.feedback.sent');
    act(() => renderer.unmount());
  });

  it('录音失败后点「完成」只关闭面板，不再提交', async () => {
    probes.submitFeedback.mockResolvedValue('audio_failed');
    const renderer = await openFeedback([DICTATION]);
    await type(renderer.root, '识别错了');
    await press(button(renderer.root, 'Send'));
    await flush();
    await press(button(renderer.root, 'Done'));

    expect(sheet(renderer.root, 'Feedback').props.isOpen).toBe(false);
    expect(probes.submitFeedback).toHaveBeenCalledOnce();
    expect(probes.showToast).not.toHaveBeenCalled();
    act(() => renderer.unmount());
  });

  it('账户切换后在途提交的回执不再落到界面：会话失效交给统一裁决，不报错、不提示', async () => {
    let owner = true;
    probes.captureRunOwnerStage = () => () => owner;
    let finish!: (value: string) => void;
    probes.submitFeedback.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const renderer = await openFeedback([DICTATION]);
    await type(renderer.root, '少了一句话');
    await press(button(renderer.root, 'Send'));
    await flush();

    expect(probes.submitFeedback.mock.calls[0]![0].current()).toBe(true);
    owner = false;

    expect(probes.submitFeedback.mock.calls[0]![0].current()).toBe(false);

    await act(async () => {
      finish('aborted');
      await Promise.resolve();
    });

    expect(probes.showToast).not.toHaveBeenCalled();
    act(() => renderer.unmount());

    expect(probes.submitFeedback.mock.calls[0]![0].signal.aborted).toBe(true);
    probes.captureRunOwnerStage = () => () => true;
  });
});
