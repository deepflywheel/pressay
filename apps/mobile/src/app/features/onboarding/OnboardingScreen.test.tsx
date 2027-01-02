import React from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { DisplayLocale } from '@pressay/contracts';
import type { KeyboardEntry } from '../../../domain/keyboard-catalog';
import type * as MobileStore from '../../../domain/mobile-store';

const probes = vi.hoisted(() => ({
  getSpeechProviders: vi.fn(async () => ({
    providers: [
      { id: 'soniox', privacyPolicyUrl: 'https://soniox.com/privacy' },
      { id: 'bailian', privacyPolicyUrl: 'https://example.org/privacy' },
    ],
  })),
  dispatch: vi.fn(),
  updatePreferences: vi.fn(async () => undefined),
  keyboards: [] as KeyboardEntry[],
  progress: 0,
  progressOwner: undefined as string | null | undefined,
  systemLocale: 'zh-CN' as DisplayLocale,
  os: 'ios' as 'ios' | 'android' | 'harmony',
  appStateListener: null as null | ((state: string) => void),
  platformInfo: null as null | Record<string, unknown>,
  requestMicrophonePermission: vi.fn(async () => true),
  openKeyboardSettings: vi.fn(async () => undefined),
  showAlert: vi.fn(),
  showKeyboardPicker: vi.fn(async () => undefined),
  currentKeyboard: 'pressay' as 'pressay' | 'other' | 'unknown',
  setOnboardingCoach: vi.fn(async (_mode: string | null) => undefined),
  dismissKeyboard: vi.fn(),
  appState: 'active',
  keyboardRunListeners: new Set<(mode: 'dictation' | 'translation' | 'command') => void>(),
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
    StyleSheet: {
      create: <T,>(styles: T) => styles,
      flatten: (style: unknown) =>
        Object.assign({}, ...[style].flat(Infinity as 1).filter(Boolean)),
      hairlineWidth: 1,
    },
    AppState: {
      get currentState() {
        return probes.appState;
      },
      addEventListener: (_event: string, listener: (state: string) => void) => {
        probes.appStateListener = listener;
        return { remove: () => undefined };
      },
    },
    Keyboard: { dismiss: probes.dismissKeyboard, addListener: () => ({ remove: () => undefined }) },
    Platform: {
      get OS() {
        return probes.os;
      },
    },
    useColorScheme: () => 'light',
    useWindowDimensions: () => ({ width: 390, height: 844, scale: 3, fontScale: 1 }),
  };
});
// The HeroUI Native component and its bottom panel rely on Reanimated and gesture native modules. In the test case, a RN host proxy with the same semantics is used instead.
vi.mock('heroui-native', () => import('../../../test-support/heroui-native'));
vi.mock('react-native-safe-area-context', () => import('../../../test-support/safe-area-context'));
vi.mock('../../../ui/KeyboardInsetView', () => import('../../../test-support/keyboard-inset'));
vi.mock('../../../services/api-client', () => ({
  getSpeechProviders: probes.getSpeechProviders,
  MOBILE_SUPPORTED_PROVIDER_IDS: ['soniox', 'bailian'],
}));
vi.mock('../../AppProvider', () => ({
  useApp: () => ({
    state: {
      auth: { session: { accessToken: 'session' } },
      ownerId: 'u1',
      device: {
        onboardingStep: probes.progress,
        onboardingOwnerId: probes.progressOwner,
        keyboards: probes.keyboards,
        consentOwnerIds: [],
        consentOwnerId: null,
      },
      account: null,
    },
    dispatch: probes.dispatch,
    updatePreferences: probes.updatePreferences,
    onKeyboardRunSucceeded: (listener: (mode: 'dictation' | 'translation' | 'command') => void) => {
      probes.keyboardRunListeners.add(listener);
      return () => probes.keyboardRunListeners.delete(listener);
    },
  }),
}));
vi.mock('../../../native/platform', () => ({
  get IS_HARMONY() {
    return probes.os === 'harmony';
  },
  get KEYBOARD_PLATFORM() {
    return probes.os === 'ios' ? 'ios' : 'android';
  },
}));
vi.mock('../../../native/mobile-runtime', () => ({
  mobileRuntime: {
    getPlatformInfo: () =>
      probes.platformInfo
        ? Promise.resolve({ ...probes.platformInfo })
        : new Promise(() => undefined),
    requestMicrophonePermission: probes.requestMicrophonePermission,
    openKeyboardSettings: probes.openKeyboardSettings,
    // The permission page button provides guidance for setting up; the landing page remains the same system settings page, and the probe continues to function as before.
    openSettingsWithGuide: probes.openKeyboardSettings,
    openAppSettings: vi.fn(async () => undefined),
    showKeyboardPicker: probes.showKeyboardPicker,
    currentKeyboard: () => Promise.resolve(probes.currentKeyboard),
    setOnboardingCoach: probes.setOnboardingCoach,
  },
}));
// The switch keyboard schematic is animated-driven, and it is not the subject of this set of test cases.
vi.mock('../../../ui/SwitchKeyboardArt', () => ({ SwitchKeyboardArt: () => null }));
vi.mock('../../../ui/AlertDialog', () => ({ showAlert: probes.showAlert }));
// The demonstration animation for the permission page is driven by original animation, and it is not the focus of this set of test cases (the timeline is covered by the test cases in permission-guide/keyframes).
vi.mock('../../../ui/permission-guide', () => ({
  MicrophoneGuide: () => null,
  KeyboardGuide: () => null,
  FullAccessGuide: () => null,
}));
vi.mock('../../../domain/mobile-store', async (importOriginal) => ({
  ...(await importOriginal<typeof MobileStore>()),
  resolveSystemDisplayLocale: () => probes.systemLocale,
  systemLocaleTag: () => probes.systemLocale,
}));

import { KEYBOARD_CATALOG, VOICE_KEYBOARD, catalogItem } from '../../../domain/keyboard-catalog';
import { ONBOARDING_STEP_COUNT, ONBOARDING_STEPS } from '../../../domain/onboarding';
import { LocaleProvider } from '../../../ui/i18n';
import { Icon } from '../../../ui/Icon';
import { GlobeMenuArt } from '../../../ui/GlobeMenuArt';
import { BrandMark, Button, Progress, Wordmark, Row, RadioList } from '../../../ui/primitives';
import { OnboardingScreen } from './OnboardingScreen';

const ENGLISH = 'ime:en-US:qwerty';
const PINYIN = 'ime:zh-CN:pinyin-qwerty';

/**
 * Unmount the page at the end of each test case. The practice page polls the current IME every second, so a page left mounted will rerender in the background,
 * Re-subscribe to "Keyboard Oral Success". The success events in subsequent cases will also allow them to write the progress once.
 */
const mounted: ReactTestRenderer[] = [];
afterEach(() => {
  act(() => {
    for (const renderer of mounted.splice(0)) renderer.unmount();
  });
});

function render(locale: DisplayLocale = 'en-US', onExit?: () => void): ReactTestRenderer {
  let renderer!: ReactTestRenderer;
  act(() => {
    renderer = create(
      <LocaleProvider locale={locale}>
        <OnboardingScreen onExit={onExit} />
      </LocaleProvider>,
    );
  });
  mounted.push(renderer);
  return renderer;
}

function texts(root: ReactTestInstance): string[] {
  return root
    .findAll((node) => String(node.type) === 'Text')
    .flatMap((node) => React.Children.toArray(node.props.children as React.ReactNode))
    .filter((child): child is string => typeof child === 'string');
}

function pressables(root: ReactTestInstance, role: string): ReactTestInstance[] {
  return root.findAll(
    (node) => String(node.type) === 'Pressable' && node.props.accessibilityRole === role,
  );
}

function keyboardRow(root: ReactTestInstance, id: string): ReactTestInstance {
  const item = catalogItem(id)!;
  const row = pressables(root, 'checkbox').find((node) =>
    String(node.props.accessibilityLabel).startsWith(item.name),
  );
  if (!row) throw new Error(`找不到键盘行：${id}`);
  return row;
}

function listedKeyboards(root: ReactTestInstance): string[] {
  return pressables(root, 'checkbox')
    .map(
      (node) =>
        KEYBOARD_CATALOG.find(
          (item) =>
            String(node.props.accessibilityLabel).startsWith(`${item.name} `) ||
            node.props.accessibilityLabel === item.name,
        )?.entry.id,
    )
    .filter((id): id is string => Boolean(id));
}

function checked(root: ReactTestInstance): string[] {
  return listedKeyboards(root).filter(
    (id) => keyboardRow(root, id).props.accessibilityState.checked,
  );
}

function button(root: ReactTestInstance, label: string): ReactTestInstance | undefined {
  return pressables(root, 'button').find((node) => node.props.accessibilityLabel === label);
}

function press(target: ReactTestInstance | undefined): void {
  if (!target) throw new Error('目标不存在');
  act(() => target.props.onPress());
}

function keyboardActions(): unknown[] {
  return probes.dispatch.mock.calls
    .map(([action]) => action)
    .filter((action: { type: string }) => action.type.startsWith('keyboard-'));
}

/** Add typing keyboard steps: Confirm the keyboard list before writing, skip the list if not needed. */
describe('引导的添加打字键盘步骤', () => {
  beforeEach(() => {
    probes.dispatch.mockClear();
    probes.keyboards = [VOICE_KEYBOARD];
    probes.progress = ONBOARDING_STEPS.typingKeyboards;
    probes.systemLocale = 'zh-CN';
  });

  it('全新安装预选英文与简体拼音，确认后按目录顺序加入切换条并前进', () => {
    const renderer = render();

    expect(checked(renderer.root)).toEqual([ENGLISH, PINYIN]);

    press(button(renderer.root, 'Continue'));

    expect(keyboardActions()).toEqual([
      { type: 'keyboard-add', entry: catalogItem(ENGLISH)!.entry },
      { type: 'keyboard-add', entry: catalogItem(PINYIN)!.entry },
    ]);
    expect(probes.dispatch).toHaveBeenCalledWith({
      type: 'patch-device',
      patch: { onboardingStep: ONBOARDING_STEPS.typingKeyboards + 1, onboardingOwnerId: 'u1' },
    });
  });

  it('跳过不改键盘列表，只推进引导', () => {
    const renderer = render();
    press(button(renderer.root, 'Skip'));

    expect(keyboardActions()).toEqual([]);
    expect(probes.dispatch).toHaveBeenCalledWith({
      type: 'patch-device',
      patch: { onboardingStep: ONBOARDING_STEPS.typingKeyboards + 1, onboardingOwnerId: 'u1' },
    });
  });

  it('取消勾选的推荐不加入；繁体系统只预选英文', () => {
    const renderer = render();
    press(keyboardRow(renderer.root, PINYIN));

    expect(checked(renderer.root)).toEqual([ENGLISH]);
    press(button(renderer.root, 'Continue'));

    expect(keyboardActions()).toEqual([
      { type: 'keyboard-add', entry: catalogItem(ENGLISH)!.entry },
    ]);

    probes.systemLocale = 'zh-TW';

    expect(checked(render().root)).toEqual([ENGLISH]);
  });

  it('只列推荐项；其余键盘经「添加新键盘」从全目录面板挑，挑中即进列表并勾上', () => {
    const renderer = render();

    expect(listedKeyboards(renderer.root)).toEqual([ENGLISH, PINYIN]);
    press(button(renderer.root, 'Add new keyboard'));
    const german = 'ime:de-DE:qwertz';
    const option = pressables(renderer.root, 'button').find((node) =>
      String(node.props.accessibilityLabel).startsWith(catalogItem(german)!.name),
    );
    press(option);

    expect(listedKeyboards(renderer.root)).toEqual([ENGLISH, PINYIN, german]);
    expect(checked(renderer.root)).toEqual([ENGLISH, PINYIN, german]);
    press(button(renderer.root, 'Continue'));

    expect(keyboardActions()).toContainEqual({
      type: 'keyboard-add',
      entry: catalogItem(german)!.entry,
    });
  });
});

/** The Privacy Page and Desktop Guidance share the same set of commitments: three items are taken from the privacy section on the website homepage, and no additional set is provided. */
/** Common spoken language steps: It is recommended to use the HeroUI Chip, which is removable with the selected language. */
describe('引导首尾的品牌与语音操作', () => {
  beforeEach(() => {
    probes.platformInfo = null;
  });
  it.each([
    ['zh-CN', '点一下 · 开始说', '再点一下 · 停止', '按下说话，不必打字'],
    ['zh-TW', '點一下 · 開始說', '再點一下 · 停止', '按下說話，不必打字'],
    ['en-US', 'Tap to speak', 'Tap again to stop', 'Press, say, don’t type'],
  ] as const)('%s 使用同一组起停说明与官网结语', (locale, start, stop, title) => {
    probes.progress = ONBOARDING_STEPS.intro;
    const intro = render(locale).root;
    expect(texts(intro)).toEqual(expect.arrayContaining([start, stop]));
    probes.progress = ONBOARDING_STEPS.finish;
    const finish = render(locale).root;
    expect(finish.findByType(BrandMark).props.size).toBe(62);
    expect(texts(finish)).toContain(title);
    expect(
      finish.findAll(
        (node) =>
          String(node.type) === 'Image' && String(node.props.source).endsWith('ridge-footer.png'),
      ),
    ).toHaveLength(1);
  });
});

describe('引导的常用口述语言步骤', () => {
  beforeEach(() => {
    probes.progress = ONBOARDING_STEPS.spokenLanguage;
    probes.platformInfo = null;
    probes.updatePreferences.mockClear();
  });

  it('推荐语言是带线性叉的 accent 软底 Chip，不用 Unicode「×」凑；点按即移除', () => {
    const root = render().root;
    const chips = root.findAll(
      (node) => String(node.type) === 'Pressable' && node.props.accessibilityHint === 'Remove',
    );

    expect(chips).toHaveLength(2);
    const labels = texts(root).filter((text) => text.includes('Recommended'));

    expect(labels).toEqual(['Chinese · Recommended', 'English · Recommended']);
    expect(texts(root).join('\n')).not.toContain('×');
    for (const chip of chips) {
      expect(
        chip.findAll((node) => node.type === Icon && node.props.name === 'close'),
      ).toHaveLength(1);
    }
    press(chips[0]);

    expect(texts(root).filter((text) => text.includes('Recommended'))).toEqual([
      'English · Recommended',
    ]);
  });

  it('语言面板按已显示的推荐值计数和勾选，移除后不再自动补入', () => {
    const root = render('zh-CN').root;
    press(button(root, '选择常用语言'));
    const selectedLanguages = () =>
      pressables(root, 'checkbox')
        .filter((option) => option.props.accessibilityState.checked)
        .map((option) => option.props.accessibilityLabel);
    expect(selectedLanguages()).toEqual(expect.arrayContaining(['中文', '英语']));
    expect(texts(root)).toContain('最多选择 3 种 · 当前 2/3');
    const chinese = pressables(root, 'checkbox').find(
      (option) => option.props.accessibilityLabel === '中文',
    );
    press(chinese);
    expect(selectedLanguages()).toEqual(['英语']);
    expect(texts(root)).toContain('最多选择 3 种 · 当前 1/3');
    press(button(root, '继续'));
    expect(probes.updatePreferences).toHaveBeenCalledWith({ spokenLanguages: ['en'] });
  });

  it('「继续」与其他步骤一样贴底：选择面板不在页首页尾之间多占一格', () => {
    const root = render().root;
    const page = root.find(
      (node) =>
        String(node.type) === 'View' && node.props.style?.justifyContent === 'space-between',
    );

    expect(page.children).toHaveLength(2);
    const [, last] = page.children as ReactTestInstance[];

    expect(
      last!.findAll(
        (node) => String(node.type) === 'Pressable' && node.props.accessibilityLabel === 'Continue',
      ),
    ).toHaveLength(1);
  });
});

/** Translation Practice Page: Follow the Typeless mobile translation page, allowing only the translation run to be recognized. */
describe('引导的翻译练习页', () => {
  beforeEach(() => resetPractice(ONBOARDING_STEPS.translationPractice));

  it('WhatsApp 空练习框自动聚焦，说明里画出语音键并给一句短样例；挂的是翻译教学标记', async () => {
    const renderer = render('zh-CN');
    await flush();
    const input = practiceInput(renderer.root);

    expect(input.props.autoFocus).toBe(true);
    expect(input.props.value).toBe('');
    expect(texts(renderer.root)).toContain('WhatsApp');
    expect(texts(renderer.root)).toContain('我大约 10 分钟后就到。');
    expect(texts(renderer.root).join('')).toContain('上滑到目标语言后松开');
    expect(
      renderer.root.findAll(
        (node) =>
          String(node.type) === 'Image' && String(node.props.source).includes('keyboard/icons/mic'),
      ),
    ).toHaveLength(1);
    expect(probes.setOnboardingCoach).toHaveBeenCalledWith('translation');
  });

  it('点按口述或指令的成功都不算；翻译成功即写入进度并放行', () => {
    const renderer = render();
    keyboardRun('dictation');
    keyboardRun('command');

    expect(button(renderer.root, 'Continue')).toBeUndefined();
    expect(probes.dispatch).not.toHaveBeenCalled();
    keyboardRun('translation');

    expect(probes.dispatch).toHaveBeenCalledWith({
      type: 'patch-device',
      patch: { onboardingStep: ONBOARDING_STEPS.translationPractice + 1, onboardingOwnerId: 'u1' },
    });
    expect(isDisabled(button(renderer.root, 'Continue'))).toBe(false);
  });

  it('去指令练习不收键盘：下一页同样聚焦练习框', () => {
    const renderer = render();
    keyboardRun('translation');
    press(button(renderer.root, 'Continue'));

    expect(probes.dismissKeyboard).not.toHaveBeenCalled();
    expect(texts(renderer.root).join(' ')).toContain(
      "Write a message telling Anna I'll be ten minutes late.",
    );
  });
});

/** Translation step for the target language: The recommendations are just placeholder values. You need to click “Continue” to actually save them to your account. */
describe('引导的翻译目标语言步骤', () => {
  beforeEach(() => {
    probes.progress = ONBOARDING_STEPS.translationLanguage;
    probes.platformInfo = null;
    probes.updatePreferences.mockClear();
  });

  it('紧跟口述练习，在翻译练习之前（与 Typeless 同序）', () => {
    expect(ONBOARDING_STEPS.translationLanguage).toBe(ONBOARDING_STEPS.practice + 1);
    expect(ONBOARDING_STEPS.translationPractice).toBe(ONBOARDING_STEPS.translationLanguage + 1);
  });

  it('选了目标语言点继续进入翻译练习；一种都没选连翻译练习一起越过', () => {
    probes.dispatch.mockClear();
    press(button(render().root, 'Continue'));

    expect(probes.dispatch).toHaveBeenCalledWith({
      type: 'patch-device',
      patch: { onboardingStep: ONBOARDING_STEPS.translationLanguage + 1, onboardingOwnerId: 'u1' },
    });

    probes.dispatch.mockClear();
    const root = render().root;
    press(
      root.findAll(
        (node) =>
          node.props.accessibilityLabel === 'Remove English (United States)' &&
          typeof node.props.onPress === 'function',
      )[0],
    );
    press(button(root, 'Continue'));

    expect(probes.dispatch).toHaveBeenCalledWith({
      type: 'patch-device',
      patch: { onboardingStep: ONBOARDING_STEPS.translationPractice + 1, onboardingOwnerId: 'u1' },
    });
  });

  it('未确认时预填推荐；移除后点继续，把当前列表一次写入账户偏好', () => {
    const root = render().root;

    expect(texts(root)).toContain('English (United States)');
    expect(probes.updatePreferences).not.toHaveBeenCalled();
    press(button(root, 'Continue'));

    expect(probes.updatePreferences).toHaveBeenCalledWith({ translationLanguages: ['en-US'] });
  });

  it('清空也是一种确认：写入空列表', () => {
    const root = render().root;
    const removeButtons = () =>
      root.findAll(
        (node) =>
          node.props.accessibilityLabel === 'Remove English (United States)' &&
          typeof node.props.onPress === 'function',
      );
    press(removeButtons()[0]);
    // It returns to the candidate list of add panels, and there is no remove button in the selected list.
    expect(removeButtons()).toHaveLength(0);
    press(button(root, 'Continue'));

    expect(probes.updatePreferences).toHaveBeenCalledWith({ translationLanguages: [] });
  });
});

function isDisabled(target: ReactTestInstance | undefined): boolean {
  if (!target) throw new Error('目标不存在');
  return Boolean(target.props.disabled);
}

function practiceInput(root: ReactTestInstance): ReactTestInstance {
  return root.find((node) => String(node.type) === 'TextInput' && node.props.multiline === true);
}

/** The successful termination of the keyboard run was achieved in the host app (iOS host app delivery, Android IME input into this App's input fields). */
function keyboardRun(mode: 'dictation' | 'translation' | 'command'): void {
  act(() => {
    for (const listener of [...probes.keyboardRunListeners]) listener(mode);
  });
}

it('allows provider selection before the first practice without advancing progress', async () => {
  resetPractice(ONBOARDING_STEPS.spokenLanguage);
  const renderer = render();
  await act(async () => {
    await Promise.resolve();
  });
  expect(probes.getSpeechProviders).toHaveBeenCalledWith('session');
  const row = renderer.root
    .findAllByType(Row)
    .find((item) => item.props.title === 'mobile.settings.speech.priority')!;
  act(() => row.props.onPress());
  act(() => renderer.root.findByType(RadioList).props.onChange('bailian'));
  expect(probes.updatePreferences).toHaveBeenCalledWith({ speechProvider: 'bailian' });
  expect(probes.dispatch).not.toHaveBeenCalled();
});

function resetPractice(step: number): void {
  probes.dispatch.mockClear();
  probes.dismissKeyboard.mockClear();
  probes.showKeyboardPicker.mockClear();
  probes.setOnboardingCoach.mockClear();
  probes.currentKeyboard = 'pressay';
  probes.keyboards = [VOICE_KEYBOARD];
  probes.progress = step;
  probes.os = 'ios';
  probes.platformInfo = null;
  probes.appState = 'active';
  probes.keyboardRunListeners.clear();
  vi.stubGlobal('__DEV__', false);
}

/** Practice Page: Identical to Typeless, no voice keys on this page. Use the voice keys on the keyboard to operate. */
describe('引导的口述练习页', () => {
  beforeEach(() => resetPractice(ONBOARDING_STEPS.practice));

  it('replays without changing completed onboarding or saving a default language', () => {
    probes.progress = ONBOARDING_STEPS.finish;
    probes.updatePreferences.mockClear();
    const exit = vi.fn();
    const renderer = render('en-US', exit);
    keyboardRun('dictation');
    press(button(renderer.root, 'Continue'));
    press(button(renderer.root, 'Continue'));
    press(button(renderer.root, 'Skip'));
    expect(exit).toHaveBeenCalledOnce();
    expect(probes.dispatch).not.toHaveBeenCalled();
    expect(probes.updatePreferences).not.toHaveBeenCalled();
  });

  it.each([
    [ONBOARDING_STEPS.practice, 'Tap the voice key,'],
    [ONBOARDING_STEPS.translationPractice, 'Hold the voice key,'],
    [ONBOARDING_STEPS.commandPractice, 'Tap the Write for me key,'],
  ] as const)('练习 %s 把句中图标替换为完整的英文读屏文本', (step, prefix) => {
    resetPractice(step);
    const root = render().root;
    const instructions = root.findAll(
      (node) =>
        String(node.type) === 'Text' && String(node.props.accessibilityLabel).startsWith(prefix),
    );
    expect(instructions).toHaveLength(1);
    expect(instructions[0]!.props.accessibilityLabel).not.toContain('{key}');
  });

  it('页内没有语音键：进页即聚焦空练习框弹出键盘，说明里画出键盘语音键', () => {
    const renderer = render('zh-CN');
    const input = practiceInput(renderer.root);

    expect(input.props.autoFocus).toBe(true);
    expect(input.props.value).toBe('');
    expect(input.props.showSoftInputOnFocus).toBeUndefined();
    expect(
      renderer.root.findAll(
        (node) =>
          String(node.type) === 'Image' && String(node.props.source).includes('keyboard/icons/mic'),
      ),
    ).toHaveLength(1);
    // Move items according to the Typeless moving port description page: description sentences, Gmail practice boxes, and local backup examples.
    expect(texts(renderer.root).join('')).toContain('阅读下面的消息');
    expect(texts(renderer.root)).toContain('Gmail');
    expect(texts(renderer.root)).toContain(
      '嗨 Anna，这是我的购物清单，香蕉、燕麦奶、白巧克力……哦，其实是黑巧克力。谢谢，Jack。',
    );
    expect(practiceInput(renderer.root).props.placeholder).toBeUndefined();
  });

  it('键盘成功前只显示「跳过」，手打不会切换，成功后只显示「继续」', () => {
    const renderer = render();

    expect(button(renderer.root, 'Continue')).toBeUndefined();
    expect(isDisabled(button(renderer.root, 'Skip'))).toBe(false);
    const action = () =>
      renderer.root
        .findAllByType(Button)
        .filter((node) => ['跳过', '继续'].includes(node.props.label));

    expect(action().map((node) => node.props.variant)).toEqual(['ghost']);

    act(() => practiceInput(renderer.root).props.onChangeText('typed by hand'));

    expect(button(renderer.root, 'Continue')).toBeUndefined();

    keyboardRun('dictation');

    expect(button(renderer.root, 'Skip')).toBeUndefined();
    expect(isDisabled(button(renderer.root, 'Continue'))).toBe(false);
    expect(action().map((node) => node.props.variant)).toEqual(['primary']);
    // Typeless: The same result description: A light-colored, bold prefix followed by a sentence describing what it does for you.
    expect(texts(renderer.root)).toEqual(
      expect.arrayContaining(['Watch as Pressay', 'auto-formats the email for you.']),
    );
  });

  it('进度条与动作在页首同一行；成功后原位切换，样例收起', () => {
    const renderer = render('zh-CN');

    expect(renderer.root.findAll((node) => String(node.type) === 'KeyboardInsetView')).toHaveLength(
      1,
    );
    // Only the instructions and examples are within the scrolling area, while the practice boxes and actions remain fixed.
    const scroll = renderer.root.findAll((node) => String(node.type) === 'ScrollView');

    expect(scroll).toHaveLength(1);
    expect(scroll[0]!.findAll((node) => node.props.accessibilityLabel === '跳过')).toHaveLength(0);
    expect(scroll[0]!.findAll((node) => String(node.type) === 'TextInput')).toHaveLength(0);
    expect(practiceInput(renderer.root).props.returnKeyType).toBeUndefined();
    expect(texts(renderer.root)).not.toContain('口述');
    expect(texts(renderer.root).join('')).toContain('阅读下面的消息');
    const sample =
      '嗨 Anna，这是我的购物清单，香蕉、燕麦奶、白巧克力……哦，其实是黑巧克力。谢谢，Jack。';

    expect(texts(renderer.root)).toContain(sample);
    const header = () =>
      renderer.root.findAll(
        (node) =>
          String(node.type) === 'View' &&
          node.props.style?.flexDirection === 'row' &&
          node.findAllByType(Progress).length === 1,
      );

    expect(header()).toHaveLength(1);
    const before = header()[0]!.findByType(Button);

    expect(before.props.label).toBe('跳过');
    expect(before.props.style.minHeight).toBe(44);

    keyboardRun('dictation');
    const after = header()[0]!.findByType(Button);

    expect(after.props.label).toBe('继续');
    expect(after.props.style).toEqual(before.props.style);
    const shown = texts(renderer.root);

    expect(shown).toEqual(expect.arrayContaining(['看看 Pressay', '自动为你格式化电子邮件。']));
    expect(shown.join('')).not.toContain('阅读下面的消息');
    expect(shown).not.toContain(sample);
    // Instructions: Replace the entire scrolling area, filling the practice box to the same height as the scrolling area.
    expect(renderer.root.findAll((node) => String(node.type) === 'ScrollView')).toHaveLength(0);
    const grownInput = Object.assign(
      {},
      ...[practiceInput(renderer.root).props.style].flat(2).filter(Boolean),
    ) as { flex?: number };

    expect(grownInput.flex).toBe(1);
  });

  it('模式不符或主 App 不在前台到达的终态都不算', () => {
    const renderer = render();
    keyboardRun('command');
    probes.appState = 'background';
    keyboardRun('dictation');

    expect(button(renderer.root, 'Continue')).toBeUndefined();
    expect(probes.dispatch).not.toHaveBeenCalled();
  });

  for (const step of [
    ONBOARDING_STEPS.practice,
    ONBOARDING_STEPS.translationPractice,
    ONBOARDING_STEPS.commandPractice,
  ]) {
    it(`正式版跳过练习 ${step} 会持久化下一步，无需键盘语音结果`, () => {
      resetPractice(step);
      vi.stubGlobal('__DEV__', false);
      const renderer = render();
      press(button(renderer.root, 'Skip'));

      expect(probes.dispatch).toHaveBeenCalledWith({
        type: 'patch-device',
        patch: { onboardingStep: step + 1, onboardingOwnerId: 'u1' },
      });
    });
  }

  // Align Typeless Mobile: Write completion progress upon success, do not continue if not equal to point.
  it('键盘口述成功即写入进度；进度涨了页面仍停在练习页', () => {
    const renderer = render();
    keyboardRun('dictation');

    expect(probes.dispatch).toHaveBeenCalledWith({
      type: 'patch-device',
      patch: { onboardingStep: ONBOARDING_STEPS.practice + 1, onboardingOwnerId: 'u1' },
    });

    probes.progress = ONBOARDING_STEPS.practice + 1;
    act(() =>
      renderer.update(
        <LocaleProvider locale="en-US">
          <OnboardingScreen />
        </LocaleProvider>,
      ),
    );

    expect(texts(renderer.root)).toContain('Gmail');
    expect(isDisabled(button(renderer.root, 'Continue'))).toBe(false);
  });

  it('完成后在本页再练一次：不重复写进度', () => {
    const renderer = render();
    keyboardRun('dictation');
    probes.progress = ONBOARDING_STEPS.practice + 1;
    act(() =>
      renderer.update(
        <LocaleProvider locale="en-US">
          <OnboardingScreen />
        </LocaleProvider>,
      ),
    );
    keyboardRun('dictation');

    expect(probes.dispatch).toHaveBeenCalledTimes(1);
  });

  it('口述练习之后是翻译目标语言页：不是练习页，继续时收起键盘', () => {
    const renderer = render();
    keyboardRun('dictation');
    press(button(renderer.root, 'Continue'));

    expect(probes.dismissKeyboard).toHaveBeenCalled();
    expect(texts(renderer.root)).toContain('Continue');
  });

  it('当前输入法不是 Pressay：整页换成切换页，输入框自动聚焦让键盘留在屏上；切回即回到练习', async () => {
    vi.useFakeTimers();
    try {
      probes.currentKeyboard = 'other';
      const renderer = render();
      await flush();

      expect(texts(renderer.root)).toContain('Switch keyboards to activate Pressay.');
      expect(
        renderer.root.findAll(
          (node) => String(node.type) === 'TextInput' && node.props.multiline === true,
        ),
      ).toHaveLength(0);
      expect(renderer.root.find((node) => String(node.type) === 'TextInput').props.autoFocus).toBe(
        true,
      );
      probes.currentKeyboard = 'pressay';
      act(() => {
        vi.advanceTimersByTime(1_000);
      });
      await flush();

      expect(practiceInput(renderer.root).props.autoFocus).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('Android 切换页给出打开系统输入法选择器的按钮', async () => {
    probes.os = 'android';
    probes.currentKeyboard = 'other';
    const renderer = render();
    await flush();
    press(button(renderer.root, 'Switch keyboard'));

    expect(probes.showKeyboardPicker).toHaveBeenCalledTimes(1);
  });

  it('读不到当前输入法时不打断练习', async () => {
    probes.currentKeyboard = 'unknown';
    const renderer = render();
    await flush();

    expect(practiceInput(renderer.root).props.autoFocus).toBe(true);
  });

  it('练习页给键盘挂口述教学标记，拿到结果即撤掉', async () => {
    render();
    await flush();

    expect(probes.setOnboardingCoach).toHaveBeenCalledWith('dictation');
    probes.setOnboardingCoach.mockClear();
    keyboardRun('dictation');
    await flush();

    expect(probes.setOnboardingCoach).toHaveBeenCalledWith(null);
    expect(probes.setOnboardingCoach).not.toHaveBeenCalledWith('dictation');
  });
});

/** Instruction Practice Page: Select a segment from the practice box provided in the original text, speak the instructions using keyboard voice, and the keyboard will directly cover the selected area. */
describe('引导的指令练习页', () => {
  beforeEach(() => resetPractice(ONBOARDING_STEPS.commandPractice));

  it('进页即挂指令教学标记：不以选区为前提', async () => {
    render();
    await flush();

    expect(probes.setOnboardingCoach).toHaveBeenCalledWith('command');
  });

  it('移动端引导顺序中指令练习紧跟翻译练习', () => {
    expect(ONBOARDING_STEPS.commandPractice).toBe(ONBOARDING_STEPS.translationPractice + 1);
  });

  it('WhatsApp 练习框进页为空、可编辑并自动聚焦；直接显示操作句与一句写作要求，不要求先选中', () => {
    const renderer = render('zh-CN');
    const input = practiceInput(renderer.root);

    expect(input.props.value).toBe('');
    expect(input.props.autoFocus).toBe(true);
    expect(input.props.editable).toBeUndefined();
    const shown = texts(renderer.root);

    expect(shown).toContain('WhatsApp');
    expect(shown).toContain('帮我写一条消息，告诉 Anna 我会晚到十分钟。');
    expect(shown.join('')).toContain('说出下面的要求');
    expect(shown.join('')).not.toContain('选中');
    expect(
      renderer.root.findAll(
        (node) =>
          String(node.type) === 'Image' &&
          String(node.props.source).includes('keyboard/icons/write'),
      ),
    ).toHaveLength(1);
    for (const label of ['快速练习', '然后说', '指令']) expect(shown).not.toContain(label);
  });

  it('只认键盘指令 run：口述不算；指令成功即放行并写入进度', () => {
    const renderer = render();
    keyboardRun('dictation');

    expect(button(renderer.root, 'Continue')).toBeUndefined();

    keyboardRun('command');

    expect(isDisabled(button(renderer.root, 'Continue'))).toBe(false);
    // Same formatting as the spoken page.
    expect(texts(renderer.root).join(' ')).toContain('writes it for you, just as you asked.');
    expect(probes.dispatch).toHaveBeenCalledWith({
      type: 'patch-device',
      patch: { onboardingStep: ONBOARDING_STEPS.commandPractice + 1, onboardingOwnerId: 'u1' },
    });
  });

  it('练习框内容由键盘写，页面只跟随：改写后的文字原样留在框里', () => {
    const renderer = render();
    act(() => practiceInput(renderer.root).props.onChangeText('Here is the product information.'));

    expect(practiceInput(renderer.root).props.value).toBe('Here is the product information.');
  });

  it('离开练习进入结束页即收起键盘', () => {
    const renderer = render();
    keyboardRun('command');
    press(button(renderer.root, 'Continue'));

    expect(probes.dismissKeyboard).toHaveBeenCalled();
  });
});

async function flush(): Promise<void> {
  await act(async () => {
    for (let index = 0; index < 6; index += 1) await Promise.resolve();
  });
}

function progressValue(root: ReactTestInstance): number {
  return root.find((node) => node.type === Progress).props.value as number;
}

function advancedTo(step: number): boolean {
  return probes.dispatch.mock.calls.some(
    ([action]) =>
      (action as { type: string; patch?: { onboardingStep?: number } }).patch?.onboardingStep ===
      step,
  );
}

/** Permission phase is the same as Typeless: Proceed automatically upon fulfillment, without the states of "authorized," "continue," or return. */
describe('引导的权限阶段', () => {
  const granted = {
    microphone: 'granted',
    keyboardEnabled: true,
    keyboardSelected: true,
    keyboardFullAccess: true,
    keyboardLastSeenAt: 0,
  };

  beforeEach(() => {
    probes.dispatch.mockClear();
    probes.keyboards = [VOICE_KEYBOARD];
    probes.os = 'ios';
    probes.platformInfo = null;
    probes.appStateListener = null;
    // The practice group will keep the current input method probe in 'other/unknown'; it will not be reset in a random order, and the practice page will be treated as if the keyboard has been cut off.
    probes.currentKeyboard = 'pressay';
    // The current input method only reads on the front end: Other test cases may leave the app in the background.
    probes.appState = 'active';
  });

  it.each(['ios', 'android', 'harmony'] as const)(
    '%s 用户授权键盘前打开说明可见选区、口述前后文和写入后学词范围，只有 iOS 说明临时文件',
    async (os) => {
      probes.os = os;
      probes.showAlert.mockClear();
      const ios = os === 'ios';
      probes.progress = ios ? ONBOARDING_STEPS.fullAccess : ONBOARDING_STEPS.addKeyboard;
      probes.platformInfo = {
        ...granted,
        keyboardEnabled: ios,
        keyboardSelected: false,
        keyboardFullAccess: false,
      };
      const renderer = render('zh-CN');
      await flush();
      press(button(renderer.root, ios ? '为什么需要完全访问？' : '键盘会读取哪些文字？'));
      expect(probes.showAlert).toHaveBeenCalledOnce();
      const body = probes.showAlert.mock.calls[0]![1] as string;
      for (const fact of [
        '当前输入框的前后文',
        '选中文字',
        '写回前再次核对',
        '普通口述直接写入',
        '修改前后的局部文字',
        '短输入框',
      ])
        expect(body).toContain(fact);
      expect(body.includes('受保护的临时文件')).toBe(ios);
    },
  );

  it('麦克风：点一次按钮弹系统授权，授权即自动进入下一项', async () => {
    probes.progress = ONBOARDING_STEPS.microphone;
    probes.platformInfo = { ...granted, microphone: 'not-determined', keyboardEnabled: false };
    const renderer = render('zh-CN');
    await flush();

    expect(texts(renderer.root)).toContain('开启麦克风权限');
    expect(button(renderer.root, '返回')).toBeUndefined();

    await act(async () => {
      await button(renderer.root, '继续')?.props.onPress();
    });
    await flush();

    expect(advancedTo(ONBOARDING_STEPS.microphone + 1)).toBe(true);
    expect(texts(renderer.root)).not.toContain('麦克风已允许');
    renderer.unmount();
  });

  it('从设置回来键盘已添加：越过添加键盘，停在完全访问页；开启即越过切换步直达添加打字键盘（iOS 无固定切换步）', async () => {
    // New users have just added a keyboard in the settings, but the system keyboard is still used. The iOS boot screen still doesn't switch pages, and it only pops up during practice.
    probes.currentKeyboard = 'other';
    probes.progress = ONBOARDING_STEPS.addKeyboard;
    probes.platformInfo = {
      ...granted,
      keyboardEnabled: false,
      keyboardSelected: false,
      keyboardFullAccess: false,
    };
    const renderer = render('zh-CN');
    await flush();
    press(button(renderer.root, '添加 Pressay 键盘'));

    expect(probes.openKeyboardSettings).toHaveBeenCalled();

    probes.platformInfo = { ...probes.platformInfo, keyboardEnabled: true };
    await act(async () => {
      probes.appStateListener?.('active');
    });
    await flush();

    expect(advancedTo(ONBOARDING_STEPS.fullAccess)).toBe(true);
    expect(advancedTo(ONBOARDING_STEPS.switchKeyboard)).toBe(false);
    expect(texts(renderer.root)).toContain('允许完全访问');

    probes.platformInfo = { ...probes.platformInfo, keyboardFullAccess: true };
    await act(async () => {
      probes.appStateListener?.('active');
    });
    await flush();

    expect(advancedTo(ONBOARDING_STEPS.typingKeyboards)).toBe(true);
    expect(texts(renderer.root)).not.toContain('切换键盘以激活 Pressay。');
    expect(texts(renderer.root)).toContain('添加打字键盘');
    renderer.unmount();
  });

  it('权限读数回来之前不画权限页：系统可能早已满足，画出来紧接着就前进等于闪一下', async () => {
    probes.progress = ONBOARDING_STEPS.microphone;
    probes.platformInfo = null;
    const renderer = render('zh-CN');
    await flush();

    expect(texts(renderer.root)).not.toContain('允许麦克风访问');
    renderer.unmount();
  });

  it('iOS 进度停在切换步也直接越过，切换页从不显示', async () => {
    probes.progress = ONBOARDING_STEPS.switchKeyboard;
    probes.currentKeyboard = 'other';
    probes.platformInfo = { ...granted, keyboardLastSeenAt: 0 };
    const renderer = render('zh-CN');

    expect(texts(renderer.root)).not.toContain('切换键盘以激活 Pressay。');

    await flush();

    expect(advancedTo(ONBOARDING_STEPS.typingKeyboards)).toBe(true);
    expect(texts(renderer.root)).not.toContain('切换键盘以激活 Pressay。');
    renderer.unmount();
  });

  it('Android 权限阶段仍有切换步：没切为当前输入法时显示，不前进', async () => {
    probes.os = 'android';
    probes.progress = ONBOARDING_STEPS.switchKeyboard;
    probes.platformInfo = { ...granted, keyboardSelected: false };
    const renderer = render('zh-CN');
    await flush();

    expect(texts(renderer.root)).toContain('切换到 Pressay');
    expect(advancedTo(ONBOARDING_STEPS.typingKeyboards)).toBe(false);
    renderer.unmount();
  });

  it('requires full experience mode on HarmonyOS even when the keyboard is already selected', async () => {
    probes.os = 'harmony';
    probes.progress = ONBOARDING_STEPS.addKeyboard;
    probes.platformInfo = { ...granted, keyboardFullAccess: false };
    const renderer = render('zh-CN');
    await flush();
    expect(advancedTo(ONBOARDING_STEPS.fullAccess)).toBe(false);
    expect(texts(renderer.root).join('')).toContain('完整体验模式');
    probes.platformInfo = { ...granted };
    act(() => probes.appStateListener?.('active'));
    await flush();
    expect(advancedTo(ONBOARDING_STEPS.fullAccess)).toBe(true);
  });

  it('HarmonyOS shows the checked Pressay input method above the globe until selected', async () => {
    probes.os = 'harmony';
    probes.progress = ONBOARDING_STEPS.switchKeyboard;
    probes.platformInfo = { ...granted, keyboardSelected: false };
    const renderer = render('zh-CN');
    await flush();

    const diagram = renderer.root.findByType(GlobeMenuArt);
    expect(texts(diagram).slice(-3)).toEqual(['简体中文', 'Pressay', 'English (US)']);
    expect(texts(diagram)).not.toContain('键盘设置…');
    expect(texts(diagram)).toContain('换行');
    expect(diagram.findByProps({ name: 'globe' })).toBeDefined();
    const check = diagram.findByProps({ name: 'check' });
    expect(texts(check.parent!)).toEqual(['Pressay']);
    expect(advancedTo(ONBOARDING_STEPS.typingKeyboards)).toBe(false);
  });

  it('练习时弹出的切换页：完全访问被关掉时就地提示去设置', async () => {
    probes.progress = ONBOARDING_STEPS.practice;
    probes.currentKeyboard = 'other';
    probes.platformInfo = { ...granted, keyboardFullAccess: false };
    const renderer = render('zh-CN');
    await flush();

    expect(texts(renderer.root)).toContain('切换键盘以激活 Pressay。');
    expect(texts(renderer.root)).toContain('还没有完全访问');
    const diagram = renderer.root.findByType(GlobeMenuArt);
    expect(diagram.props.compact).toBe(true);
    expect(texts(diagram)).toEqual(['键盘设置…', 'English (US)', 'Pressay']);
    expect(diagram.findByType(Icon).props.name).toBe('globe');
    const scroll = renderer.root.find((node) => String(node.type) === 'ScrollView');
    expect(button(scroll, '前往设置')).toBeUndefined();
    press(button(renderer.root, '前往设置'));
    expect(probes.openKeyboardSettings).toHaveBeenCalledWith('fullAccess', expect.anything());
    renderer.unmount();
  });

  it('Android 没有完全访问页，进度条按本平台的步骤计数', async () => {
    probes.os = 'android';
    // Serial number 0 is a reserved space left by the agreement page: The progress is still paused on the device above it, and the progress bar does not count it.
    probes.progress = ONBOARDING_STEPS.privacy;
    const renderer = render('zh-CN');

    expect(progressValue(renderer.root)).toBeCloseTo(1 / (ONBOARDING_STEP_COUNT - 2));
    renderer.unmount();
  });

  // Re-register with the original email as a new account: The progress of the old account on the device should not be directly sent to the last page, and should not be marked as completed with a single click.
  it.each(['ios', 'android'] as const)(
    '别的账户留下的进度不沿用：新账户从第一步开始，本账户照常续接（%s）',
    (os) => {
      probes.os = os;
      const first = 1 / (ONBOARDING_STEP_COUNT - 2);
      for (const [progress, owner, expected] of [
        [ONBOARDING_STEP_COUNT, 'deleted-owner', first],
        [ONBOARDING_STEPS.practice, 'deleted-owner', first],
        // Legacy ownership: What has been completed can only belong to others, starting from scratch; what has not been completed is paused during the account's journey, and can be continued.
        [ONBOARDING_STEP_COUNT, null, first],
        [ONBOARDING_STEPS.typingKeyboards, null, null],
        [ONBOARDING_STEPS.typingKeyboards, 'u1', null],
      ] as const) {
        probes.dispatch.mockClear();
        probes.updatePreferences.mockClear();
        probes.progress = progress;
        probes.progressOwner = owner;
        const renderer = render('zh-CN');
        if (expected === null) expect(progressValue(renderer.root)).toBeGreaterThan(first);
        else expect(progressValue(renderer.root)).toBeCloseTo(expected);
        expect(probes.updatePreferences).not.toHaveBeenCalled();
        renderer.unmount();
      }
      probes.progressOwner = undefined;
    },
  );

  it('顶部仅显示进度条和练习操作，没有计数、字标与返回，引导只能向前', () => {
    for (const step of [
      ONBOARDING_STEPS.typingKeyboards,
      ONBOARDING_STEPS.practice,
      ONBOARDING_STEPS.commandPractice,
    ]) {
      probes.progress = step;
      const renderer = render('zh-CN');
      expect(renderer.root.findAll((node) => node.type === Wordmark)).toHaveLength(0);
      expect(texts(renderer.root)).not.toContain(' / ');
      expect(button(renderer.root, '返回')).toBeUndefined();
      expect(renderer.root.findAll((node) => node.type === Progress)).toHaveLength(1);
      renderer.unmount();
    }
  });

  it('越过权限页后麦克风又被关掉：先显示麦克风页，补上即回到原处', async () => {
    probes.progress = ONBOARDING_STEPS.practice;
    probes.platformInfo = { ...granted, microphone: 'denied' };
    const renderer = render('zh-CN');
    await flush();

    expect(texts(renderer.root)).toContain('允许麦克风访问');
    expect(button(renderer.root, '返回')).toBeUndefined();

    probes.platformInfo = { ...granted };
    await act(async () => {
      probes.appStateListener?.('active');
    });
    await flush();

    expect(texts(renderer.root)).toContain(
      '嗨 Anna，这是我的购物清单，香蕉、燕麦奶、白巧克力……哦，其实是黑巧克力。谢谢，Jack。',
    );
    renderer.unmount();
  });
});
