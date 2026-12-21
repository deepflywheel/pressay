// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';

import type { DisplayLocale } from '@pressay/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type {
  DesktopBridge,
  DesktopSettingsPatch,
  DesktopSettingsView,
  OnboardingSurveyReply,
} from '../../../src/shared/ipc-contract.js';
import { defaultSettingsView } from '../../../src/renderer/shared/settings-view.js';

import { OnboardingApp } from '../../../src/renderer/onboarding/app.js';
import { ONBOARDING_STEPS } from '../../../src/renderer/onboarding/steps.js';

/**
 * Guide questionnaire, run in a real guide container:
 * Do not click "Continue" before selection. Clicking "Continue" means submitting this question. The order will remain the same when you return to review.
 */

const sourceIndex = ONBOARDING_STEPS.findIndex((step) => step.key === 'survey-source');

let view: DesktopSettingsView;
let patches: DesktopSettingsPatch[];
let answers: OnboardingSurveyReply[];
let completed: number;
let host: HTMLDivElement;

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
          user: { id: 'survey-user', email: 'person@example.com' },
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
    onboarding: {
      getSurveyEnabled: async () => true,
      setShortcutDemoActive: () => undefined,
      setPracticeActive: () => undefined,
      reportPracticeSelection: () => undefined,
      onPracticeResult: noop,
      onPracticeHint: noop,
      onPracticeWrongMode: noop,
      answerSurvey: (reply: OnboardingSurveyReply) => {
        answers.push(reply);
      },
    },
    windows: {
      closeSelf: () => Promise.resolve(),
      completeOnboarding: () => {
        completed += 1;
        return Promise.resolve();
      },
    },
  } as unknown as DesktopBridge;
}

async function openAtSurvey(locale: DisplayLocale): Promise<() => Promise<void>> {
  view = defaultSettingsView('darwin', locale);
  view = { ...view, device: { ...view.device, onboardingStep: sourceIndex } };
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
// Option is a HeroUI radio button (React Aria Radio): `data-survey-choice` is associated with the radio button label, and the selected state indicates the checked state of the native radio button within the label.
const choices = (): HTMLElement[] => [
  ...host.querySelectorAll<HTMLElement>('[data-survey-choice]'),
];
const choiceIds = (): string[] => choices().map((choice) => choice.dataset['surveyChoice']!);
const choice = (id: string): HTMLElement =>
  host.querySelector<HTMLElement>(`[data-survey-choice="${id}"]`)!;
const checked = (id: string): boolean =>
  choice(id).querySelector<HTMLInputElement>('input[type="radio"]')!.checked;
const continueButton = (): HTMLButtonElement =>
  host.querySelector<HTMLButtonElement>('button.button--primary')!;

async function click(button: HTMLElement): Promise<void> {
  await act(async () => {
    button.click();
  });
}

const otherInput = (): HTMLTextAreaElement | null =>
  host.querySelector<HTMLTextAreaElement>('textarea[data-survey-other-input]');

/** The controlled input field should use a native setter before dispatching the input, so that React recognizes this change. */
async function typeInto(field: HTMLTextAreaElement, value: string): Promise<void> {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
      field,
      value,
    );
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

/** Let the requestAnimationFrame of the input box finish running. */
async function nextFrame(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
  });
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  patches = [];
  answers = [];
  completed = 0;
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  host.remove();
});

describe('引导问卷', () => {
  it('指令两例之后依次问获知渠道、角色与行业，行业就是最后一页', () => {
    const kinds = ONBOARDING_STEPS.map((step) => step.kind);
    const first = kinds.indexOf('survey');

    expect(ONBOARDING_STEPS[first - 1]?.exercise).toBe('create');
    expect(
      ONBOARDING_STEPS.filter((step) => step.kind === 'survey').map((step) => step.survey),
    ).toEqual(['source', 'role', 'industry']);
    expect(kinds.slice(first)).toEqual(['survey', 'survey', 'survey']);
    expect(
      ONBOARDING_STEPS.filter((step) => step.kind === 'survey').every(
        (step) => step.stage === 'tryIt' && !step.description,
      ),
    ).toBe(true);
  });

  it('选中前「继续」不可点；单选，点另一项即改选；「继续」交这一题并前进', async () => {
    const close = await openAtSurvey('zh-CN');

    expect(shownStep()).toBe('survey-source');
    expect(host.textContent).toContain('你是如何得知 Pressay 的？');
    expect(continueButton().disabled).toBe(true);

    await click(choice('xiaohongshu'));

    expect(checked('xiaohongshu')).toBe(true);
    expect(continueButton().disabled).toBe(false);

    await click(choice('wechat'));

    expect(choiceIds().filter(checked)).toEqual(['wechat']);

    // Clicking again on the selected item will not cancel it.
    await click(choice('wechat'));

    expect(checked('wechat')).toBe(true);

    await click(continueButton());

    expect(answers).toEqual([{ question: 'source', answer: 'wechat' }]);
    expect(shownStep()).toBe('survey-role');
    expect(patches.at(-1)).toEqual({
      device: { onboardingStep: sourceIndex + 1, onboardingOwnerId: 'survey-user' },
    });
    await close();
  });

  it('返回重看时顺序不变、选中仍在；行业页的「开始说话」交完最后一题即完成引导', async () => {
    const close = await openAtSurvey('zh-CN');
    const order = choiceIds();
    await click(choice('ai_tools'));
    await click(continueButton());

    await click(choice('writer'));
    await click(host.querySelector<HTMLButtonElement>('[data-testid="onboarding-back"]')!);

    expect(shownStep()).toBe('survey-source');
    expect(choiceIds()).toEqual(order);
    expect(checked('ai_tools')).toBe(true);

    await click(continueButton());

    expect(checked('writer')).toBe(true);
    expect(continueButton().textContent).toBe('继续');

    await click(continueButton());

    expect(shownStep()).toBe('survey-industry');
    expect(continueButton().textContent).toBe('开始说话');
    expect(continueButton().disabled).toBe(true);

    await click(choice('technology'));

    expect(completed).toBe(0);

    await click(continueButton());

    expect(answers).toEqual([
      { question: 'source', answer: 'ai_tools' },
      { question: 'source', answer: 'ai_tools' },
      { question: 'role', answer: 'writer' },
      { question: 'industry', answer: 'technology' },
    ]);
    expect(completed).toBe(1);
    expect(shownStep()).toBe('survey-industry');
    await close();
  });

  it('点「其他」原位变成输入框：没填字不能继续，填了才交，说明随「其他」一起提交', async () => {
    const close = await openAtSurvey('zh-CN');
    await click(choice('other'));
    await nextFrame();
    const field = otherInput()!;

    expect(field).not.toBeNull();
    expect(field.placeholder).toBe('请具体说明');
    expect(document.activeElement).toBe(field);
    expect(checked('other')).toBe(true);
    expect(choice('other').dataset['editing']).toBe('true');
    expect(continueButton().disabled).toBe(true);

    await typeInto(field, '   ');

    expect(continueButton().disabled).toBe(true);

    await typeInto(field, ' 即刻 ');

    expect(continueButton().disabled).toBe(false);

    await click(continueButton());

    expect(answers).toEqual([{ question: 'source', answer: 'other', otherText: '即刻' }]);
    await close();
  });

  it('离开输入框后按钮显示写下的字；改选别项再选回来字还在，只交当前选项', async () => {
    const close = await openAtSurvey('zh-CN');
    await click(choice('other'));
    await nextFrame();
    await typeInto(otherInput()!, '其他');
    await act(async () => {
      otherInput()!.blur();
    });

    expect(otherInput()).toBeNull();
    // User-written text does not appear on the interface. Writing "other" will not result in any other translation.
    const written = choice('other').querySelector<HTMLElement>('[data-user-content]')!;

    expect(written.textContent).toBe('其他');

    await click(choice('wechat'));

    expect(checked('other')).toBe(false);
    expect(choice('other').querySelector('[data-user-content]')?.textContent).toBe('其他');

    await click(continueButton());

    expect(answers).toEqual([{ question: 'source', answer: 'wechat' }]);

    await click(host.querySelector<HTMLButtonElement>('[data-testid="onboarding-back"]')!);
    await click(choice('other'));
    // The filled-in "Others" option only displays text. You need to click again to proceed with the input.
    expect(otherInput()).toBeNull();
    expect(continueButton().disabled).toBe(false);
    await click(choice('other'));
    await nextFrame();

    expect(otherInput()!.value).toBe('其他');
    await close();
  });

  it('自填说明至多 28 个字符，回车不换行', async () => {
    const close = await openAtSurvey('en-US');
    await click(choice('other'));
    await nextFrame();
    const field = otherInput()!;

    expect(field.placeholder).toBe('Please specify');

    await typeInto(field, 'a'.repeat(28));

    expect(field.value).toHaveLength(28);

    await typeInto(field, 'a'.repeat(29));

    expect(otherInput()!.value).toHaveLength(28);

    await typeInto(otherInput()!, 'line one\nline two');

    expect(otherInput()!.value).toBe('line one line two');
    await close();
  });

  it('获知渠道按界面语言分两套，各十二项，「其他」固定末位；英文角色两列', async () => {
    let close = await openAtSurvey('zh-CN');

    expect(choiceIds()).toHaveLength(12);
    expect(choiceIds()).toEqual(
      expect.arrayContaining([
        'xiaohongshu',
        'wechat',
        'douyin',
        'bilibili',
        'zhihu',
        'x',
        'youtube',
      ]),
    );
    expect(choiceIds()).not.toContain('threads');
    expect(choiceIds().at(-1)).toBe('other');
    expect(host.querySelector<HTMLElement>('[role="radiogroup"]')!.style.gridTemplateColumns).toBe(
      'repeat(2, minmax(0, 1fr))',
    );
    await close();

    host.replaceChildren();
    close = await openAtSurvey('en-US');

    expect(choiceIds()).toHaveLength(12);
    expect(choiceIds()).toEqual(
      expect.arrayContaining([
        'threads',
        'linkedin',
        'instagram',
        'tiktok',
        'facebook',
        'x',
        'youtube',
      ]),
    );
    expect(choiceIds()).not.toContain('xiaohongshu');
    expect(choiceIds().at(-1)).toBe('other');

    await click(choice('linkedin'));
    await click(continueButton());

    expect(choiceIds()).toHaveLength(17);
    expect(choiceIds().at(-1)).toBe('other');
    expect(host.querySelector<HTMLElement>('[role="radiogroup"]')!.style.gridTemplateColumns).toBe(
      'repeat(2, minmax(0, 1fr))',
    );
    await close();
  });
  it.each(['zh-CN', 'en-US', 'zh-TW'] as const)(
    '[pressay-rf-2026-09-15-3] %s 角色与行业使用可读列数，答题与完成顺序不变',
    async (locale) => {
      const close = await openAtSurvey(locale);
      await click(choice(choiceIds().find((id) => id !== 'other')!));
      await click(continueButton());

      expect(shownStep()).toBe('survey-role');
      const columns = locale === 'en-US' ? 2 : 3;

      expect(
        host.querySelector<HTMLElement>('[role="radiogroup"]')!.style.gridTemplateColumns,
      ).toBe(`repeat(${columns}, minmax(0, 1fr))`);
      await click(choice(choiceIds().find((id) => id !== 'other')!));
      await click(continueButton());

      expect(shownStep()).toBe('survey-industry');
      expect(
        host.querySelector<HTMLElement>('[role="radiogroup"]')!.style.gridTemplateColumns,
      ).toBe(`repeat(${columns}, minmax(0, 1fr))`);
      await close();
    },
  );
});
