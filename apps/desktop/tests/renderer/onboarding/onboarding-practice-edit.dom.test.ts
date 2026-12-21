// @vitest-environment jsdom
import { act, createElement, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ShortcutBinding } from '../../../src/shared/shortcuts.js';
import type {
  DesktopInputMode,
  OnboardingPracticeResult,
  VoiceRunState,
} from '../../../src/shared/ipc-contract.js';
import { defaultSettingsView } from '../../../src/renderer/shared/settings-view.js';
import { PracticeEditStep } from '../../../src/renderer/onboarding/practice-edit-step.js';
import { PracticeStep } from '../../../src/renderer/onboarding/practice-step.js';
import { t } from '../../../src/shared/i18n.js';
import { ONBOARDING_STEPS } from '../../../src/renderer/onboarding/steps.js';

import {
  applyPracticeEdit,
  insertAtCaret,
} from '../../../src/renderer/onboarding/practice-host.js';

function field(value: string): HTMLTextAreaElement {
  const element = document.createElement('textarea');
  element.value = value;
  document.body.append(element);
  return element;
}

/**
 * The replacement in the practice box is actually written into the textarea.
 * If the positions match, replace them accordingly; if they don't match, find the original text. If neither option works, add a new entry.
 */
describe('练习框改写替换', () => {
  it('按上报位置替换选区，并把改动作为 input 事件交给受控组件', () => {
    const element = field('前面。明天下午四点开会。后面。');
    const inputs: string[] = [];
    element.addEventListener('input', () => inputs.push(element.value));

    applyPracticeEdit(element, '明天下午四点开会。', '· 时间：明天下午四点', { start: 3, end: 12 });

    expect(element.value).toBe('前面。· 时间：明天下午四点后面。');
    expect(inputs).toEqual(['前面。· 时间：明天下午四点后面。']);
  });

  it('位置对不上时按原文查找；正文里已没有那段就追加到末尾，不覆盖别的字', () => {
    const shifted = field('已经改过的正文。明天下午四点开会。');
    applyPracticeEdit(shifted, '明天下午四点开会。', '改写结果', { start: 0, end: 9 });

    expect(shifted.value).toBe('已经改过的正文。改写结果');

    const gone = field('完全不同的正文');
    applyPracticeEdit(gone, '找不到的句子', '改写结果', null);

    expect(gone.value).toBe('完全不同的正文\n改写结果');
  });

  it('没选中就点按仍是口述：文字写进光标处', () => {
    const element = field('前后');
    element.setSelectionRange(1, 1);
    insertAtCaret(element, '中');

    expect(element.value).toBe('前中后');
  });
});

describe('pressay-rf-2026-09-15-3 静态引导与两步指令练习', () => {
  const source = 'The meeting starts at four.';
  const settings = defaultSettingsView('darwin', 'zh-CN');
  const setPracticeActive = vi.fn();
  const reportPracticeSelection = vi.fn();
  const reportPracticeDelivered = vi.fn();
  const onMemoChange = vi.fn();
  const onComplete = vi.fn();
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  let resultListener: ((result: OnboardingPracticeResult) => void) | null;
  let hintListener: ((visible: boolean) => void) | null;
  let wrongModeListener: ((id: string, mode: DesktopInputMode) => void) | null;
  let runListener: ((state: VoiceRunState) => void) | null;

  function receive(
    result: Omit<
      OnboardingPracticeResult,
      'practiceId' | 'inputMode' | 'destination' | 'delivery'
    > &
      Partial<OnboardingPracticeResult>,
  ): void {
    const activation = setPracticeActive.mock.calls.findLast((call) => call[0] === true)!;
    resultListener!({
      practiceId: activation[2],
      inputMode: result.mode,
      delivery: result.mode === 'command' ? 'replace' : undefined,
      destination: activation[1] === 'readonly' ? 'notice' : 'field',
      ...result,
    });
  }

  function Harness({
    exercise = 'rewrite',
    binding = settings.device.voiceShortcut,
    stopBinding = settings.device.voiceShortcut,
    targetLanguage = 'en-US',
  }: {
    exercise?: 'fillers' | 'correction' | 'structure' | 'translate' | 'create' | 'rewrite';
    binding?: ShortcutBinding;
    stopBinding?: ShortcutBinding;
    targetLanguage?: string;
  }) {
    const [result, onResult] = useState<OnboardingPracticeResult | null>(null);
    const [completed, setCompleted] = useState(false);
    const step = ONBOARDING_STEPS.find((item) => item.exercise === exercise)!;
    const props = {
      step,
      binding,
      stopBinding,
      targetLanguage,
      keyPressed: false,
      result,
      completed,
      onResult,
      onMemoChange,
      onComplete: () => {
        onComplete();
        setCompleted(true);
      },
      onNext: () => undefined,
    };
    return step.kind === 'practice'
      ? createElement(PracticeStep, props)
      : createElement(PracticeEditStep, { ...props, memo: source });
  }
  it.each(['fillers', 'translate'] as const)(
    '交付计时：%s 练习先写入 DOM 再回传 run 身份',
    async (exercise) => {
      await act(async () => root.render(createElement(Harness, { exercise })));
      reportPracticeDelivered.mockImplementationOnce((runId) => {
        expect(runId).toBe('receipt-run');
        expect(host.querySelector('textarea')!.value).toBe('真实结果。');
      });
      await act(async () =>
        receive({
          runId: 'receipt-run',
          mode: 'dictation',
          inputMode: exercise === 'translate' ? 'translation' : 'dictation',
          selection: null,
          transcript: '原话',
          refinedText: '真实结果。',
          durationMs: 1000,
          detectedLanguage: 'zh',
        }),
      );

      expect(reportPracticeDelivered).toHaveBeenCalledExactlyOnceWith('receipt-run');
    },
  );

  const continueButton = () =>
    host.querySelector<HTMLButtonElement>('[data-testid="onboarding-continue-practice"]');
  const instruction = () =>
    host.querySelector('[data-testid="onboarding-practice-guide"] blockquote');
  const guide = () => host.querySelector('[data-testid="onboarding-practice-guide"]')!;

  beforeEach(async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.clearAllMocks();
    resultListener = null;
    runListener = null;
    hintListener = null;
    wrongModeListener = null;
    Object.defineProperty(window, 'pressay', {
      configurable: true,
      value: {
        app: { getPlatform: () => 'darwin' },
        settings: { get: async () => settings, onChanged: () => () => undefined },
        onboarding: {
          setPracticeActive,
          reportPracticeSelection,
          reportPracticeDelivered,
          onPracticeResult: (listener: (result: OnboardingPracticeResult) => void) => {
            resultListener = listener;
            return () => {
              resultListener = null;
            };
          },
          onPracticeWrongMode: (listener: (id: string, mode: DesktopInputMode) => void) => {
            wrongModeListener = listener;
            return () => {
              wrongModeListener = null;
            };
          },
          onPracticeHint: (listener: (visible: boolean) => void) => {
            hintListener = listener;
            return () => {
              hintListener = null;
            };
          },
        },
        voice: {
          getState: async () => ({
            phase: 'idle',
            mode: 'dictation',
            confirmed: false,
            runId: null,
            failureKind: null,
          }),
          onStateChanged: (listener: (state: VoiceRunState) => void) => {
            runListener = listener;
            return () => {
              runListener = null;
            };
          },
        },
        capsule: { onCaptureChanged: () => () => undefined },
      },
    });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => root.render(createElement(Harness)));
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    expect(setPracticeActive).toHaveBeenLastCalledWith(false);
    expect(resultListener).toBeNull();
    expect(hintListener).toBeNull();
    expect(wrongModeListener).toBeNull();
  });

  it('选中与录音提示直接展示当前按键，改成组合键后同步更新', async () => {
    await act(async () => root.render(createElement(Harness, { binding: ['LeftCommand'] })));
    const field = host.querySelector('textarea')!;
    const status = () =>
      host.querySelector('[data-testid="onboarding-practice-guide"] [role="status"]')!;
    // Select the first without teaching the second shortcut: Only select all text on the right side.
    expect(status().textContent).not.toContain('⌘A');
    expect(status().textContent).toContain('选中右侧文本框中的全部文字');
    expect(status().querySelectorAll('.kbd')).toHaveLength(0);

    await act(async () => {
      field.setSelectionRange(0, source.length);
      document.dispatchEvent(new Event('selectionchange'));
    });
    // Start taking the current mode binding, end taking the oral binding, both clearly displayed.
    expect(status().textContent).toContain('说出下方要求');
    expect(status().textContent).toContain('说完点按');
    expect([...status().querySelectorAll('.kbd')].map((key) => key.textContent)).toEqual([
      '左 ⌘',
      'Fn',
    ]);
    expect(status().textContent).not.toContain('快捷键');

    await act(async () =>
      root.render(createElement(Harness, { binding: ['LeftControl', 'Space'] })),
    );

    expect([...status().querySelectorAll('.kbd')].map((key) => key.textContent)).toEqual([
      '左 ⌃',
      '空格',
      'Fn',
    ]);
    expect(status().textContent).not.toContain('左 ⌘');
    const selectedGuide = guide().innerHTML;
    await act(async () =>
      runListener!({
        phase: 'sustained',
        mode: 'command',
        confirmed: true,
        runId: 'practice',
        failureKind: null,
      }),
    );

    expect(guide().innerHTML).toBe(selectedGuide);
    // Audio feedback is only provided by a floating capsule at the bottom of the screen; no additional indicators are placed anywhere within the guidance window.
    expect(host.querySelector('[data-testid="onboarding-practice-pill"]')).toBeNull();
    expect(host.querySelector('.cmp-transcribe-pill')).toBeNull();
  });

  it.each(['fillers', 'correction', 'structure', 'translate', 'rewrite'] as const)(
    '%s 从录音到完成始终保留说明和预置示例，选区收起也不退回选字提示',
    async (exercise) => {
      await act(async () => root.render(createElement(Harness, { exercise })));
      const field = host.querySelector('textarea')!;
      const step = ONBOARDING_STEPS.find((item) => item.exercise === exercise)!;
      const mode = step.mode === 'command' ? 'command' : 'dictation';
      if (mode === 'command') {
        await act(async () => {
          field.setSelectionRange(0, source.length);
          document.dispatchEvent(new Event('selectionchange'));
        });
      }
      const originalGuide = guide().innerHTML;
      const originalTitle = host.querySelector('h1')!.innerHTML;
      const emitPhase = async (phase: VoiceRunState['phase']) => {
        await act(async () =>
          runListener!({
            phase,
            mode,
            confirmed: phase !== 'preparing',
            runId: 'practice',
            failureKind: null,
          }),
        );
        expect(guide().innerHTML).toBe(originalGuide);
        expect(host.querySelector('h1')!.innerHTML).toBe(originalTitle);
      };
      for (const phase of ['preparing', 'sustained', 'refining'] as const) await emitPhase(phase);
      await act(async () =>
        receive({
          runId: 'practice',
          mode,
          inputMode: step.mode,
          selection: mode === 'command' ? source : null,
          transcript: '这是我自由发挥的内容，与预置示例不同。',
          refinedText: '实际处理结果。',
          durationMs: 1_000,
          detectedLanguage: 'zh',
        }),
      );

      expect(field.value).toBe('实际处理结果。');
      expect(continueButton()?.disabled).toBe(false);

      await act(async () => {
        field.setSelectionRange(0, 0);
        document.dispatchEvent(new Event('selectionchange'));
      });

      expect(guide().innerHTML).toBe(originalGuide);
      for (const phase of ['succeeded', 'idle'] as const) await emitPhase(phase);

      expect(guide().textContent).not.toContain('刚才你说的');
      expect(guide().textContent).not.toContain('自由发挥');
      // Even after a retry failure, state descriptions cannot replace the content that the user is referring to; completed examples should not be abandoned due to this (alignment with Typeless).
      for (const phase of ['preparing', 'failed', 'idle'] as const) await emitPhase(phase);

      expect(continueButton()?.disabled).toBe(false);
    },
  );

  it.each(['rewrite'] as const)(
    '%s 选中后只更新左侧提示，右侧保留原输入框，真实结果仍替换选区',
    async (exercise) => {
      await act(async () => root.render(createElement(Harness, { exercise })));
      const field = host.querySelector('textarea')!;
      const practiceHost = host.querySelector('[data-testid="onboarding-practice-host"]')!;
      const beforeSelection = practiceHost.innerHTML;

      expect(field.readOnly).toBe(false);
      expect(instruction()).toBeNull();
      expect(host.querySelector('[data-testid="practice-selection"]')).toBeNull();
      expect(setPracticeActive).toHaveBeenCalledWith(
        true,
        'editable',
        expect.any(String),
        'command',
      );
      expect(continueButton()).toBeNull();

      await act(async () => {
        field.setSelectionRange(0, source.length);
        document.dispatchEvent(new Event('selectionchange'));
      });

      expect(reportPracticeSelection).toHaveBeenLastCalledWith(source);
      expect(instruction()).not.toBeNull();
      expect(host.querySelector('[data-testid="practice-selection"]')).toBeNull();
      expect(practiceHost.innerHTML).toBe(beforeSelection);
      expect(field.selectionStart).toBe(0);
      expect(field.selectionEnd).toBe(source.length);
      // When selected, it only returns to the left-side word selection prompt; the right-side scenarios and text remain unchanged.
      await act(async () => {
        field.setSelectionRange(0, 0);
        document.dispatchEvent(new Event('selectionchange'));
      });

      expect(reportPracticeSelection).toHaveBeenLastCalledWith(null);
      expect(instruction()).toBeNull();
      expect(practiceHost.innerHTML).toBe(beforeSelection);
      await act(async () => {
        field.setSelectionRange(0, source.length);
        document.dispatchEvent(new Event('selectionchange'));
      });
      await act(async () =>
        receive({
          runId: 'practice',
          mode: 'command',
          selection: source,
          transcript: '翻译成中文',
          refinedText: '会议四点开始。',
          durationMs: 1_000,
          detectedLanguage: 'zh',
        }),
      );

      expect(field.value).toBe('会议四点开始。');
      expect(continueButton()?.disabled).toBe(false);
      expect(host.textContent).not.toContain('已替换选中文字');
    },
  );

  it.each(['rewrite'] as const)('%s 第一次服务出错、重试成功后「继续」可点', async (exercise) => {
    await act(async () => root.render(createElement(Harness, { exercise })));
    const field = host.querySelector('textarea')!;
    await act(async () => {
      field.setSelectionRange(0, source.length);
      document.dispatchEvent(new Event('selectionchange'));
    });
    const emit = async (runId: string, phase: VoiceRunState['phase'], confirmed = true) => {
      await act(async () =>
        runListener!({
          phase,
          mode: 'command',
          confirmed,
          runId,
          failureKind: phase === 'failed' ? 'upstream_unavailable' : null,
        }),
      );
    };
    await emit('first', 'preparing', false);
    for (const phase of ['sustained', 'refining', 'failed'] as const) await emit('first', phase);

    expect(continueButton()).toBeNull();
    await emit('retry', 'preparing', false);
    for (const phase of ['sustained', 'refining'] as const) await emit('retry', phase);
    await act(async () =>
      runListener!({
        phase: 'idle',
        mode: 'dictation',
        confirmed: false,
        runId: null,
        failureKind: null,
      }),
    );
    await act(async () =>
      receive({
        runId: 'retry',
        mode: 'command',
        selection: source,
        transcript: '翻译成中文',
        refinedText: '会议四点开始。',
        durationMs: 1_000,
        detectedLanguage: 'zh',
      }),
    );

    expect(continueButton()?.disabled).toBe(false);
  });

  it('没选中时按口述处理：文字写进框里，仍未完成指令练习', async () => {
    const unselectedGuide = guide().innerHTML;
    await act(async () =>
      receive({
        runId: 'practice',
        mode: 'dictation',
        selection: null,
        transcript: '翻译成中文',
        refinedText: '翻译成中文。',
        durationMs: 1_000,
        detectedLanguage: 'zh',
      }),
    );

    expect(host.querySelector('textarea')!.value).toContain('翻译成中文。');
    expect(onComplete).not.toHaveBeenCalled();
    expect(continueButton()).toBeNull();
    expect(guide().innerHTML).toBe(unselectedGuide);
  });

  it('迟到的上一页回执不写入当前练习、不解锁继续', async () => {
    await act(async () =>
      receive({
        practiceId: 'departed-page',
        runId: 'late',
        mode: 'command',
        selection: source,
        transcript: '修改',
        refinedText: '迟到结果',
        durationMs: 1000,
        detectedLanguage: 'zh',
      }),
    );

    expect(host.querySelector('textarea')!.value).toBe(source);
    expect(onComplete).not.toHaveBeenCalled();
    expect(reportPracticeDelivered).not.toHaveBeenCalled();
    expect(continueButton()).toBeNull();
  });

  it('writing insert 返回时仍有选区则交还正式通知，不覆盖已选素材', async () => {
    const field = host.querySelector('textarea')!;
    field.setSelectionRange(0, source.length);
    await act(async () =>
      receive({
        runId: 'reply-in-editable',
        mode: 'command',
        inputMode: 'command',
        delivery: 'insert',
        selection: source,
        transcript: '拟回复',
        refinedText: '回复草稿',
        durationMs: 1000,
        detectedLanguage: 'zh',
      }),
    );

    expect(field.value).toBe(source);
    expect(reportPracticeDelivered).toHaveBeenLastCalledWith('reply-in-editable', true);
  });

  it('翻译回执按冻结的输出语言声明真实正文语言，模式说明仍跟随界面', async () => {
    await act(async () => root.render(createElement(Harness, { exercise: 'translate' })));
    await act(async () =>
      receive({
        runId: 'translated',
        inputMode: 'translation',
        outputLanguage: 'de',
        mode: 'dictation',
        selection: null,
        transcript: '明天下午见',
        refinedText: 'Bis morgen Nachmittag.',
        durationMs: 1000,
        detectedLanguage: 'zh',
      }),
    );

    expect(host.querySelector('textarea')!.lang).toBe('de');
    expect(host.querySelector('textarea')!.value).toBe('Bis morgen Nachmittag.');
    expect(onComplete).toHaveBeenCalledOnce();
  });

  const practiceId = () =>
    host.querySelector<HTMLElement>('[data-practice-id]')!.dataset['practiceId']!;
  const hint = () => host.querySelector('[data-testid="onboarding-practice-hint"]');
  it.each([
    ['fillers', 'dictation', 'translation', '翻译', '口述'],
    ['translate', 'translation', 'dictation', '口述', '翻译'],
    ['create', 'command', 'translation', '翻译', '指令'],
    ['rewrite', 'command', 'dictation', '口述', '指令'],
  ] as const)(
    '%s 练习误按其他模式时只提示当前绑定，保留正文、焦点、选区和进度，正确启动后收起',
    async (exercise, expected, actual, pressed, target) => {
      await act(async () => root.render(createElement(Harness, { exercise, binding: ['F17'] })));
      expect(setPracticeActive).toHaveBeenLastCalledWith(true, 'editable', practiceId(), expected);
      const field = host.querySelector('textarea')!;
      if (exercise !== 'rewrite') await typeInto(field, source);
      await act(async () => {
        field.setSelectionRange(0, source.length);
        document.dispatchEvent(new Event('selectionchange'));
      });
      const original = guide().innerHTML;
      const memoUpdates = onMemoChange.mock.calls.length;
      await act(async () => wrongModeListener!('previous-page', actual));
      expect(hint()).toBeNull();
      await act(async () => wrongModeListener!(practiceId(), actual));
      expect(hint()?.getAttribute('role')).toBe('status');
      expect(hint()?.textContent).toBe(`刚才按的是${pressed}键。请按 F17 练习${target}。`);
      expect(hint()?.querySelector('.kbd')?.textContent).toBe('F17');
      expect(guide().innerHTML).toBe(original);
      expect(document.activeElement).toBe(field);
      expect(field.value).toBe(source);
      expect([field.selectionStart, field.selectionEnd]).toEqual([0, source.length]);
      expect(onMemoChange).toHaveBeenCalledTimes(memoUpdates);
      expect(reportPracticeDelivered).not.toHaveBeenCalled();
      expect(onComplete).not.toHaveBeenCalled();
      expect(continueButton()).toBeNull();

      await act(async () =>
        runListener!({
          phase: 'preparing',
          confirmed: true,
          runId: 'correct',
          inputMode: expected,
          mode: expected === 'command' ? 'command' : 'dictation',
          failureKind: null,
        }),
      );
      expect(hint()).toBeNull();
    },
  );

  it('改写未选字时，未确认的指令预录和错按口述键不跳过选字提示，选中后再显示指令键', async () => {
    await act(async () => root.render(createElement(Harness, { binding: ['F18'] })));
    await act(async () =>
      runListener!({
        phase: 'preparing',
        confirmed: false,
        runId: 'candidate',
        mode: 'command',
        failureKind: null,
      }),
    );
    await act(async () => wrongModeListener!(practiceId(), 'dictation'));
    expect(guide().textContent).toContain('选中右侧文本框中的全部文字');
    expect(hint()?.textContent).toBe('刚才按的是口述键。请先选中右侧的全部文字。');
    expect(instruction()).toBeNull();
    expect(host.querySelector('.kbd')).toBeNull();
    await act(async () => {
      host.querySelector('textarea')!.setSelectionRange(0, source.length);
      document.dispatchEvent(new Event('selectionchange'));
    });
    expect(hint()?.textContent).toBe('刚才按的是口述键。请按 F18 练习指令。');
  });

  it.each([
    ['en-US', 'You pressed the Command shortcut. Press F18 to practice Translation.'],
    ['zh-TW', '剛才按的是指令鍵。請按 F18 練習翻譯。'],
  ] as const)(
    '%s 错按提示按当前语言与新绑定更新，长按撤销不清除后到的错按提示',
    async (locale, text) => {
      window.pressay.settings.get = async () => defaultSettingsView('darwin', locale);
      const render = (key: 'F17' | 'F18') =>
        act(async () =>
          root.render(createElement(Harness, { exercise: 'translate', binding: [key] })),
        );
      await render('F17');
      await act(async () => hintListener!(true));
      await act(async () => wrongModeListener!(practiceId(), 'command'));
      await act(async () => hintListener!(false));
      expect(hint()?.querySelector('.kbd')?.textContent).toBe('F17');
      await render('F18');
      expect(hint()?.textContent).toBe(text);
      await act(async () => hintListener!(true));
      expect(hint()?.textContent).toBe(t(locale, 'onboarding.tap_hint'));
      expect(host.querySelectorAll('[data-testid="onboarding-practice-hint"]')).toHaveLength(1);
    },
  );

  it.each(['fillers', 'translate', 'create', 'rewrite'] as const)(
    '%s 长按提示走已有事件，不改变示例或继续条件；补齐长组合或确认新录音时收起',
    async (exercise) => {
      await act(async () => root.render(createElement(Harness, { exercise })));
      const before = guide().innerHTML;
      await act(async () => hintListener!(true));
      expect(host.querySelector('[data-testid="onboarding-practice-hint"]')?.textContent).toContain(
        '点按一下即可开始，无需长按。',
      );
      expect(guide().innerHTML).toBe(before);
      expect(continueButton()).toBeNull();
      expect(onComplete).not.toHaveBeenCalled();

      await act(async () =>
        runListener!({
          phase: 'idle',
          mode: 'dictation',
          confirmed: false,
          runId: null,
          failureKind: null,
        }),
      );

      expect(host.querySelector('[data-testid="onboarding-practice-hint"]')).not.toBeNull();
      await act(async () => hintListener!(false));
      expect(host.querySelector('[data-testid="onboarding-practice-hint"]')).toBeNull();
      await act(async () => hintListener!(true));
      await act(async () =>
        runListener!({
          phase: 'sustained',
          mode: 'dictation',
          confirmed: true,
          runId: 'next',
          failureKind: null,
        }),
      );

      expect(host.querySelector('[data-testid="onboarding-practice-hint"]')).toBeNull();
      expect(continueButton()).toBeNull();
    },
  );

  it.each(['en-US', 'zh-CN', 'zh-TW'] as const)(
    '%s 三个扩展练习分别显示开始键和口述结束键，改键后同步',
    async (locale) => {
      window.pressay.settings.get = async () => defaultSettingsView('darwin', locale);
      for (const exercise of ['translate', 'create', 'rewrite'] as const) {
        await act(async () =>
          root.render(
            createElement(Harness, {
              key: `${locale}-${exercise}`,
              exercise,
              binding: ['F19'],
              stopBinding: ['F18'],
            }),
          ),
        );
        const field = host.querySelector('textarea')!;
        if (exercise === 'rewrite')
          await act(async () => {
            field.setSelectionRange(0, source.length);
            document.dispatchEvent(new Event('selectionchange'));
          });
        const keys = () =>
          [...guide().querySelectorAll('[role="status"] .kbd')].map((key) => key.textContent);
        expect(keys()).toEqual(['F19', 'F18']);
        const messageKey =
          exercise === 'translate'
            ? 'onboarding.translation_idle'
            : exercise === 'create'
              ? 'onboarding.command_idle'
              : 'onboarding.selection_ready';
        expect(guide().querySelector('[role="status"]')?.textContent).toBe(
          t(locale, messageKey).replace('{shortcut}', 'F19').replace('{stopShortcut}', 'F18'),
        );
        await act(async () =>
          root.render(
            createElement(Harness, {
              key: `${locale}-${exercise}`,
              exercise,
              binding: ['F17'],
              stopBinding: ['F16'],
            }),
          ),
        );
        expect(keys()).toEqual(['F17', 'F16']);
      }
    },
  );

  it('翻译目标单独展示语言自称', async () => {
    await act(async () =>
      root.render(createElement(Harness, { exercise: 'translate', targetLanguage: 'en-US' })),
    );

    expect(host.textContent).toContain('译为 · English (United States)');
    expect(host.querySelector('[lang="en-US"][data-user-content]')?.textContent).toBe(
      'English (United States)',
    );
  });

  const valueLines = () =>
    host.querySelectorAll('[data-testid="onboarding-practice-value"] li').length;
  const runState = (phase: VoiceRunState['phase'], confirmed: boolean, runId: string | null) =>
    act(async () =>
      runListener!({ phase, mode: 'dictation', confirmed, runId, failureKind: null }),
    );
  async function typeInto(field: HTMLTextAreaElement, value: string): Promise<void> {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
        field,
        value,
      );
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }

  it.each(['fillers', 'rewrite'] as const)(
    '%s 完成后按键作废或错按翻译键，保留正文、继续按钮和价值句',
    async (exercise) => {
      await act(async () => root.render(createElement(Harness, { exercise })));
      const command = exercise === 'rewrite';
      await act(async () =>
        receive({
          runId: 'done',
          mode: command ? 'command' : 'dictation',
          selection: command ? source : null,
          transcript: '原话',
          refinedText: '整理好的句子。',
          durationMs: 1_000,
          detectedLanguage: 'zh',
        }),
      );

      expect(onComplete).toHaveBeenCalledOnce();
      expect(continueButton()?.disabled).toBe(false);
      const shownLines = valueLines();

      expect(shownLines).toBeGreaterThan(0);
      // Candidate in T_press broadcast "Preparing, Unconfirmed", then rejected and returned to idle, never forming a run.
      await runState('preparing', false, 'candidate');
      await runState('idle', false, null);

      expect(host.querySelector('textarea')!.value).toBe('整理好的句子。');
      expect(continueButton()?.disabled).toBe(false);
      expect(valueLines()).toBe(shownLines);

      await act(async () => wrongModeListener!(practiceId(), 'translation'));
      expect(hint()?.textContent).toContain('刚才按的是翻译键');
      expect(host.querySelector('textarea')!.value).toBe('整理好的句子。');
      expect(continueButton()?.disabled).toBe(false);
      expect(valueLines()).toBe(shownLines);
      expect(onComplete).toHaveBeenCalledOnce();
    },
  );

  it('新一次口述确认开始即收起价值句，「继续」仍可点', async () => {
    await act(async () => root.render(createElement(Harness, { exercise: 'fillers' })));
    await act(async () =>
      receive({
        runId: 'done',
        mode: 'dictation',
        selection: null,
        transcript: '原话',
        refinedText: '整理好的句子。',
        durationMs: 1_000,
        detectedLanguage: 'zh',
      }),
    );

    expect(valueLines()).toBeGreaterThan(0);

    await runState('sustained', true, 'again');

    expect(valueLines()).toBe(0);
    expect(continueButton()?.disabled).toBe(false);
  });

  it.each(['fillers', 'rewrite'] as const)(
    '%s 预置示例、手打和清空都不会将「跳过」换成「继续」',
    async (exercise) => {
      await act(async () => root.render(createElement(Harness, { exercise })));
      const field = host.querySelector('textarea')!;

      expect(continueButton()).toBeNull();

      await typeInto(field, '我自己打的字');

      expect(continueButton()).toBeNull();

      await typeInto(field, '');

      expect(continueButton()).toBeNull();
      expect(onComplete).not.toHaveBeenCalled();
    },
  );
});
