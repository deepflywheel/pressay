import React from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Ime, KeyboardHost } from './bridge';
import {
  FACE_TOP,
  PUNCTUATION_HEIGHT,
  PUNCTUATION_ITEM,
  VOICE_ABORT_SIZE,
  VOICE_ABORT_INSET,
  VOICE_CAPSULE_HEIGHT,
  VOICE_EDIT_DISABLED_OPACITY,
  VOICE_GLOW_MAX,
  VOICE_RECORDING_DIAMETER,
  VOICE_STATUS_HEIGHT,
  rewriteArc,
  translatePills,
  voiceLayout,
} from './geometry';
import { placeKeys, rowsFor } from './layouts';
import { IDLE_VOICE, IME_NOT_READY, parseKeyboardModel, type ImeSnapshot } from './model';
import { keyboardPalette } from './theme';
import { translationPillLabel } from './translation-language-name';

const native = vi.hoisted(() => ({
  listeners: new Map<string, (event: unknown) => void>(),
  reduceMotion: false,
  loops: 0,
}));

const platform = vi.hoisted(() => ({ harmony: false }));
vi.mock(import('../native/platform'), async (importOriginal) => ({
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
  const host = (name: string) => (props: Record<string, unknown>) =>
    ReactModule.createElement(name, props, props['children'] as React.ReactNode);
  // Animation instant completion in testing: start immediately reaches the target value and reports finished, interpolation uses the current value to determine the corresponding endpoint.
  class AnimatedValue {
    constructor(public value: number) {}
    interpolate(config: { inputRange: number[]; outputRange: unknown[] }): unknown {
      const index = config.inputRange.indexOf(this.value);
      return config.outputRange[index >= 0 ? index : 0];
    }
    setValue(value: number): void {
      this.value = value;
    }
  }
  type Done = (result: { finished: boolean }) => void;
  const timing = (value: AnimatedValue, config: { toValue: number }) => ({
    start: (done?: Done) => {
      value.setValue(config.toValue);
      done?.({ finished: true });
    },
    stop: () => undefined,
  });
  const group = (animations: { start(done?: Done): void }[]) => ({
    start: (done?: Done) => {
      animations.forEach((animation) => animation.start());
      done?.({ finished: true });
    },
    stop: () => undefined,
  });
  return {
    View: host('View'),
    Text: host('Text'),
    Image: host('Image'),
    ScrollView: host('ScrollView'),
    Pressable: (props: Record<string, unknown>) => {
      const style =
        typeof props['style'] === 'function'
          ? (props['style'] as (state: { pressed: boolean }) => unknown)({ pressed: false })
          : props['style'];
      return ReactModule.createElement(
        'Pressable',
        { ...props, style },
        props['children'] as React.ReactNode,
      );
    },
    Animated: {
      View: host('AnimatedView'),
      Value: AnimatedValue,
      timing,
      parallel: group,
      sequence: group,
      delay: () => ({ start: (done?: Done) => done?.({ finished: true }), stop: () => undefined }),
      // The cyclic animation does not run in tests (never ends when running): only counts the number of times it has started.
      loop: () => ({ start: () => void (native.loops += 1), stop: () => undefined }),
    },
    Easing: {
      linear: (t: number) => t,
      ease: (t: number) => t,
      cubic: (t: number) => t,
      quad: (t: number) => t,
      inOut: (easing: (t: number) => number) => easing,
      out: (easing: (t: number) => number) => easing,
    },
    AccessibilityInfo: {
      isReduceMotionEnabled: async () => native.reduceMotion,
      addEventListener: () => ({ remove: () => undefined }),
    },
    StyleSheet: { create: <T,>(styles: T) => styles, absoluteFill: {} },
    PixelRatio: { get: () => 3 },
    Platform: { select: (options: Record<string, unknown>) => options['default'] },
    useWindowDimensions: () => ({ width: 390, height: 844 }),
    useColorScheme: () => 'light',
    NativeModules: { PressayKeyboardHost: {} },
    NativeEventEmitter: class {
      addListener(name: string, listener: (event: unknown) => void) {
        native.listeners.set(name, listener);
        return { remove: () => native.listeners.delete(name) };
      }
    },
  };
});

// The icon is included as a PNG file in the package (RN static resources). In unit tests, it is sufficient to know which icon is being displayed.
vi.mock('./Icon', async () => {
  const ReactModule = await import('react');
  return {
    Icon: (props: Record<string, unknown>) => ReactModule.createElement('Icon', props),
    Wordmark: (props: Record<string, unknown>) => ReactModule.createElement('Wordmark', props),
  };
});

const { KeyboardApp } = await import('./KeyboardApp');

const PINYIN = { id: 'ime:zh-CN:pinyin-qwerty', layout: 'pinyin-qwerty', schema: 'zh_hans_pinyin' };
const MODEL = {
  platform: 'ios',
  height: 264,
  appearance: 'light',
  locale: 'zh-CN',
  hostGeneration: 1,
  keyboards: [
    { id: 'voice', kind: 'voice', glyph: '' },
    { id: 'ime:en-US:qwerty', kind: 'ime', glyph: 'EN' },
    { id: PINYIN.id, kind: 'ime', glyph: '拼' },
  ],
  selectedId: PINYIN.id,
  face: 'typing',
  typing: PINYIN,
  secureInput: false,
  needsGlobe: false,
  returnKey: 'return',
  autoShift: 'off',
  voiceHintPending: false,
  voice: IDLE_VOICE,
  notice: null,
};

/** Simple engine proxy: Recognizing the letters “n” and “i” is sufficient to verify the route. This ensures that the proxy isn’t a fake version of librime. */
function fakeIme(): Ime & { calls: string[] } {
  let input = '';
  const calls: string[] = [];
  const snapshot = (commit = ''): ImeSnapshot => ({
    ...IME_NOT_READY,
    ready: true,
    input,
    preedit: input,
    candidates: input ? [{ text: input === 'ni' ? '你' : '嗯', comment: '' }] : [],
    commit,
  });
  const take = (): ImeSnapshot => {
    const text = input === 'ni' ? '你' : input ? '嗯' : '';
    input = '';
    return snapshot(text);
  };
  return {
    calls,
    open: async (schema) => (calls.push(`open:${schema}`), snapshot()),
    close: async () => void calls.push('close'),
    type: async (letter) => (calls.push(`type:${letter}`), (input += letter), snapshot()),
    backspace: async () => ((input = input.slice(0, -1)), snapshot()),
    confirm: async () => (calls.push('confirm'), take()),
    select: async (index) => (calls.push(`select:${index}`), take()),
    commitRaw: async () => {
      const raw = input;
      input = '';
      return snapshot(raw);
    },
    changePage: async () => snapshot(),
    clear: async () => ((input = ''), snapshot()),
  };
}

function fakeHost(log: string[]): KeyboardHost {
  const record =
    (name: string) =>
    (...args: unknown[]) =>
      void log.push(args.length ? `${name}:${args.join(',')}` : name);
  return {
    ready: record('ready'),
    insertText: record('insert'),
    setComposition: record('mark'),
    deleteBackward: record('delete'),
    performReturn: record('return'),
    selectKeyboard: record('select'),
    advanceInputMode: record('advance'),
    openTranslationSettings: record('translationSettings'),
    openKeyboardSettings: record('settings'),
    voicePressIn: record('pressIn'),
    voicePressOut: record('pressOut'),
    voiceTranslate: record('translate'),
    commandPressIn: record('commandIn'),
    commandPressOut: record('commandOut'),
    commandRange: record('commandRange'),
    abortRun: record('abort'),
    undoDictation: record('undo'),
    redoDictation: record('redo'),
    noticeVisibility: vi.fn(),
    noticeAction: record('notice'),
    haptic: record('haptic'),
    setGlobeFrame: record('globe'),
    markSwitchTutorialSeen: record('tutorialSeen'),
    log: record('log'),
  };
}

/** The simulated RN host component uses a string as the element type, which does not match the ElementType declaration in react-test-renderer. */
function isHost(node: ReactTestInstance, name: string): boolean {
  return (node.type as unknown) === name;
}

function hostStyle(node: ReactTestInstance): Record<string, unknown> {
  return Object.assign({}, ...[node.props.style].flat());
}

async function settle(): Promise<void> {
  for (let round = 0; round < 6; round += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

function touch(
  instance: ReactTestInstance,
  handler: 'onTouchStart' | 'onTouchMove' | 'onTouchEnd',
  x: number,
  y: number,
  timestamp = 1,
): void {
  (instance.props[handler] as (event: unknown) => void)({
    nativeEvent: {
      timestamp,
      changedTouches: [
        { identifier: 1, locationX: x, locationY: y, pageX: x, pageY: y, timestamp },
      ],
    },
  });
}

function keyCenter(value: string): { x: number; y: number } {
  const keys = placeKeys(rowsFor('alpha', PINYIN), 390, MODEL.height - FACE_TOP);
  const key = keys.find((candidate) => candidate.spec.value === value)!;
  return { x: key.frame.x + key.frame.width / 2, y: key.frame.y + key.frame.height / 2 };
}

function overlay(tree: ReactTestRenderer): ReactTestInstance {
  return tree.root.findAll(
    (node) => isHost(node, 'View') && typeof node.props.onTouchStart === 'function',
  )[0];
}

function tapKey(tree: ReactTestRenderer, value: string): void {
  const { x, y } = keyCenter(value);
  touch(overlay(tree), 'onTouchStart', x, y);
  touch(overlay(tree), 'onTouchEnd', x, y);
}

function pressable(tree: ReactTestRenderer, label: string): ReactTestInstance {
  return tree.root.find(
    (node) => isHost(node, 'Pressable') && node.props.accessibilityLabel === label,
  );
}

function publish(model: Record<string, unknown>): void {
  act(() => native.listeners.get('PressayKeyboardModel')?.({ json: JSON.stringify(model) }));
}

describe('三端共用的 RN 键盘表面', () => {
  let log: string[];
  let ime: ReturnType<typeof fakeIme>;
  let tree: ReactTestRenderer;

  beforeEach(async () => {
    native.listeners.clear();
    log = [];
    ime = fakeIme();
    await act(async () => {
      tree = create(
        <KeyboardApp initialModel={JSON.stringify(MODEL)} host={fakeHost(log)} ime={ime} />,
      );
    });
    await settle();
  });

  it('discloses AI output on HarmonyOS before and during voice input except in secure fields', async () => {
    const labels = () =>
      tree.root.findAll((node) => isHost(node, 'Text')).map((node) => node.props.children);
    expect(labels()).not.toContain('AI 生成');
    platform.harmony = true;
    const voice = { ...MODEL, face: 'voice', selectedId: 'voice' };
    publish(voice);
    await settle();
    expect(labels()).toContain('AI 生成');
    publish({ ...voice, voice: { ...IDLE_VOICE, runActive: true, state: 'listening' } });
    await settle();
    expect(labels()).toContain('AI 生成');
    publish({ ...MODEL, secureInput: true });
    await settle();
    expect(labels()).not.toContain('AI 生成');
  });

  it('挂载即订阅模型并告知原生就绪，绑定引擎的打字面打开对应会话', () => {
    expect(log).toContain('ready');
    expect(native.listeners.has('PressayKeyboardModel')).toBe(true);
    expect(ime.calls).toContain('open:zh_hans_pinyin');
  });

  it.each(['light', 'dark'] as const)(
    '%s uses a borderless segment and a monochrome return key',
    async (appearance) => {
      publish({ ...MODEL, appearance });
      await settle();
      const palette = keyboardPalette(appearance, 'ios');
      const selected = pressable(tree, '拼');
      expect(hostStyle(selected)).toMatchObject({
        backgroundColor: palette.key,
      });
      expect(hostStyle(selected).borderWidth).toBeUndefined();
      expect(palette.returnFill).toBe(palette.foreground);
      expect(hostStyle(selected.find((node) => isHost(node, 'Text'))).color).toBe(
        palette.foreground,
      );
      expect(hostStyle(pressable(tree, 'EN')).backgroundColor).toBeUndefined();
      const keyColor = (text: string) =>
        hostStyle(
          tree.root.find(
            (node) =>
              isHost(node, 'View') &&
              node.props.pointerEvents === 'none' &&
              node.findAll((child) => isHost(child, 'Text') && child.props.children === text)
                .length > 0,
          ),
        ).backgroundColor;
      expect(keyColor('q')).toBe(palette.key);
      expect(keyColor('空格')).toBe(palette.key);
      expect(keyColor('123')).toBe(palette.modifier);
      expect(keyColor('换行')).toBe(palette.returnFill);
      publish({ ...MODEL, appearance, face: 'voice', selectedId: 'voice' });
      await settle();
      const caps = tree.root.findAll(
        (node) => isHost(node, 'View') && node.props.accessibilityRole === 'button',
      );
      expect(caps.length).toBeGreaterThanOrEqual(4);
      for (const cap of caps) expect(hostStyle(cap).backgroundColor).toBe(palette.key);
      expect(palette.float).toBe(keyboardPalette('dark', 'android').float);
      expect(palette.floatForeground).toBe(keyboardPalette('dark', 'android').floatForeground);
    },
  );

  it('提示位不叠字标和切换条，收起原生地球键热区，录音中为中止键留位', async () => {
    const idle = { ...MODEL, needsGlobe: true, face: 'voice', selectedId: 'voice' };
    const notice = { id: 5, text: '比平常花的时间更长……', tone: 'info', action: null };
    publish(idle);
    await settle();
    const frame = () => log.filter((entry) => entry.startsWith('globe:')).at(-1);
    const original = frame();
    expect(original).toMatch(/^globe:\d+,\d+,36,36$/u);
    publish({ ...idle, notice });
    await settle();
    expect(frame()).toBe('globe:0,0,0,0');
    expect(
      tree.root.findAll(
        (node) => isHost(node, 'Wordmark') || node.props.accessibilityRole === 'tab',
      ),
    ).toHaveLength(0);
    publish({
      ...idle,
      notice,
      voice: {
        ...IDLE_VOICE,
        state: 'refining',
        text: '正在整理…',
        runActive: true,
        showMic: false,
      },
    });
    await settle();
    const row = tree.root.find(
      (node) =>
        isHost(node, 'View') &&
        hostStyle(node).alignItems === 'center' &&
        Number(hostStyle(node).right) > VOICE_ABORT_SIZE + VOICE_ABORT_INSET &&
        node.props.pointerEvents === 'box-none',
    );
    const style = hostStyle(row);
    expect(style.left).toBe(style.right);
    expect(style.right).toBeGreaterThan(VOICE_ABORT_SIZE + VOICE_ABORT_INSET);
    expect(Number(style.top) + Number(style.height)).toBeLessThanOrEqual(FACE_TOP);
    act(() => pressable(tree, '取消录音').props.onPress());
    expect(log).toContain('abort');
    expect(log).not.toContain('haptic');
    publish(idle);
    await settle();
    expect(frame()).toBe(original);
  });

  it('320 宽时英文额度说明与按钮分排，改写范围标签完整留在键盘内', async () => {
    const model = {
      ...MODEL,
      platform: 'android',
      locale: 'en-US',
      height: 320,
      face: 'voice',
      selectedId: 'voice',
    };
    const unsubscribe = vi.fn();
    const source = vi.fn((next: (model: ReturnType<typeof parseKeyboardModel>) => void) => {
      next(
        parseKeyboardModel({
          ...model,
          notice: {
            id: 25,
            tone: 'warning',
            text: 'Free quota used up\nTaking longer than usual…',
            action: 'Upgrade to Pro',
          },
          voice: {
            ...IDLE_VOICE,
            state: 'refining',
            runActive: true,
            showMic: false,
            text: 'Refining…',
          },
        }),
      );
      return unsubscribe;
    });
    act(() => tree.update(<KeyboardApp host={fakeHost(log)} ime={ime} subscribe={source} />));
    await settle();
    const root = tree.root.find(
      (node) => isHost(node, 'View') && hostStyle(node).flex === 1 && node.props.onLayout,
    );
    act(() => root.props.onLayout({ nativeEvent: { layout: { width: 320, height: 320 } } }));
    const alert = tree.root.find(
      (node) =>
        isHost(node, 'View') &&
        hostStyle(node).backgroundColor === keyboardPalette('light', 'android').float,
    );
    expect(hostStyle(alert)).toMatchObject({ flexDirection: 'column', width: '100%' });
    const rows = alert.findAll(
      (node) => isHost(node, 'View') && hostStyle(node).flexDirection === 'row',
    );
    expect(rows).toHaveLength(2);
    expect(
      rows[0].findAll((node) => isHost(node, 'Text')).map((node) => node.props.children),
    ).toEqual(['Free quota used up']);
    expect(
      rows[1].findAll((node) => isHost(node, 'Text')).map((node) => node.props.children),
    ).toEqual(['Taking longer than usual…', 'Upgrade to Pro']);
    act(() =>
      source.mock.calls[0][0](
        parseKeyboardModel({
          ...model,
          voice: { ...IDLE_VOICE, state: 'choosing', picker: 'rewrite' },
        }),
      ),
    );
    await settle();
    const labels = tree.root.findAll(
      (node) => isHost(node, 'View') && node.props.accessibilityState?.selected === false,
    );
    expect(labels).toHaveLength(2);
    for (const label of labels) {
      const style = hostStyle(label);
      expect(style.left).toBeGreaterThan(0);
      expect(Number(style.left) + Number(style.width)).toBeLessThan(320);
    }
    act(() => tree.unmount());
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it('组字展开后全键盘只出现一份候选，收起后恢复候选行，选中后恢复顶栏', async () => {
    const words = [
      '西门',
      '西门口',
      '西闷',
      '席梦',
      '西',
      '希',
      '溪',
      '细',
      '喜',
      '系',
      '戏',
      '熙',
    ];
    vi.spyOn(ime, 'type').mockResolvedValueOnce({
      ...IME_NOT_READY,
      ready: true,
      input: 'ximen',
      preedit: 'xi men',
      isLastPage: false,
      candidates: words.map((text) => ({ text, comment: '' })),
    });
    tapKey(tree, 'x');
    await settle();
    const toggle = (label: string) => act(() => pressable(tree, label).props.onPress());
    toggle('展开候选');
    const panel = tree.root.find(
      (node) => isHost(node, 'View') && node.props.accessibilityViewIsModal,
    );
    expect(hostStyle(panel)).toMatchObject({ top: 0, height: MODEL.height, width: 390 });
    expect(pressable(tree, '上一页').props.disabled).toBe(true);
    expect(pressable(tree, '下一页').props.disabled).toBe(false);
    for (const word of words) expect(pressable(tree, word)).toBeDefined();
    toggle('收起候选');
    toggle('展开候选');
    const feedback = log.filter((line) => line === 'haptic').length;
    toggle('西门');
    expect(log.filter((line) => line === 'haptic')).toHaveLength(feedback + 1);
    await settle();
    expect(ime.calls).toContain('select:0');
    expect(pressable(tree, '拼').props.accessibilityState.selected).toBe(true);
  });

  it('长按 @ 的标点条向左浮在按键上方，保留按键并上屏滑到的标点', async () => {
    publish({ ...MODEL, face: 'voice', selectedId: 'voice' });
    await settle();
    const key = tree.root.find(
      (node) =>
        isHost(node, 'View') &&
        node.props.accessibilityRole === 'button' &&
        node.findAll((child) => isHost(child, 'Text') && child.props.children === '@').length === 1,
    );
    const face = tree.root.find((node) => isHost(node, 'View') && node.props.collapsable === false);
    vi.useFakeTimers();
    try {
      act(() => {
        touch(key, 'onTouchStart', 24, 24, 100);
        touch(face, 'onTouchStart', 348, 225, 100);
        vi.advanceTimersByTime(350);
      });
      const strip = tree.root.find(
        (node) => isHost(node, 'View') && hostStyle(node).width === PUNCTUATION_ITEM * 5,
      );
      expect(Number(hostStyle(strip).top)).toBeGreaterThan(
        voiceLayout(390, MODEL.height - FACE_TOP).centerY + VOICE_CAPSULE_HEIGHT / 2,
      );
      expect(Number(hostStyle(strip).top) + PUNCTUATION_HEIGHT).toBeLessThan(
        Number(hostStyle(key).top),
      );
      expect(hostStyle(strip).left).toBeLessThan(Number(hostStyle(key).left));
      expect(
        strip.find((node) => isHost(node, 'Text') && node.props.children === '空格'),
      ).toBeDefined();
      act(() => {
        key.props.onTouchMove({ nativeEvent: { locationX: -165 } });
        touch(face, 'onTouchMove', 159, 225, 500);
      });
      act(() => {
        key.props.onTouchEnd();
        touch(face, 'onTouchEnd', 159, 225, 550);
      });
    } finally {
      vi.useRealTimers();
    }
    await settle();
    expect(log).toContain('insert:，');
    expect(log.filter((line) => line === 'haptic')).toHaveLength(1);
    expect(log.some((line) => line.startsWith('select:'))).toBe(false);
  });

  it('按命中区点按字母：进引擎、组字串内联写进宿主，每次按下给一次触觉', async () => {
    tapKey(tree, 'n');
    await settle();
    tapKey(tree, 'i');
    await settle();

    expect(ime.calls).toEqual(expect.arrayContaining(['type:n', 'type:i']));
    expect(log).toEqual(expect.arrayContaining(['mark:n', 'mark:ni']));
    expect(log.filter((line) => line === 'haptic')).toHaveLength(2);
  });

  it('按下后收到同一键面的新模型仍由本次抬起上屏，不丢首键也不重复上屏', async () => {
    const { x, y } = keyCenter('n');
    act(() => touch(overlay(tree), 'onTouchStart', x, y));
    publish({ ...MODEL });
    await settle();
    act(() => touch(overlay(tree), 'onTouchEnd', x, y));
    await settle();

    expect(ime.calls.filter((call) => call === 'type:n')).toHaveLength(1);
    expect(log.filter((line) => line === 'mark:n')).toHaveLength(1);
    expect(log.filter((line) => line === 'haptic')).toHaveLength(1);
  });

  it('英文键按下期间刷新同一模型，单次抬起仍经宿主桥接写入一次', async () => {
    const model = {
      ...MODEL,
      typing: { id: 'ime:en-US:qwerty', layout: 'qwerty' },
      selectedId: 'ime:en-US:qwerty',
    };
    publish(model);
    await settle();
    const { x, y } = keyCenter('a');
    act(() => touch(overlay(tree), 'onTouchStart', x, y));
    publish({ ...model });
    await settle();
    act(() => touch(overlay(tree), 'onTouchEnd', x, y));
    await settle();

    expect(log.filter((line) => line === 'insert:a')).toHaveLength(1);
  });

  it.each([
    { hostGeneration: 2 },
    { typing: { id: 'ime:en-US:qwerty', layout: 'qwerty' }, selectedId: 'ime:en-US:qwerty' },
  ])('宿主或键盘实际变化仍撤销旧触摸：%j', async (change) => {
    const { x, y } = keyCenter('n');
    act(() => touch(overlay(tree), 'onTouchStart', x, y));
    publish({ ...MODEL, ...change });
    await settle();
    act(() => touch(overlay(tree), 'onTouchEnd', x, y));
    await settle();

    expect(ime.calls).not.toContain('type:n');
    expect(log).not.toContain('insert:n');
    expect(log).not.toContain('mark:n');
  });

  it('进入数字输入框打开数字层，返回普通输入框恢复字母层', async () => {
    const labels = () =>
      tree.root.findAll((node) => isHost(node, 'Text')).map((node) => node.props.children);
    publish({ ...MODEL, numericField: true, hostGeneration: 2 });
    await settle();
    expect(labels()).toContain('1');
    publish({ ...MODEL, numericField: false, hostGeneration: 3 });
    await settle();
    expect(labels()).toContain('123');
  });

  it('切换大小写、输入数字和符号、删除及回车时，每次按压只请求一次轻震', async () => {
    for (const [layer, target] of [
      ['alpha', 'shift'],
      ['alpha', 'numeric'],
      ['numeric', '1'],
      ['numeric', 'symbol'],
      ['symbol', '#'],
      ['symbol', 'backspace'],
      ['symbol', 'return'],
    ] as const) {
      const { x, y, width, height } = placeKeys(
        rowsFor(layer, PINYIN),
        390,
        MODEL.height - FACE_TOP,
      ).find(({ spec }) => (spec.value ?? spec.target ?? spec.kind) === target)!.frame;
      const start = log.length;
      touch(overlay(tree), 'onTouchStart', x + width / 2, y + height / 2);
      touch(overlay(tree), 'onTouchEnd', x + width / 2, y + height / 2);
      await settle();
      expect(
        log.slice(start).filter((entry) => entry === 'haptic'),
        target,
      ).toHaveLength(1);
    }
    expect(log).toEqual(expect.arrayContaining(['insert:1', 'insert:#', 'delete', 'return']));
  });

  // HarmonyOS uses the Android model on the shared RN keyboard surface.
  it.each(['ios', 'android'])(
    '%s 输入拼音后按一次空格确认，候选上屏不会追加第二次触觉',
    async (platform) => {
      publish({ ...MODEL, platform });
      await settle();
      tapKey(tree, 'n');
      tapKey(tree, 'i');
      await settle();
      const space = placeKeys(rowsFor('alpha', PINYIN), 390, MODEL.height - FACE_TOP).find(
        (key) => key.spec.kind === 'space',
      )!;
      const { x, y, width, height } = space.frame;
      log.length = 0;
      touch(overlay(tree), 'onTouchStart', x + width / 2, y + height / 2);
      touch(overlay(tree), 'onTouchEnd', x + width / 2, y + height / 2);
      await settle();
      expect(ime.calls.filter((call) => call === 'confirm')).toHaveLength(1);
      expect(log.filter((line) => line === 'haptic' || line.startsWith('insert:'))).toEqual([
        'haptic',
        'insert:你',
      ]);
    },
  );

  it('候选展开面板的删除键退一个拼音字母且只请求一次触觉', async () => {
    tapKey(tree, 'n');
    await settle();
    const type = ime.type;
    vi.spyOn(ime, 'type').mockImplementationOnce(async (letter) => ({
      ...(await type(letter)),
      isLastPage: false,
    }));
    tapKey(tree, 'i');
    await settle();
    act(() => pressable(tree, '展开候选').props.onPress());
    log.length = 0;
    act(() => pressable(tree, '删除').props.onPress());
    await settle();
    expect(log.filter((line) => line === 'haptic' || line.startsWith('mark:'))).toEqual([
      'haptic',
      'mark:n',
    ]);
  });

  it('组字时顶栏换成候选栏；点候选按本页序号交引擎并上屏', async () => {
    tapKey(tree, 'n');
    tapKey(tree, 'i');
    await settle();
    (pressable(tree, '你').props.onPress as () => void)();
    await settle();

    expect(ime.calls).toContain('select:0');
    expect(log.slice(-2)).toEqual(['mark:', 'insert:你']);
    expect(log.filter((line) => line === 'haptic')).toHaveLength(3);
  });

  it('组字中横滑切换键盘：先提交组字缓冲再交给原生，滑动本身不打字', async () => {
    tapKey(tree, 'n');
    tapKey(tree, 'i');
    await settle();
    // When grouping characters, the top bar is moved to the candidate bar, the switch bar is not present, and when switching keyboards, only horizontal sliding is available; swipe right to return to the previous keyboard.
    expect(() => pressable(tree, 'EN')).toThrow();
    const { x, y } = keyCenter('g');
    touch(overlay(tree), 'onTouchStart', x, y, 0);
    touch(overlay(tree), 'onTouchMove', x + 40, y, 40);
    touch(overlay(tree), 'onTouchMove', x + 100, y, 100);
    touch(overlay(tree), 'onTouchEnd', x + 100, y, 110);
    await settle();

    expect(ime.calls).not.toContain('type:g');
    expect(log.filter((line) => line === 'haptic')).toHaveLength(3);
    expect(ime.calls).toContain('confirm');
    expect(log.indexOf('insert:你')).toBeLessThan(log.indexOf('select:ime:en-US:qwerty'));
  });

  it('引导教学：遮罩盖住顶栏与语音面、气泡教「点击 🎙 进行说话」、横滑锁住；一开始说即收起且本次不再出现', async () => {
    const veil = keyboardPalette('light', 'ios').veil;
    const veils = () =>
      tree.root.findAll(
        (node) =>
          (isHost(node, 'View') || isHost(node, 'AnimatedView')) &&
          [node.props.style]
            .flat(Infinity as 1)
            .some(
              (style) =>
                (style as { backgroundColor?: string } | undefined)?.backgroundColor === veil,
            ),
      );
    const shown = () =>
      tree.root.findAll((node) => isHost(node, 'Text')).map((node) => node.props.children);
    publish({ ...MODEL, face: 'voice', selectedId: 'voice', coach: 'dictation' });
    await settle();

    expect(veils().length).toBeGreaterThanOrEqual(2);
    expect(shown()).toEqual(expect.arrayContaining(['点击', '进行说话']));
    // Sliding lock: Slide on the voice surface without touching the keyboard.
    const face = tree.root.findAll(
      (node) => isHost(node, 'View') && typeof node.props.onTouchStart === 'function',
    )[0];
    touch(face, 'onTouchStart', 300, 120, 1);
    touch(face, 'onTouchMove', 120, 120, 40);
    touch(face, 'onTouchEnd', 60, 120, 60);

    expect(log.some((entry) => entry.startsWith('select:'))).toBe(false);
    // Start by stating: The bubble disappears immediately; it also no longer appears during the keyboard display after the run ends.
    publish({
      ...MODEL,
      face: 'voice',
      selectedId: 'voice',
      coach: 'dictation',
      voice: { ...IDLE_VOICE, state: 'listening', runActive: true, waving: true },
    });
    await settle();

    expect(shown()).not.toContain('进行说话');
    publish({ ...MODEL, face: 'voice', selectedId: 'voice', coach: 'dictation' });
    await settle();

    expect(shown()).not.toContain('进行说话');
    // Repetition of the keyboard (new iteration) with marked retesting.
    publish({ ...MODEL, hostGeneration: 2, face: 'voice', selectedId: 'voice', coach: 'command' });
    await settle();

    expect(shown()).toEqual(expect.arrayContaining(['点击', '说出指令']));
  });

  it('没有教学标记或在打字面时不画遮罩与气泡', async () => {
    publish({ ...MODEL, face: 'voice', selectedId: 'voice', coach: null });
    await settle();

    expect(
      tree.root.findAll((node) => isHost(node, 'Text')).map((node) => node.props.children),
    ).not.toContain('进行说话');
    publish({ ...MODEL, coach: 'dictation' });
    await settle();

    expect(
      tree.root.findAll((node) => isHost(node, 'Text')).map((node) => node.props.children),
    ).not.toContain('进行说话');
  });

  it('「帮我写」键是指令入口：按下与抬起带时间戳原样交给原生；指令教学时只有它浮在遮罩上，气泡画铅笔', async () => {
    publish({ ...MODEL, face: 'voice', selectedId: 'voice' });
    await settle();
    const key = () =>
      tree.root.find((node) => isHost(node, 'View') && node.props.accessibilityLabel === '帮我写');
    touch(key(), 'onTouchStart', 40, 250, 2000);
    touch(key(), 'onTouchEnd', 40, 250, 2080);

    expect(log).toEqual(expect.arrayContaining(['commandIn:2000', 'commandOut:2080,false']));
    expect(log.some((entry) => entry.startsWith('pressIn'))).toBe(false);
    // Instructional guidance: The bubble contains a pencil instead of a microphone, and the "Help Me Write" button can still be pressed.
    publish({ ...MODEL, hostGeneration: 3, face: 'voice', selectedId: 'voice', coach: 'command' });
    await settle();
    const icons = tree.root.findAll((node) => isHost(node, 'Icon')).map((node) => node.props.name);

    expect(icons.filter((name) => name === 'write')).toHaveLength(2);
    touch(key(), 'onTouchStart', 40, 250, 3000);

    expect(log).toContain('commandIn:3000');
  });

  it('撤销与重做照 Typeless：撤销在「帮我写」上方，撤销后变灰不响应，重做（镜像箭头）出现在它正上方一格', async () => {
    const key = (label: string) =>
      tree.root.findAll((node) => isHost(node, 'View') && node.props.accessibilityLabel === label);
    const undoIcons = () =>
      tree.root.findAll((node) => isHost(node, 'Icon') && node.props.name === 'undo');
    const frameOf = (node: { props: { style?: unknown } }) =>
      [node.props.style]
        .flat(Infinity as 1)
        .reduce<
          Record<string, unknown>
        >((merged, style) => ({ ...merged, ...(style as object | undefined) }), {});
    const layout = voiceLayout(390, MODEL.height - FACE_TOP);
    publish({ ...MODEL, face: 'voice', selectedId: 'voice' });
    await settle();

    expect(key('撤销')).toHaveLength(0);
    expect(key('重做')).toHaveLength(0);
    publish({ ...MODEL, face: 'voice', selectedId: 'voice', voiceEdit: 'undo' });
    await settle();
    expect(key('重做')).toHaveLength(0);
    const undo = key('撤销')[0];
    touch(undo, 'onTouchStart', 40, 120);
    touch(undo, 'onTouchEnd', 40, 120);

    expect(log.slice(-2)).toEqual(['haptic', 'undo']);
    expect(undoIcons()).toHaveLength(1);
    expect(undoIcons()[0].props.style).toBeUndefined();
    // Same left inset as "Write for me", on the row where ⌫ sits on the right.
    expect(frameOf(undo)).toMatchObject({ left: layout.writeLeft, top: layout.deleteTop });
    expect(frameOf(undo).opacity).toBeUndefined();

    publish({ ...MODEL, face: 'voice', selectedId: 'voice', voiceEdit: 'redo' });
    await settle();
    // Undo stays in place, dimmed, and swallows touches without a haptic or a call.
    const dimmed = key('撤销')[0];
    expect(dimmed.props.accessibilityState).toEqual({ disabled: true });
    expect(frameOf(dimmed)).toMatchObject({
      top: layout.deleteTop,
      opacity: VOICE_EDIT_DISABLED_OPACITY,
    });
    const before = log.length;
    touch(dimmed, 'onTouchStart', 40, 120);
    touch(dimmed, 'onTouchEnd', 40, 120);
    expect(log).toHaveLength(before);

    const redo = key('重做')[0];
    touch(redo, 'onTouchStart', 40, 120);
    touch(redo, 'onTouchEnd', 40, 120);

    expect(log.slice(-2)).toEqual(['haptic', 'redo']);
    expect(undoIcons().map((icon) => icon.props.style)).toEqual([
      undefined,
      { transform: [{ scaleX: -1 }] },
    ]);
    // One key pitch above undo, level with the capsule as in Typeless.
    expect(frameOf(redo)).toMatchObject({
      left: layout.writeLeft,
      top: layout.deleteTop - (layout.bottomRowTop - layout.deleteTop),
    });
    // Unknown values from native mean no key.
    publish({ ...MODEL, face: 'voice', selectedId: 'voice', voiceEdit: 'later' });
    await settle();
    expect(undoIcons()).toHaveLength(0);
  });

  it('指令教学里首次点按「帮我写」：开始准备撤下教学时被按住的键不卸载，抬起照常交给原生确认', async () => {
    publish({ ...MODEL, hostGeneration: 3, face: 'voice', selectedId: 'voice', coach: 'command' });
    await settle();
    const key = () =>
      tree.root.find((node) => isHost(node, 'View') && node.props.accessibilityLabel === '帮我写');
    const pressed = key();
    log.length = 0;
    act(() => touch(pressed, 'onTouchStart', 40, 250, 3000));
    // Native candidate release preparation state: The teaching is removed (bubble disappears), but the finger is still on the key.
    publish({
      ...MODEL,
      hostGeneration: 3,
      face: 'voice',
      selectedId: 'voice',
      coach: 'command',
      voice: { ...IDLE_VOICE, state: 'arming', runActive: true },
    });
    await settle();

    expect(log).toContain('log:keypath rn coach dismissed coach=command');
    expect(log).not.toContain('log:keypath rn write unmount');
    expect(key()).toBe(pressed);
    expect(
      tree.root.findAll((node) => isHost(node, 'Text')).map((node) => node.props.children),
    ).not.toContain('说出指令');
    // The key that remains floating during pressing fades out with the three-key layer, and does not respond to new touches. When lifted, it still remains in the same view, and the native system confirms the point press based on this.
    let slot = pressed.parent;
    while (slot && !isHost(slot, 'AnimatedView')) slot = slot.parent;

    expect(slot?.props.pointerEvents).toBe('none');
    act(() => touch(pressed, 'onTouchEnd', 40, 250, 3080));

    expect(log).toContain('commandOut:3080,false');
    // Release back to the three-key layer after releasing (no touch in progress, re-hanging is harmless).
    await settle();

    expect(log).toContain('log:keypath rn write unmount');
  });

  it('改写范围选择：按住「帮我写」进入选择面，标题随所在块变化，松在块上确认范围，松在取消区只是普通抬起', async () => {
    publish({ ...MODEL, face: 'voice', selectedId: 'voice', translationLanguages: ['ja'] });
    await settle();
    const key = () =>
      tree.root.find((node) => isHost(node, 'View') && node.props.accessibilityLabel === '帮我写');
    const texts = () =>
      tree.root.findAll((node) => isHost(node, 'Text')).map((node) => node.props.children);
    touch(key(), 'onTouchStart', 40, 250, 100);
    publish({
      ...MODEL,
      face: 'voice',
      selectedId: 'voice',
      translationLanguages: ['ja'],
      voice: { ...IDLE_VOICE, state: 'choosing', picker: 'rewrite' },
    });
    await settle();

    // Two blocks regardless of the account's translation targets: all text on the left, this paragraph on the right.
    expect(texts()).toEqual(
      expect.arrayContaining(['上滑选择改写范围', '松开取消', '所有文本', '这一段']),
    );
    expect(texts()).not.toContain('上滑翻译');
    const [all, paragraph] = rewriteArc(390, MODEL.height).labels;
    await act(async () => touch(key(), 'onTouchMove', all.x, all.y, 900));

    // On a range the cancel zone shrinks and only says "Cancel" (same as Typeless).
    expect(texts()).toEqual(expect.arrayContaining(['松开以改写所有文本', '取消']));
    expect(texts()).not.toContain('松开取消');
    await act(async () => touch(key(), 'onTouchMove', paragraph.x, paragraph.y, 920));

    expect(texts()).toContain('松开以改写这一段');
    await act(async () => touch(key(), 'onTouchEnd', paragraph.x, paragraph.y, 950));

    expect(log).toContain('commandRange:950,paragraph');
    expect(log).not.toContain('haptic');
    expect(log.some((entry) => entry.startsWith('commandOut'))).toBe(false);
    // Releasing in the cancel zone (the key's own corner): no range, native cancels the held candidate.
    touch(key(), 'onTouchStart', 40, 250, 1000);
    await act(async () => touch(key(), 'onTouchEnd', 40, MODEL.height - 10, 1100));

    expect(log).toContain('commandOut:1100,false');
    expect(log.filter((entry) => entry.startsWith('commandRange'))).toHaveLength(1);
  });

  it('带素材的指令录音换成编辑布局：预览原文、录音圆缩到左下、右侧标题与停止提示；整理时回到居中胶囊', async () => {
    const listening = {
      ...IDLE_VOICE,
      state: 'listening' as const,
      text: '再次点击以完成',
      showMic: false,
      waving: true,
      runActive: true,
    };
    publish({
      ...MODEL,
      face: 'voice',
      selectedId: 'voice',
      voice: { ...listening, editPreview: 'second line has teh typo' },
    });
    await settle();
    const texts = () =>
      tree.root.findAll((node) => isHost(node, 'Text')).map((node) => node.props.children);
    const capsuleBox = () =>
      tree.root.find(
        (node) =>
          isHost(node, 'View') &&
          node.props.pointerEvents === 'box-none' &&
          [node.props.style].flat(3).some((style) => style?.height === 150),
      );
    const transformOf = () =>
      [capsuleBox().props.style].flat(3).find((style) => style?.transform)?.transform;

    expect(texts()).toEqual(
      expect.arrayContaining(['second line has teh typo', '说出修改要求', '再次点击以完成']),
    );
    // The whole material scrolls in the preview instead of being cut to the lines that fit (same as Typeless).
    expect(
      tree.root.findAll(
        (node) => isHost(node, 'RCTScrollView') || (node.type as unknown) === 'ScrollView',
      ),
    ).not.toHaveLength(0);
    expect(transformOf()).toEqual([{ translateX: 18 + 32 - 390 / 2 }, { scale: 64 / 109 }]);
    // Without material (a plain command) and while refining: the centered layout, no preview.
    publish({ ...MODEL, face: 'voice', selectedId: 'voice', voice: listening });
    await settle();

    expect(texts()).not.toContain('说出修改要求');
    expect(transformOf()).toBeUndefined();
    publish({
      ...MODEL,
      face: 'voice',
      selectedId: 'voice',
      voice: {
        ...listening,
        state: 'refining',
        text: '正在整理…',
        waving: false,
        editPreview: 'second line has teh typo',
      },
    });
    await settle();

    expect(texts()).not.toContain('second line has teh typo');
  });

  it('翻译目标选择：按住进入选择面，滑到语言块上松开即确认翻译，在取消区松开只是普通抬起', async () => {
    const languages = ['en-US', 'zh-CN'];
    publish({ ...MODEL, face: 'voice', selectedId: 'voice', translationLanguages: languages });
    await settle();
    const capsule = () =>
      tree.root.find(
        (node) => isHost(node, 'AnimatedView') && typeof node.props.onTouchStart === 'function',
      );
    const texts = () =>
      tree.root.findAll((node) => isHost(node, 'Text')).map((node) => node.props.children);
    touch(capsule(), 'onTouchStart', 195, 180, 100);

    expect(texts()).not.toContain('上滑翻译');
    publish({
      ...MODEL,
      face: 'voice',
      selectedId: 'voice',
      translationLanguages: languages,
      voice: { ...IDLE_VOICE, state: 'choosing' },
    });
    await settle();
    // The language name is the native name; the two time blocks are wide enough, just one line as it is. The choice is not 'run', there is no interruption ×.
    expect(texts()).toEqual(
      expect.arrayContaining([
        '上滑翻译',
        '松开取消',
        'English (United States)',
        '简体中文（中国大陆）',
      ]),
    );
    expect(translationPillLabel('en-US', languages.length)).toBe('English (United States)');
    expect(
      tree.root.findAll(
        (node) => isHost(node, 'Pressable') && node.props.accessibilityLabel === '取消录音',
      ),
    ).toHaveLength(0);
    const [first, second] = translatePills(390, 2);
    const selected = () =>
      tree.root.findAll(
        (node) => isHost(node, 'View') && node.props.accessibilityState?.selected === true,
      ).length;
    await act(async () =>
      touch(
        capsule(),
        'onTouchMove',
        second.left + second.width / 2,
        second.top + second.height / 2,
        900,
      ),
    );

    expect(selected()).toBe(1);
    expect(texts()).toContain('取消');
    expect(texts()).not.toContain('松开取消');
    const target = tree.root.find(
      (node) => isHost(node, 'View') && node.props.accessibilityState?.selected,
    );
    expect(hostStyle(target).backgroundColor).toBe(keyboardPalette('light', 'ios').foreground);

    await act(async () =>
      touch(
        capsule(),
        'onTouchEnd',
        second.left + second.width / 2,
        second.top + second.height / 2,
        950,
      ),
    );

    expect(log).toContain('translate:950,zh-CN');
    expect(log).not.toContain('haptic');
    expect(log.some((entry) => entry.startsWith('pressOut'))).toBe(false);
    // Cancel release: No confirmation, hand over to native silent destruction of pre-recorded content.
    await act(async () =>
      touch(capsule(), 'onTouchMove', first.left + 4, first.top + first.height + 120, 1000),
    );

    expect(selected()).toBe(0);
    expect(texts()).toContain('松开取消');

    await act(async () =>
      touch(capsule(), 'onTouchEnd', first.left + 4, first.top + first.height + 120, 1010),
    );

    expect(log).toContain('pressOut:1010,false');
    expect(log.filter((entry) => entry.startsWith('translate:'))).toHaveLength(1);
  });

  it('翻译教学：气泡教「按住上滑 🎙」；轻点按取消抬起不起 run、气泡换成纠正句，按住选语言照常确认翻译', async () => {
    const languages = ['en-US'];
    const coached = {
      ...MODEL,
      face: 'voice' as const,
      selectedId: 'voice',
      translationLanguages: languages,
      coach: 'translation' as const,
    };
    publish(coached);
    await settle();
    const capsule = () =>
      tree.root.find(
        (node) => isHost(node, 'AnimatedView') && typeof node.props.onTouchStart === 'function',
      );
    const texts = () =>
      tree.root.findAll((node) => isHost(node, 'Text')).map((node) => node.props.children);

    expect(texts()).toContain('按住上滑');
    expect(texts()).not.toContain('进行说话');
    // Tap: Handing over to the native version means releasing the grip; the bubble is replaced with a correction statement.
    touch(capsule(), 'onTouchStart', 195, 180, 100);
    await act(async () => touch(capsule(), 'onTouchEnd', 195, 180, 160));

    expect(log).toContain('pressOut:160,true');
    expect(log).not.toContain('pressOut:160,false');
    expect(texts()).toContain('不要轻触，按住不放');
    expect(texts()).not.toContain('按住上滑');
    // Press and hold to enter the selection panel, slide to the language block, then release: Confirm the translation as usual.
    touch(capsule(), 'onTouchStart', 195, 180, 1000);
    publish({ ...coached, voice: { ...IDLE_VOICE, state: 'choosing' } });
    await settle();
    const [only] = translatePills(390, 1);
    await act(async () =>
      touch(capsule(), 'onTouchMove', only.left + only.width / 2, only.top + only.height / 2, 1900),
    );
    await act(async () =>
      touch(capsule(), 'onTouchEnd', only.left + only.width / 2, only.top + only.height / 2, 1950),
    );

    expect(log).toContain('translate:1950,en-US');
  });

  it('cancels the candidate and opens settings only on release over the setup pill', async () => {
    publish({
      ...MODEL,
      face: 'voice',
      selectedId: 'voice',
      translationLanguages: [],
      voice: { ...IDLE_VOICE, state: 'hinting' },
    });
    await settle();
    const capsule = tree.root.find(
      (node) => isHost(node, 'AnimatedView') && typeof node.props.onTouchStart === 'function',
    );
    const [pill] = translatePills(390, 1);
    touch(capsule, 'onTouchStart', 195, 180, 10);
    touch(capsule, 'onTouchEnd', 195, 180, 600);
    expect(log.join()).not.toContain('translationSettings');
    touch(capsule, 'onTouchStart', 195, 180, 1000);
    touch(capsule, 'onTouchEnd', pill.left + 10, pill.top + 10, 1600);
    expect(log.slice(-2)).toEqual(['pressOut:1600,true', 'translationSettings']);
  });

  it('不在选择态时，胶囊上的抬起落在哪都只是普通抬起；账户没有翻译目标时不画选择面', async () => {
    publish({ ...MODEL, face: 'voice', selectedId: 'voice', translationLanguages: ['en-US'] });
    await settle();
    const capsule = tree.root.find(
      (node) => isHost(node, 'AnimatedView') && typeof node.props.onTouchStart === 'function',
    );
    const [only] = translatePills(390, 1);
    touch(capsule, 'onTouchStart', 195, 180, 10);
    touch(capsule, 'onTouchEnd', only.left + 10, only.top + 10, 60);

    expect(log).toContain('pressOut:60,false');
    expect(log.some((entry) => entry.startsWith('translate:'))).toBe(false);
    publish({
      ...MODEL,
      face: 'voice',
      selectedId: 'voice',
      translationLanguages: [],
      voice: { ...IDLE_VOICE, state: 'choosing' },
    });
    await settle();

    expect(
      tree.root.findAll((node) => isHost(node, 'Text')).map((node) => node.props.children),
    ).not.toContain('上滑翻译');
  });

  it('语音面的胶囊把触摸自带的时间戳原样交给原生，由原生判点按与长按', async () => {
    publish({ ...MODEL, face: 'voice', selectedId: 'voice' });
    await settle();
    const capsule = tree.root.find(
      (node) => isHost(node, 'AnimatedView') && typeof node.props.onTouchStart === 'function',
    );
    touch(capsule, 'onTouchStart', 10, 10, 1234);
    touch(capsule, 'onTouchEnd', 10, 10, 1300);

    expect(log).toEqual(expect.arrayContaining(['pressIn:1234', 'pressOut:1300,false']));
    expect(log).not.toContain('haptic');
  });

  it('准备录音：点按确认即是大圆与静止的点，不先变灰；标题行不闪字（读屏仍念「准备录音」）', async () => {
    publish({
      ...MODEL,
      face: 'voice',
      selectedId: 'voice',
      voice: {
        ...IDLE_VOICE,
        state: 'connecting',
        text: '准备录音…',
        showMic: false,
        runActive: true,
        waving: true,
      },
    });
    await settle();
    const capsule = tree.root.find(
      (node) => isHost(node, 'AnimatedView') && typeof node.props.onTouchStart === 'function',
    );

    expect(capsule.findAll((node) => isHost(node, 'Icon'))).toHaveLength(0);
    const frame = Object.assign({}, ...(capsule.props.style as object[]).flat()) as {
      backgroundColor: string;
      width: { value: number };
    };

    expect(frame.backgroundColor).toBe(keyboardPalette('light', 'ios').float);
    expect(frame.width.value).toBe(VOICE_RECORDING_DIAMETER);
    const dots = capsule.findAll(
      (node) =>
        typeof (node.props.height as { value?: unknown } | undefined)?.value === 'number' &&
        'color' in node.props,
    );

    expect(dots.map((node) => (node.props.height as { value: number }).value)).toEqual(
      Array(7).fill(4),
    );
    const texts = tree.root
      .findAll((node) => isHost(node, 'Text'))
      .map((node) => node.props.children);

    expect(texts).not.toContain('准备录音…');
    expect(
      tree.root.find(
        (node) => isHost(node, 'AnimatedView') && typeof node.props.onTouchStart === 'function',
      ).props.accessibilityLabel,
    ).toBe('准备录音…');
  });

  it('整理转成功：进度带走满、胶囊仍显示整理文案直到走满；中止不走满', async () => {
    const refining = {
      ...IDLE_VOICE,
      state: 'refining',
      text: '正在整理…',
      showMic: false,
      runActive: true,
    };
    publish({ ...MODEL, face: 'voice', selectedId: 'voice', voice: refining });
    await settle();
    const band = (): ReactTestInstance | undefined =>
      tree.root.findAll(
        (node) =>
          isHost(node, 'AnimatedView') &&
          (Object.assign({}, ...[node.props.style].flat()) as { backgroundColor?: string })
            .backgroundColor === keyboardPalette('light', 'ios').refiningFill,
      )[0];

    expect(band()).toBeDefined();
    expect(hostStyle(band()!)).toMatchObject({
      top: 0,
      bottom: 0,
      backgroundColor: keyboardPalette('light', 'ios').refiningFill,
    });
    publish({
      ...MODEL,
      face: 'voice',
      selectedId: 'voice',
      voice: { ...IDLE_VOICE, state: 'success', text: '点击说话' },
    });
    await settle();
    // Test: Animation completes in an instant, fades out, and returns to standby. The capsule reappears in readiness, and the microphone and title fade in to an opaque state.
    expect(band()).toBeUndefined();
    expect(
      tree.root.findAll((node) => isHost(node, 'Icon') && node.props.name === 'mic'),
    ).toHaveLength(1);
    const opacityAbove = (text: string): number => {
      const holder = tree.root
        .findAll(
          (node) =>
            isHost(node, 'AnimatedView') &&
            node.findAll((child) => isHost(child, 'Text') && child.props.children === text).length >
              0,
        )
        .at(-1)!;
      return (Object.assign({}, ...[holder.props.style].flat()) as { opacity: { value: number } })
        .opacity.value;
    };

    expect(opacityAbove('点击说话')).toBe(1);
  });

  it('每次录音从静音起算：上一次录音的音量不带进下一次', async () => {
    const random = vi.spyOn(Math, 'random').mockReturnValue(0.25);
    vi.useFakeTimers();
    try {
      const listening = {
        ...MODEL,
        face: 'voice',
        selectedId: 'voice',
        voice: {
          ...IDLE_VOICE,
          state: 'listening',
          text: '再次点击以完成',
          runActive: true,
          waving: true,
        },
      };
      publish(listening);
      act(() => native.listeners.get('PressayKeyboardLevel')?.({ level: 0.8 }));
      publish({ ...MODEL, face: 'voice', selectedId: 'voice', voice: IDLE_VOICE });
      publish(listening);
      act(() => {
        vi.advanceTimersByTime(100);
      });
      const capsule = tree.root.find(
        (node) => isHost(node, 'AnimatedView') && typeof node.props.onTouchStart === 'function',
      );
      const heights = capsule
        .findAll(
          (node) =>
            typeof (node.props.height as { value?: unknown } | undefined)?.value === 'number' &&
            'color' in node.props,
        )
        .map((node) => (node.props.height as { value: number }).value);

      expect(heights).toHaveLength(7);
      expect(heights.every((height) => height === 4)).toBe(true);
    } finally {
      vi.useRealTimers();
      random.mockRestore();
    }
  });

  it('录音中：标题行留空，「再次点击以完成」与光晕最大外沿隔标题行同距，两种键盘高度都不压字', async () => {
    publish({
      ...MODEL,
      face: 'voice',
      selectedId: 'voice',
      voice: {
        ...IDLE_VOICE,
        state: 'listening',
        text: '再次点击以完成',
        runActive: true,
        waving: true,
      },
    });
    await settle();
    const layout = voiceLayout(390, MODEL.height - FACE_TOP);
    const frameOf = (node: ReactTestInstance): { top?: number } =>
      Object.assign({}, ...[node.props.style].flat(2).filter(Boolean));
    const prompt = tree.root.find(
      (node) =>
        isHost(node, 'AnimatedView') &&
        node.props.pointerEvents === 'none' &&
        node.findAll((child) => isHost(child, 'Text') && child.props.children === '再次点击以完成')
          .length > 0,
    );

    expect(frameOf(prompt).top).toBe(layout.promptTop);
    // The distance from the outermost edge of the glow to the prompt is equal to the distance from the bottom of the title line to the top of the capsule; both iOS 264 and Android 320 heights can accommodate it.
    const titleGap =
      layout.centerY - VOICE_CAPSULE_HEIGHT / 2 - (layout.titleTop + VOICE_STATUS_HEIGHT);
    for (const faceHeight of [264 - FACE_TOP, 320 - FACE_TOP]) {
      const each = voiceLayout(390, faceHeight);
      expect(
        each.promptTop - (each.centerY + (VOICE_RECORDING_DIAMETER * VOICE_GLOW_MAX) / 2),
      ).toBeCloseTo(titleGap);
      expect(each.promptTop + VOICE_STATUS_HEIGHT).toBeLessThan(faceHeight);
    }
    const shown = tree.root
      .findAll((node) => isHost(node, 'Text'))
      .map((node) => node.props.children);

    expect(shown.filter((text) => text === '再次点击以完成')).toHaveLength(1);
  });

  it('大圆随声音动：音量驱动竖条、本体放大与光晕，静音塌回', async () => {
    const random = vi.spyOn(Math, 'random').mockReturnValue(0.25);
    vi.useFakeTimers();
    try {
      publish({
        ...MODEL,
        face: 'voice',
        selectedId: 'voice',
        voice: {
          ...IDLE_VOICE,
          state: 'listening',
          text: '再次点击以完成',
          runActive: true,
          waving: true,
        },
      });
      const capsule = (): ReactTestInstance =>
        tree.root.find(
          (node) => isHost(node, 'AnimatedView') && typeof node.props.onTouchStart === 'function',
        );
      // The height of each vertical bar is an animation value (the deformation driven by the native system is interpolated using this value).
      const heights = (): number[] =>
        capsule()
          .findAll(
            (node) =>
              typeof (node.props.height as { value?: unknown } | undefined)?.value === 'number' &&
              'color' in node.props,
          )
          .map((node) => (node.props.height as { value: number }).value);
      const glow = (): ReactTestInstance[] =>
        tree.root.findAll(
          (node) =>
            isHost(node, 'AnimatedView') &&
            (Object.assign({}, ...[node.props.style].flat()) as { backgroundColor?: string })
              .backgroundColor === keyboardPalette('light', 'ios').glow,
        );
      act(() => native.listeners.get('PressayKeyboardLevel')?.({ level: 0.5 }));
      act(() => {
        vi.advanceTimersByTime(100);
      });
      // Dithering set to 0: The middle one = 1 × 0.5 × 1.2, height 4 + 55 × 0.6; the lowest weights at both ends are 0.2.
      expect(heights()[3]).toBeCloseTo(37);
      expect(heights()[0]).toBeCloseTo(4 + 55 * 0.12);
      expect(glow()).toHaveLength(1);
      const scaleOf = (node: ReactTestInstance): number =>
        (
          Object.assign({}, ...[node.props.style].flat()) as {
            transform: { scale: { value: number } }[];
          }
        ).transform[0]!.scale.value;

      expect(scaleOf(glow()[0]!)).toBeCloseTo(1.6);
      const pulse = tree.root.find(
        (node) =>
          isHost(node, 'AnimatedView') &&
          node !== capsule() &&
          // The transition between faces also features an animated view with deformation: the pulsation layer shows "scale in the deformation".
          'scale' in
            ((
              Object.assign({}, ...[node.props.style].flat()) as {
                transform?: Record<string, unknown>[];
              }
            ).transform?.[0] ?? {}) &&
          node.findAll((child) => child === capsule()).length > 0,
      );

      expect(scaleOf(pulse)).toBeCloseTo(1.24);
      act(() => native.listeners.get('PressayKeyboardLevel')?.({ level: 0 }));
      act(() => {
        vi.advanceTimersByTime(100);
      });
      // The next block decays over 100 milliseconds (2.5 blocks): the middle one almost returns to its lowest point, without trailing flickering.
      expect(heights()[3]).toBeCloseTo(4 + 55 * 0.6 * 0.1 ** 2.5, 1);
    } finally {
      vi.useRealTimers();
      random.mockRestore();
    }
  });

  it('异常保留圆形图标与语义色，普通回执不带图标', async () => {
    const palette = keyboardPalette('light', 'ios');
    const iconColor = (): unknown =>
      tree.root.find((node) => isHost(node, 'Icon') && node.props.name === 'circle-alert').props
        .color;
    publish({
      ...MODEL,
      face: 'voice',
      selectedId: 'voice',
      notice: { id: 7, text: '语音输入失败', action: null, tone: 'error' },
    });
    await settle();

    expect(iconColor()).toBe(palette.danger);
    publish({
      ...MODEL,
      face: 'voice',
      selectedId: 'voice',
      notice: { id: 8, text: '额度快用完了', action: null, tone: 'info' },
    });
    await settle();

    expect(
      tree.root.findAll((node) => isHost(node, 'Icon') && node.props.name === 'circle-alert'),
    ).toHaveLength(0);
    publish({
      ...MODEL,
      face: 'voice',
      selectedId: 'voice',
      notice: { id: 9, text: '安全输入，口述未保留', action: null, tone: 'warning' },
    });
    await settle();

    expect(iconColor()).toBe(palette.warning);
  });

  it('fallback 只显示复制结果与单行复制按钮，动作回传当前提示 id', async () => {
    publish({
      ...MODEL,
      face: 'voice',
      selectedId: 'voice',
      notice: { id: 42, text: '未写入，已复制', action: '复制', tone: 'info' },
    });
    await settle();
    const button = tree.root.find(
      (node) =>
        isHost(node, 'Pressable') &&
        node.findAll((child) => isHost(child, 'Text') && child.props.children === '复制').length >
          0,
    );
    const label = button.find((node) => isHost(node, 'Text') && node.props.children === '复制');

    expect(label.props.numberOfLines).toBe(1);
    expect(Object.assign({}, ...[button.props.style].flat()).flexShrink).toBe(0);
    act(() => button.props.onPress());

    expect(log).toContain('notice:42');
    expect(
      tree.root.findAll((node) => isHost(node, 'Text') && node.props.children === '未写入，已复制'),
    ).toHaveLength(1);
  });

  it('额度备用显示标题、慢速说明和购买入口，普通备用只显示慢速说明', async () => {
    const readText = (copy: string) =>
      tree.root.findAll((node) => isHost(node, 'Text') && node.props.children === copy);
    publish({
      ...MODEL,
      face: 'voice',
      selectedId: 'voice',
      notice: {
        id: 43,
        text: '免费额度已用完\n比平常花的时间更长……',
        action: '升级 Pro',
        tone: 'info',
      },
    });
    await settle();

    expect(readText('免费额度已用完')).toHaveLength(1);
    expect(readText('比平常花的时间更长……')).toHaveLength(1);
    const upgrade = tree.root.find(
      (node) =>
        isHost(node, 'Pressable') &&
        node.findAll((child) => isHost(child, 'Text') && child.props.children === '升级 Pro')
          .length > 0,
    );
    act(() => upgrade.props.onPress());

    expect(log).toContain('notice:43');

    publish({
      ...MODEL,
      face: 'voice',
      selectedId: 'voice',
      notice: { id: 44, text: '比平常花的时间更长……', action: null, tone: 'info' },
    });
    await settle();

    expect(readText('免费额度已用完')).toHaveLength(0);
    expect(readText('比平常花的时间更长……')).toHaveLength(1);
    expect(readText('升级 Pro')).toHaveLength(0);

    publish({ ...MODEL, face: 'voice', selectedId: 'voice', notice: null });
    await settle();

    expect(readText('比平常花的时间更长……')).toHaveLength(0);
  });

  it('点按停止进入整理：文案写在刚点的胶囊上、胶囊里只有这一行字，上方一行留空', async () => {
    publish({
      ...MODEL,
      face: 'voice',
      selectedId: 'voice',
      voice: {
        ...IDLE_VOICE,
        state: 'refining',
        text: '正在整理…',
        showMic: false,
        runActive: true,
      },
    });
    await settle();
    const capsule = tree.root.find(
      (node) => isHost(node, 'AnimatedView') && typeof node.props.onTouchStart === 'function',
    );
    const texts = (root: ReactTestInstance): unknown[] =>
      root.findAll((node) => isHost(node, 'Text')).map((node) => node.props.children);

    expect(texts(capsule)).toEqual(['正在整理…']);
    expect(capsule.findAll((node) => isHost(node, 'Icon'))).toHaveLength(0);
    expect(texts(tree.root).filter((text) => text === '正在整理…')).toHaveLength(1);
  });

  it('录音中顶栏只有字标，中止 × 在键盘右上角，次级键整体淡出', async () => {
    publish({
      ...MODEL,
      face: 'voice',
      selectedId: 'voice',
      voice: { ...IDLE_VOICE, state: 'listening', runActive: true, waving: true },
    });
    await settle();

    expect(() => pressable(tree, 'EN')).toThrow();
    (pressable(tree, '取消录音').props.onPress as () => void)();

    expect(log).toContain('abort');
    expect(log).not.toContain('haptic');
    // Return, ⌫, @ fade out completely without moving.
    const keys = tree.root.find(
      (node) =>
        isHost(node, 'AnimatedView') &&
        node.props.pointerEvents === 'none' &&
        node.findAll((child) => isHost(child, 'Text') && child.props.children === '@').length > 0,
    );

    expect(
      (Object.assign({}, ...[keys.props.style].flat()) as { opacity: { value: number } }).opacity
        .value,
    ).toBe(0);
  });

  describe('切换教学', () => {
    const texts = (): unknown[] =>
      tree.root.findAll((node) => isHost(node, 'Text')).map((node) => node.props.children);
    const card = (): ReactTestInstance =>
      tree.root.find(
        (node) => isHost(node, 'View') && node.props.accessibilityViewIsModal === true,
      );
    const button = (label: string): ReactTestInstance =>
      card().find(
        (node) =>
          isHost(node, 'Pressable') &&
          node.findAll((child) => isHost(child, 'Text') && child.props.children === label).length >
            0,
      );

    it('模型带教学标记：卡片只盖当前面，两页依次是滑动切换与语音键，「知道了」收起并交原生记为已看过', async () => {
      publish({ ...MODEL, switchTutorial: true });
      await settle();
      const frame = Object.assign({}, ...[card().props.style].flat()) as {
        top: number;
        height: number;
        width: number;
      };
      // The card layer is exactly in the current area: the total height of the keyboard and the top bar remain unchanged.
      expect(frame).toMatchObject({ top: FACE_TOP, height: MODEL.height - FACE_TOP, width: 390 });
      expect(pressable(tree, 'EN')).toBeDefined();
      expect(texts()).toEqual(expect.arrayContaining(['左右滑动切换键盘', '下一步']));
      expect(texts()).not.toContain('知道了');
      (button('下一步').props.onPress as () => void)();
      await settle();

      expect(texts()).toEqual(
        expect.arrayContaining(['点一下语音键开始说，再点一下停止', '知道了']),
      );
      expect(log).not.toContain('tutorialSeen');
      (button('知道了').props.onPress as () => void)();
      await settle();

      expect(log).toContain('tutorialSeen');
      // The native model is stored before the next one arrives, without any need for back-and-forth.
      expect(() => card()).toThrow();
    });

    it('在卡片上照着示意横滑：真的切到相邻键盘并收起教学；那个方向到头则无动作', async () => {
      publish({ ...MODEL, switchTutorial: true });
      await settle();
      const swipe = (from: number, to: number): void => {
        touch(card(), 'onTouchStart', from, 100, 0);
        touch(card(), 'onTouchMove', (from + to) / 2, 100, 40);
        touch(card(), 'onTouchMove', to, 100, 80);
        touch(card(), 'onTouchEnd', to, 100, 90);
      };
      // The selected item is already the last one in the list: move left (to the next item) to the end, the card remains, and it is not marked as read.
      act(() => swipe(300, 150));
      await settle();

      expect(texts()).toContain('左右滑动切换键盘');
      expect(log.some((entry) => entry.startsWith('select:'))).toBe(false);
      expect(log).not.toContain('tutorialSeen');
      // Right (back to previous): Switch to English, hide the card, marked as read.
      act(() => swipe(100, 260));
      await settle();

      expect(log).toContain('select:ime:en-US:qwerty');
      expect(log).toContain('tutorialSeen');
      expect(() => card()).toThrow();
    });

    it('横滑成立的那次触摸不算按钮点按', async () => {
      publish({ ...MODEL, switchTutorial: true });
      await settle();
      act(() => {
        touch(card(), 'onTouchStart', 300, 100, 0);
        touch(card(), 'onTouchMove', 280, 100, 40);
        (button('下一步').props.onPress as () => void)();
      });

      expect(texts()).toContain('左右滑动切换键盘');
    });

    it('卡片在场时下面的键位不接收触摸：卡片层盖在面之后并自己接管触摸', async () => {
      publish({ ...MODEL, switchTutorial: true });
      await settle();

      expect((card().props.onStartShouldSetResponder as () => boolean)()).toBe(true);
      expect(Object.assign({}, ...[card().props.style].flat())).toMatchObject({
        backgroundColor: keyboardPalette('light', 'ios').panel,
      });
      const layers = tree.root.findAll(
        (node) => isHost(node, 'View') && typeof node.props.onTouchStart === 'function',
      );
      // Rendering order, i.e., stacking order: The touch layer of the text surface is in front, followed by the card layer (on top).
      expect(layers.indexOf(card())).toBeGreaterThan(layers.indexOf(overlay(tree)));
    });

    it('不该出的时候不出：没有标记、安全输入、run 进行中、引导教学在场、只有一个面', async () => {
      const hidden = async (model: Record<string, unknown>): Promise<void> => {
        publish(model);
        await settle();
        expect(() => card(), JSON.stringify(model).slice(0, 80)).toThrow();
      };
      await hidden({ ...MODEL });
      await hidden({ ...MODEL, switchTutorial: true, secureInput: true });
      await hidden({
        ...MODEL,
        switchTutorial: true,
        face: 'voice',
        selectedId: 'voice',
        voice: { ...IDLE_VOICE, state: 'listening', runActive: true, waving: true },
      });
      await hidden({
        ...MODEL,
        switchTutorial: true,
        face: 'voice',
        selectedId: 'voice',
        coach: 'dictation',
      });
      await hidden({ ...MODEL, switchTutorial: true, keyboards: [MODEL.keyboards[1]] });
    });

    it('示意动画循环播放；系统减弱动态效果时不启动，停在静态画面', async () => {
      native.loops = 0;
      native.reduceMotion = true;
      publish({ ...MODEL, switchTutorial: true });
      await settle();

      expect(card()).toBeDefined();
      expect(native.loops).toBe(0);
      publish({ ...MODEL });
      await settle();
      native.reduceMotion = false;
      publish({ ...MODEL, switchTutorial: true });
      await settle();

      expect(native.loops).toBeGreaterThan(0);
    });

    it('三语文案齐全，界面语言随模型', async () => {
      publish({ ...MODEL, locale: 'en-US', switchTutorial: true });
      await settle();

      expect(texts()).toEqual(
        expect.arrayContaining(['Swipe left or right to change keyboards', 'Next']),
      );
      publish({ ...MODEL, locale: 'zh-TW', switchTutorial: true });
      await settle();

      expect(texts()).toEqual(expect.arrayContaining(['左右滑動切換鍵盤', '下一步']));
    });
  });
});
