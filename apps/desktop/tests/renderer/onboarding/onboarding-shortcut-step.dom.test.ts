// @vitest-environment jsdom

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { PracticeStep } from '../../../src/renderer/onboarding/practice-step.js';
import { ShortcutStep } from '../../../src/renderer/onboarding/shortcut-step.js';
import { ONBOARDING_STEPS, type OnboardingStep } from '../../../src/renderer/onboarding/steps.js';
import { __resetDocumentLocalizationForTests } from '../../../src/renderer/shared/i18n.js';
import type { DesktopBridge } from '../../../src/shared/ipc-contract.js';
import { defaultSettingsView } from '../../../src/renderer/shared/settings-view.js';

let root: Root;
let host: HTMLDivElement;
const keyListeners = new Set<(keys: string[]) => void>();
const settings = defaultSettingsView('darwin', 'zh-CN');
const stepOf = (kind: OnboardingStep['kind']) =>
  ONBOARDING_STEPS.find((step) => step.kind === kind) as OnboardingStep;
const emitKeys = async (keys: string[]) =>
  act(async () => {
    for (const listener of [...keyListeners]) listener(keys);
  });
const button = (name: string) =>
  [...host.querySelectorAll('button')].find((node) => node.textContent?.trim() === name);

beforeEach(() => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  keyListeners.clear();
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  const bridge = {
    app: { getPlatform: () => 'darwin' },
    settings: {
      get: async () => settings,
      onChanged: () => () => undefined,
      update: vi.fn(async () => undefined),
    },
    onboarding: {
      setShortcutDemoActive: vi.fn(),
      setPracticeActive: vi.fn(),
      reportPracticeSelection: vi.fn(),
      onPracticeResult: () => () => undefined,
      onPracticeHint: () => () => undefined,
      onPracticeWrongMode: () => () => undefined,
    },
    voice: {
      getState: async () => ({
        phase: 'idle',
        mode: 'dictation',
        confirmed: false,
        runId: null,
        failureKind: null,
      }),
      onStateChanged: () => () => undefined,
    },
    keyboard: {
      startCapture: vi.fn(async () => undefined),
      stopCapture: vi.fn(async () => undefined),
      onKeysChanged: (listener: (keys: string[]) => void) => {
        keyListeners.add(listener);
        return () => keyListeners.delete(listener);
      },
      onCaptured: () => () => undefined,
    },
  } as unknown as DesktopBridge;
  Object.defineProperty(window, 'pressay', { configurable: true, value: bridge });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  vi.restoreAllMocks();
  host.remove();
  Reflect.deleteProperty(window, 'pressay');
  __resetDocumentLocalizationForTests();
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = false;
});

it('语音快捷键确认页：没收到当前绑定的真实按键前，「是的，继续」不可点；别的键不算', async () => {
  const onNext = vi.fn();
  await act(async () => {
    root.render(
      createElement(ShortcutStep, {
        step: stepOf('shortcut'),
        settings,
        platform: 'darwin',
        onBack: () => undefined,
        onNext,
      }),
    );
  });
  const binding = [...settings.device.voiceShortcut];

  expect(button('是的，继续')?.disabled).toBe(true);
  expect(button('不，换个快捷键')?.disabled).toBe(false);

  await emitKeys(['RightOption']);
  await emitKeys([]);

  expect(button('是的，继续')?.disabled).toBe(true);

  await emitKeys(binding);
  await emitKeys([]);

  expect(host.textContent).toContain('已识别到这个快捷键');
  expect(button('是的，继续')?.disabled).toBe(false);
  act(() => button('是的，继续')?.click());

  expect(onNext).toHaveBeenCalledTimes(1);
});

it('说明句下另起一行按平台写推荐键：macOS 推荐 Fn 在左下角，Windows 推荐右 Alt 在中部右侧', async () => {
  for (const [platform, line, other] of [
    ['darwin', '我们推荐使用 Fn 键，位于键盘左下角。', '右侧的 Alt 键'],
    ['win32', '我们推荐使用右侧的 Alt 键，位于键盘中部右侧。', 'Fn 键'],
  ] as const) {
    await act(async () => {
      root.render(
        createElement(ShortcutStep, {
          step: stepOf('shortcut'),
          settings: defaultSettingsView(platform, 'zh-CN'),
          platform,
          onBack: () => undefined,
          onNext: () => undefined,
        }),
      );
    });
    const recommendation = host.querySelector(
      '[data-testid="onboarding-shortcut-recommendation"]',
    )!;
    expect(recommendation.textContent).toBe(line);
    expect(recommendation.previousElementSibling?.textContent).toBe('点按一下当前快捷键。');
    expect(host.textContent).not.toContain(other);
  }
});

it('演示时重绑口述键只显示当前键，保留演示直到退出页面', async () => {
  const setDemo = window.pressay.onboarding.setShortcutDemoActive;
  for (const key of ['RightOption', 'F19'] as const) {
    await act(async () => {
      root.render(
        createElement(ShortcutStep, {
          step: stepOf('shortcut'),
          settings: { ...settings, device: { ...settings.device, voiceShortcut: [key] } },
          platform: 'darwin',
          onBack: () => undefined,
          onNext: () => undefined,
        }),
      );
    });
    expect(host.textContent).not.toContain('Fn');
    await emitKeys([key]);
    await emitKeys([]);
    expect(button('是的，继续')?.disabled).toBe(false);
  }
  expect(setDemo).toHaveBeenCalledExactlyOnceWith(true);
  act(() => root.render(null));
  expect(setDemo).toHaveBeenLastCalledWith(false);
});

it('两个回答都是有底色的 HeroUI 中号按钮并排在右侧，左侧不再放低强调文字动作', async () => {
  await act(async () => {
    root.render(
      createElement(ShortcutStep, {
        step: stepOf('shortcut'),
        settings,
        platform: 'darwin',
        onBack: () => undefined,
        onNext: () => undefined,
      }),
    );
  });
  const footer = host.querySelector('.onboarding-footer')!;
  // The secondary answer is HeroUI `tertiary` (neutral background), while the primary answer is `primary`. Both use the same default `md` size, and both have a background color.
  const answers = [...footer.querySelectorAll('button')];

  expect(
    answers.map((node) =>
      ['tertiary', 'primary'].find((variant) => node.classList.contains(`button--${variant}`)),
    ),
  ).toEqual(['tertiary', 'primary']);
  for (const answer of answers) {
    expect(answer.classList.contains('button--md')).toBe(true);
    expect(answer.classList.contains('button--lg')).toBe(false);
  }

  expect(footer.querySelector('.button--ghost')).toBeNull();
});

it('正式 Profile 的练习页在成功前只提供「跳过」', async () => {
  await act(async () => {
    root.render(
      createElement(PracticeStep, {
        step: stepOf('practice'),
        stopBinding: settings.device.voiceShortcut,
        binding: settings.device.voiceShortcut,
        keyPressed: false,
        memo: undefined,
        result: null,
        completed: false,
        onResult: () => undefined,
        onComplete: () => undefined,
        onMemoChange: () => undefined,
        onBack: () => undefined,
        onNext: () => undefined,
      }),
    );
  });

  expect(host.querySelector('[data-testid="onboarding-skip-practice"]')?.textContent).toBe('跳过');
  expect(button('继续')).toBeUndefined();
});

it.each(['translation', 'command'] as const)(
  '%s 确认当前自定义绑定，外部改键与禁用使旧确认失效',
  async (mode) => {
    const step = ONBOARDING_STEPS.find((item) => item.key === `${mode}-shortcut`)!;
    const field = mode === 'translation' ? 'translationShortcut' : 'commandShortcut';
    const render = async (binding: string[] | null) =>
      act(async () =>
        root.render(
          createElement(ShortcutStep, {
            step,
            settings: { ...settings, device: { ...settings.device, [field]: binding } },
            platform: 'darwin',
            onBack: () => {},
            onNext: () => {},
          }),
        ),
      );
    await render(['F19']);
    await emitKeys([...settings.device.voiceShortcut]);
    await emitKeys([]);

    expect(button('是的，继续')?.disabled).toBe(true);
    await emitKeys(['F19']);
    await emitKeys([]);

    expect(button('是的，继续')?.disabled).toBe(false);

    await render(['F18']);

    expect(button('是的，继续')?.disabled).toBe(true);
    await emitKeys(['F18']);
    await emitKeys([]);

    expect(button('是的，继续')?.disabled).toBe(false);

    await render(['F19']);

    expect(button('是的，继续')?.disabled).toBe(true);
    await render(null);
    await emitKeys([]);

    expect(button('是的，继续')?.disabled).toBe(true);
    expect(host.textContent).toContain('未配置');
  },
);

it('后台引导不会把其他应用的真实按键当作本页确认', async () => {
  await act(async () =>
    root.render(
      createElement(ShortcutStep, {
        step: stepOf('shortcut'),
        settings,
        platform: 'darwin',
        onBack: () => {},
        onNext: () => {},
      }),
    ),
  );
  vi.mocked(document.hasFocus).mockReturnValue(false);
  await emitKeys([...settings.device.voiceShortcut]);
  await emitKeys([]);

  expect(button('是的，继续')?.disabled).toBe(true);
  vi.mocked(document.hasFocus).mockReturnValue(true);
  await emitKeys([...settings.device.voiceShortcut]);
  await emitKeys([]);

  expect(button('是的，继续')?.disabled).toBe(false);
});
