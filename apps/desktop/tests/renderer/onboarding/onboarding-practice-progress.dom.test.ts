// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type {
  DesktopBridge,
  DesktopSettingsPatch,
  DesktopSettingsView,
  OnboardingPracticeResult,
  VoiceRunState,
} from '../../../src/shared/ipc-contract.js';
import { defaultSettingsView } from '../../../src/renderer/shared/settings-view.js';

import { OnboardingApp } from '../../../src/renderer/onboarding/app.js';
import { ONBOARDING_STEPS } from '../../../src/renderer/onboarding/steps.js';

/**
 * The continuation condition of the practice page is executed in the real boot container (onboarding "Real Practice", aligned with Typeless Boot):
 * Both success and skipping are saved at the reached progress. Only the success acknowledgment in this boot process will replace "Skip" with "Continue".
 */

const rewriteIndex = ONBOARDING_STEPS.findIndex((step) => step.exercise === 'rewrite');

let practiceId: string;
let view: DesktopSettingsView;
let patches: DesktopSettingsPatch[];
let completions: number;
let host: HTMLDivElement;
let resultListener: ((result: OnboardingPracticeResult) => void) | null;
let runListener: ((state: VoiceRunState) => void) | null;

function fakeBridge(): DesktopBridge {
  const noop = (): (() => void) => () => undefined;
  return {
    app: { getPlatform: () => 'darwin' },
    settings: {
      get: () => Promise.resolve(view),
      onChanged: noop,
      update: (patch: DesktopSettingsPatch) => {
        patches.push(patch);
        view = { ...view, device: { ...view.device, ...patch.device } };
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
          user: { id: 'practice-user', email: 'person@example.com' },
          preferences: null,
          signedIn: true,
          quota: null,
          stats: null,
          entitlement: null,
        }),
      onStateChanged: noop,
      onGoogleFailed: noop,
    },
    keyboard: { onKeysChanged: noop },
    capsule: { onCaptureChanged: noop },
    voice: {
      getState: () =>
        Promise.resolve({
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
    onboarding: {
      getSurveyEnabled: async () => false,
      setShortcutDemoActive: () => undefined,
      setPracticeActive: (active: boolean, _target: unknown, id: string) => {
        if (active) practiceId = id;
      },
      reportPracticeSelection: () => undefined,
      reportPracticeDelivered: () => undefined,
      onPracticeResult: (listener: (result: OnboardingPracticeResult) => void) => {
        resultListener = listener;
        return () => {
          resultListener = null;
        };
      },
      onPracticeHint: noop,
      onPracticeWrongMode: noop,
    },
    windows: {
      closeSelf: () => Promise.resolve(),
      completeOnboarding: async () => {
        completions++;
      },
    },
  } as unknown as DesktopBridge;
}

async function open(): Promise<() => Promise<void>> {
  Object.defineProperty(window, 'pressay', { configurable: true, value: fakeBridge() });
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

const shownStep = (): string | undefined =>
  host.querySelector<HTMLElement>('[data-onboarding-step]')?.dataset['onboardingStep'];
const practiceAction = (action: 'skip' | 'continue'): HTMLButtonElement | null =>
  host.querySelector<HTMLButtonElement>(`[data-testid="onboarding-${action}-practice"]`);
const backButton = (): HTMLButtonElement =>
  [...host.querySelectorAll<HTMLButtonElement>('button')].find((button) =>
    button.textContent?.includes('返回'),
  )!;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  view = defaultSettingsView('darwin', 'zh-CN');
  view = { ...view, device: { ...view.device, onboardingStep: rewriteIndex } };
  patches = [];
  completions = 0;
  resultListener = null;
  runListener = null;
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  host.remove();
});

describe('练习页的继续条件', () => {
  it('跳过最后一个练习会完成引导，问卷关闭时不显示', async () => {
    view = { ...view, device: { ...view.device, onboardingStep: rewriteIndex + 1 } };
    const close = await open();

    expect(shownStep()).toBe('practice-create');

    await act(async () =>
      host.querySelector<HTMLButtonElement>('[data-testid="onboarding-skip-practice"]')!.click(),
    );

    expect(completions).toBe(1);
    expect(patches).toEqual([]);
    await close();
  });

  it('旧版进度已到问卷时直接完成，无需重做练习', async () => {
    view = { ...view, device: { ...view.device, onboardingStep: rewriteIndex + 3 } };
    const close = await open();

    expect(shownStep()).toBeUndefined();
    expect(completions).toBe(1);
    await close();
  });

  it('拿到指令回执即记为到达下一步并写进设备进度；之后被否决的按键收不回继续', async () => {
    const close = await open();

    expect(shownStep()).toBe(ONBOARDING_STEPS[rewriteIndex]!.key);
    const actionSlot = practiceAction('skip')!.parentElement;

    expect(actionSlot).toBe(backButton().parentElement);
    expect(practiceAction('continue')).toBeNull();

    await act(async () =>
      resultListener!({
        practiceId,
        inputMode: 'command',
        delivery: 'replace',
        destination: 'field',
        runId: 'done',
        mode: 'command',
        selection: '原文',
        transcript: '改得正式一点',
        refinedText: '正式的句子。',
        durationMs: 1_000,
        detectedLanguage: 'zh',
      }),
    );
    expect(patches).toEqual([
      { device: { onboardingStep: rewriteIndex + 1, onboardingOwnerId: 'practice-user' } },
    ]);
    expect(shownStep()).toBe(ONBOARDING_STEPS[rewriteIndex]!.key);
    expect(practiceAction('continue')?.disabled).toBe(false);

    await act(async () =>
      runListener!({
        phase: 'preparing',
        mode: 'dictation',
        confirmed: false,
        runId: 'candidate',
        failureKind: null,
      }),
    );
    await act(async () =>
      runListener!({
        phase: 'idle',
        mode: 'dictation',
        confirmed: false,
        runId: null,
        failureKind: null,
      }),
    );

    expect(practiceAction('continue')?.disabled).toBe(false);
    expect(practiceAction('continue')?.parentElement).toBe(actionSlot);
    expect(practiceAction('skip')).toBeNull();

    await act(async () => practiceAction('continue')!.click());

    expect(shownStep()).toBe('practice-create');

    await act(async () => backButton().click());

    expect(practiceAction('continue')?.disabled).toBe(false);
    await close();
  });

  it('跳过后返回练习仍显示「跳过」', async () => {
    const close = await open();
    await act(async () => practiceAction('skip')!.click());

    expect(shownStep()).toBe('practice-create');

    await act(async () => backButton().click());

    expect(practiceAction('skip')?.disabled).toBe(false);
    expect(practiceAction('continue')).toBeNull();
    await close();
  });

  it('关窗后仍从保存进度恢复，返回练习时只显示跳过', async () => {
    const first = await open();
    await act(async () =>
      resultListener!({
        practiceId,
        inputMode: 'command',
        delivery: 'replace',
        destination: 'field',
        runId: 'done',
        mode: 'command',
        selection: '原文',
        transcript: '改得正式一点',
        refinedText: '正式的句子。',
        durationMs: 1_000,
        detectedLanguage: 'zh',
      }),
    );
    await first();

    const second = await open();

    expect(shownStep()).toBe(ONBOARDING_STEPS[rewriteIndex + 1]!.key);

    await act(async () => backButton().click());

    expect(shownStep()).toBe(ONBOARDING_STEPS[rewriteIndex]!.key);
    expect(practiceAction('continue')).toBeNull();
    expect(practiceAction('skip')?.disabled).toBe(false);
    await second();
  });
});
