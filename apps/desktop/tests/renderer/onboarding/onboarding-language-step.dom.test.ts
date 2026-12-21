// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type {
  DesktopBridge,
  DesktopSettingsPatch,
  DesktopSettingsView,
} from '../../../src/shared/ipc-contract.js';
import { defaultSettingsView } from '../../../src/renderer/shared/settings-view.js';

import { OnboardingApp } from '../../../src/renderer/onboarding/app.js';
import { LanguageStep } from '../../../src/renderer/onboarding/language-step.js';
import {
  advanceOnboarding,
  isStepConfirmed,
  ONBOARDING_START,
  rewindOnboarding,
  type OnboardingProgress,
} from '../../../src/renderer/onboarding/progress.js';
import { ONBOARDING_STEPS, type OnboardingStep } from '../../../src/renderer/onboarding/steps.js';

const languagesIndex = ONBOARDING_STEPS.findIndex((item) => item.kind === 'languages');
const languagesStep = ONBOARDING_STEPS[languagesIndex] as OnboardingStep;

let view: DesktopSettingsView;
let patches: DesktopSettingsPatch[];
let host: HTMLDivElement;
let settingsListeners: ((next: DesktopSettingsView) => void)[];
let signedIn: boolean;

/** The container pushes `index` all the way to the language step; the farthest step reached is synchronized to follow. */
function walkTo(target: number): OnboardingProgress {
  let progress = ONBOARDING_START;
  while (progress.index < target) progress = advanceOnboarding(progress, ONBOARDING_STEPS.length);
  return progress;
}

const chips = (): HTMLButtonElement[] => [
  ...host.querySelectorAll<HTMLButtonElement>('button[data-language-chip]'),
];
const confirmButton = (): HTMLButtonElement =>
  host.querySelector<HTMLButtonElement>('button.button--primary')!;

/** Mount language steps, decide whether to pre-fill recommendations based on current progress of the container. */
async function mount(progress: OnboardingProgress): Promise<() => Promise<void>> {
  const root = createRoot(host);
  await act(async () => {
    root.render(
      createElement(LanguageStep, {
        step: languagesStep,
        settings: view,
        confirmed: isStepConfirmed(progress),
        onBack: () => undefined,
        onNext: () => undefined,
      }),
    );
  });
  return async () => {
    await act(async () => {
      root.unmount();
    });
  };
}

async function click(button: HTMLButtonElement): Promise<void> {
  await act(async () => {
    button.click();
  });
}

/**
 * Main Process Proxy: The view is set by it. Any changes will be broadcast—if the rendering layer closes the window and reopens, only this version will be seen.
 * `settings.update` Implemented in two parts. Patches are recorded by part, making it easy to assert each one individually.
 */
function fakeBridge(): DesktopBridge {
  const noop = (): (() => void) => () => undefined;
  return {
    app: { getPlatform: () => 'darwin' },
    settings: {
      get: () => Promise.resolve(view),
      onChanged: (listener: (next: DesktopSettingsView) => void) => {
        settingsListeners.push(listener);
        return () => {
          settingsListeners = settingsListeners.filter((item) => item !== listener);
        };
      },
      update: (patch: DesktopSettingsPatch) => {
        patches.push(patch);
        view = {
          ...view,
          device: { ...view.device, ...patch.device },
          preferences: { ...view.preferences, ...patch.preferences },
        };
        for (const listener of [...settingsListeners]) listener(view);
        return Promise.resolve(view);
      },
    },
    permissions: {
      get: () =>
        Promise.resolve({ accessibility: true, microphone: 'granted', keyMonitorRunning: true }),
      onChanged: noop,
    },
    auth: {
      getState: () =>
        Promise.resolve({
          user: signedIn ? { id: 'preview-user', email: 'person@example.com' } : null,
          preferences: null,
          signedIn,
          quota: null,
          stats: null,
          entitlement: null,
        }),
      onStateChanged: noop,
      onBrowserFailed: noop,
      startBrowserLogin: () => Promise.resolve({ ok: true }),
      cancelLogin: () => Promise.resolve(),
    },
    speech: { getProviders: async () => null },
    voice: {
      getState: () =>
        Promise.resolve({
          phase: 'idle',
          confirmed: false,
          destination: null,
          runId: null,
          failureKind: null,
        }),
      onStateChanged: noop,
    },
    keyboard: { onKeysChanged: noop },
    capsule: { onCaptureChanged: noop },
    onboarding: {
      getSurveyEnabled: async () => true,
      setShortcutDemoActive: () => undefined,
      setPracticeActive: () => undefined,
      reportPracticeSelection: () => undefined,
      onPracticeResult: noop,
      onPracticeHint: noop,
      onPracticeWrongMode: noop,
    },
    windows: { closeSelf: () => Promise.resolve(), completeOnboarding: () => Promise.resolve() },
  } as unknown as DesktopBridge;
}

beforeEach(() => {
  // React's act environment marker; without it, a warning will be issued every time a render is performed stating "updates are not within act".
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  // The interface language is set to Simplified Chinese. Otherwise, the document will be localized into English, and the button text will no longer be the string in the assertion.
  view = defaultSettingsView('darwin', 'zh-CN');
  patches = [];
  settingsListeners = [];
  signedIn = true;
  host = document.createElement('div');
  document.body.append(host);
  // `window.pressay` Injected by preload, read-only in type; the test dummy can only be defined once.
  Object.defineProperty(window, 'pressay', { configurable: true, value: fakeBridge() });
});

afterEach(() => {
  host.remove();
});

/**
 * It is recommended that the interface for this step be pre-filled, rather than a permanent decision.
 *
 * Previously, the account preference `onboardingCompleted` was used to determine whether it was "never set": it was only set after the entire boot process was completed.
 * The condition remains false throughout the boot process, and "confirmed" only exists within the useState of the step components. As a result, the user deletes all recommendations.
 * Confirm that an empty array is written. Return to the previous step and try again. It is recommended to return to the original state and confirm again. Then select "Complete Automatic Recognition".
 * The criterion has been changed to guide progress: once confirmed, returning still counts as confirmed.
 */
describe('引导语言步骤', () => {
  it('未确认过时预填中英文推荐，删光后确认写入空数组', async () => {
    const progress = walkTo(languagesIndex);

    expect(isStepConfirmed(progress)).toBe(false);

    const unmount = await mount(progress);

    expect(chips()).toHaveLength(2);
    for (const chip of chips()) await click(chip);

    expect(chips()).toHaveLength(0);
    expect(host.textContent).toContain('默认：');
    expect(host.textContent).toContain('English');

    await click(confirmButton());

    expect(patches).toEqual([{ preferences: { spokenLanguages: [] } }]);
    await unmount();
  });

  it('确认过空数组后返回上一步重挂，不再显示也不再写入推荐', async () => {
    let progress = walkTo(languagesIndex);
    const first = await mount(progress);
    for (const chip of chips()) await click(chip);
    await click(confirmButton());

    expect(view.preferences.spokenLanguages).toEqual([]);
    // The "Boot completed" in account preferences is still false—it shouldn't be considered in this judgment.
    expect(view.preferences.onboardingCompleted).toBe(false);

    // Confirm → Next Step → Return: The language step is unmounted upon return, and all states within the component are lost.
    progress = rewindOnboarding(advanceOnboarding(progress, ONBOARDING_STEPS.length));
    await first();

    expect(progress.index).toBe(languagesIndex);
    expect(isStepConfirmed(progress)).toBe(true);

    const second = await mount(progress);

    expect(chips()).toHaveLength(0);

    await click(confirmButton());

    expect(patches).toEqual([
      { preferences: { spokenLanguages: [] } },
      { preferences: { spokenLanguages: [] } },
    ]);
    await second();
  });
});

/** The `data-onboarding-step` of the content container is the current internal step—more stable than searching for pages by text, and not affected by the interface language. */
function shownIndex(): number {
  const current = host.querySelector<HTMLElement>('[data-onboarding-step]')!;
  return ONBOARDING_STEPS.findIndex((step) => step.key === current.dataset['onboardingStep']);
}

/** Open a guide window once: The container reads the progress from the device file by itself. */
async function openOnboardingWindow(): Promise<() => Promise<void>> {
  const root = createRoot(host);
  await act(async () => {
    root.render(createElement(OnboardingApp));
  });
  return async () => {
    await act(async () => {
      root.unmount();
    });
  };
}

/**
 * The guidance progress must pass the guidance window.
 *
 * The bootstrap window is of the get-or-create type, and will be destroyed when closed; it will re-open every time it is started if not fully completed.
 * Progress is only stored in the rendering process memory; exiting midway means returning to the state where "nothing was confirmed": the user is on the language page.
 * Delete the recommended items, confirm writing an empty array, and after re-entering, the recommended items will be replenished. Then, confirm to explicitly select them.
 * "Complete automatic recognition" translated to zh+en. The progress is thus recorded in the device file `device.onboardingStep`.
 */
describe('引导进度跨窗口存活', () => {
  it('已登录且尚无进度时第一页就是隐私与服务商选择：注册在登录窗完成，没有可返回的注册页', async () => {
    // The final survey flag is independent of the first screen.
    window.pressay.onboarding.getSurveyEnabled = () => new Promise<boolean>(() => undefined);
    const close = await openOnboardingWindow();

    expect(shownIndex()).toBe(0);
    expect(host.querySelector('[data-onboarding-step]')?.getAttribute('data-onboarding-step')).toBe(
      'provider',
    );
    expect(host.querySelectorAll('ol [data-stage-key]')).toHaveLength(3);
    expect(host.querySelector('ol [aria-current="step"]')?.getAttribute('data-stage-key')).toBe(
      'setUp',
    );
    expect(host.querySelector('ol button')).toBeNull();
    expect(host.querySelector('[data-testid="onboarding-back"]')).toBeNull();
    expect(host.textContent).not.toContain('person@example.com');
    await close();
  });

  it('权限设置可以返回服务商页，已到达的设备进度不回退', async () => {
    view = { ...view, device: { ...view.device, onboardingStep: 1 } };
    const close = await openOnboardingWindow();
    expect(shownIndex()).toBe(1);
    const back = host.querySelector<HTMLButtonElement>('[data-testid="onboarding-back"]');
    expect(back).not.toBeNull();
    await act(async () => back!.click());
    expect(shownIndex()).toBe(0);
    expect(view.device.onboardingStep).toBe(1);
    await close();
  });

  it('未登录时只显示登录表单兜底，不算步骤，也不按设备进度渲染后续页', async () => {
    signedIn = false;
    view = { ...view, device: { ...view.device, onboardingStep: languagesIndex + 1 } };
    const close = await openOnboardingWindow();

    expect(host.querySelector('[data-onboarding-step]')?.getAttribute('data-onboarding-step')).toBe(
      'sign-in',
    );
    expect(host.querySelector('[data-testid="sign-in-google"]')).not.toBeNull();
    expect(host.querySelector('ol [aria-current="step"]')?.getAttribute('data-stage-key')).toBe(
      'signUp',
    );
    expect(host.querySelector('ol button')).toBeNull();
    expect(host.querySelector('[data-testid="onboarding-practice-field"]')).toBeNull();
    await close();
  });

  it('确认语言步骤后写回设备进度，关窗重开落回原处且不再补推荐', async () => {
    // The last guidance has reached the language page.
    view = { ...view, device: { ...view.device, onboardingStep: languagesIndex } };

    const closeFirst = await openOnboardingWindow();

    expect(shownIndex()).toBe(languagesIndex);
    expect(chips()).toHaveLength(2);

    for (const chip of chips()) await click(chip);
    await click(confirmButton());

    expect(view.preferences.spokenLanguages).toEqual([]);

    // Confirm to proceed to the next step, and the progress will be written back to the device file; the boot process is not complete, and the account preferences are still unfinished.
    expect(shownIndex()).toBe(languagesIndex + 1);
    expect(view.device.onboardingStep).toBe(languagesIndex + 1);
    expect(view.preferences.onboardingCompleted).toBe(false);
    expect(patches.filter((patch) => patch.device)).toEqual([
      { device: { onboardingStep: languagesIndex + 1, onboardingOwnerId: 'preview-user' } },
    ]);

    // Turn off the boot window: The container is destroyed along with all its memory states.
    await closeFirst();

    const closeSecond = await openOnboardingWindow();

    expect(shownIndex()).toBe(languagesIndex + 1);

    // The reopening still stays on the practice page, the stage labels cannot be navigated, and the confirmed empty array is not filled in.
    expect(host.querySelector('ol button')).toBeNull();
    expect(view.preferences.spokenLanguages).toEqual([]);
    expect(patches.filter((patch) => patch.preferences)).toEqual([
      { preferences: { spokenLanguages: [] } },
    ]);
    await closeSecond();
  });

  it('设备进度越界时夹回最后一步，不按不存在的步骤渲染', async () => {
    view = {
      ...view,
      device: { ...view.device, onboardingStep: 99, onboardingOwnerId: 'preview-user' },
    };
    const close = await openOnboardingWindow();

    expect(shownIndex()).toBe(ONBOARDING_STEPS.length - 1);
    await close();
  });

  // Re-register with the original email for a new account: The progress left by other accounts on the device will not be carried over. Start from the first page and record the new ownership as you progress.
  it('别的账户留下的设备进度不沿用；旧版未记归属的中途进度照常续接', async () => {
    view = {
      ...view,
      device: {
        ...view.device,
        onboardingStep: languagesIndex + 1,
        onboardingOwnerId: 'deleted-user',
      },
    };
    const closeOther = await openOnboardingWindow();
    expect(shownIndex()).toBe(0);
    await closeOther();

    view = {
      ...view,
      device: { ...view.device, onboardingStep: languagesIndex, onboardingOwnerId: null },
    };
    const closeLegacy = await openOnboardingWindow();
    expect(shownIndex()).toBe(languagesIndex);
    await closeLegacy();
  });
});

describe('引导翻译目标', () => {
  const index = ONBOARDING_STEPS.findIndex((step) => step.kind === 'translation-settings');
  const preview = () => host.querySelector('h2[lang]')!;
  const next = () => host.querySelector<HTMLButtonElement>('.onboarding-footer .button--primary')!;

  beforeEach(() => {
    view = { ...view, device: { ...view.device, onboardingStep: index } };
  });

  it.each([
    ['zh-CN', 'en-US', '译为 ·'],
    ['zh-TW', 'en-US', '譯為 ·'],
    ['en-US', 'zh-CN', 'Translate to ·'],
  ] as const)(
    '%s 界面无已存目标时预选 %s，点击继续才保存并进入翻译练习',
    async (locale, code, label) => {
      view = { ...view, locale };
      const close = await openOnboardingWindow();
      expect(preview().getAttribute('lang')).toBe(code);
      expect(preview().previousElementSibling?.textContent).toBe(label);
      expect(host.querySelector('[role="row"]')?.getAttribute('data-key')).toBe(code);
      expect(next().disabled).toBe(false);
      expect(patches).toEqual([]);
      await click(next());
      expect(patches[0]).toEqual({ preferences: { translationLanguages: [code] } });
      expect(shownIndex()).toBe(index + 1);
      expect(host.textContent).toContain(label);
      await close();
    },
  );

  it('移除预选后保持空列表，不写入账户且禁止继续', async () => {
    const close = await openOnboardingWindow();
    await click(host.querySelector<HTMLButtonElement>('button[aria-label^="移除 "]')!);
    expect(preview()).toBeNull();
    expect(host.querySelector('[role="row"][data-key]')).toBeNull();
    expect(next().disabled).toBe(true);
    expect(patches).toEqual([]);
    await close();
  });

  it('预选目标保存回执不匹配时留在原页，重新确认成功后进入翻译练习', async () => {
    const close = await openOnboardingWindow();
    const update = window.pressay.settings.update;
    window.pressay.settings.update = async () => view;
    await click(next());
    expect(shownIndex()).toBe(index);
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
    expect(preview().getAttribute('lang')).toBe('en-US');
    window.pressay.settings.update = update;
    await click(next());
    expect(shownIndex()).toBe(index + 1);
    await close();
  });

  it('已有多个目标时设置预览和练习均沿用有效的最近目标且不改写偏好', async () => {
    view = {
      ...view,
      preferences: {
        ...view.preferences,
        translationLanguages: ['ja', 'de'],
        lastTranslationLanguage: 'de',
      },
    };
    const close = await openOnboardingWindow();
    expect(preview().getAttribute('lang')).toBe('de');
    expect(preview().previousElementSibling?.textContent).toBe('默认译为 ·');
    await click(next());
    expect(shownIndex()).toBe(index + 1);
    expect(host.textContent).toContain('默认译为 · Deutsch');
    expect(patches.some((patch) => patch.preferences)).toBe(false);
    await close();
  });
});
