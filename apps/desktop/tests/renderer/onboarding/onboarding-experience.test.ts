import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { beforeAll, describe, expect, it } from 'vitest';

import type { OnboardingPracticeResult } from '../../../src/shared/ipc-contract.js';
import { defaultSettingsView } from '../../../src/renderer/shared/settings-view.js';

import { PracticeEditStep } from '../../../src/renderer/onboarding/practice-edit-step.js';
import { PracticeStep } from '../../../src/renderer/onboarding/practice-step.js';
import { IntroStep } from '../../../src/renderer/onboarding/step-pages.js';
import { SignInForm } from '../../../src/renderer/shared/sign-in.js';
import { ONBOARDING_STEPS } from '../../../src/renderer/onboarding/steps.js';

const SAMPLE_MEMO = '会议四点开始。';
const noop = (): void => undefined;
const shortcutProps = {
  stopBinding: defaultSettingsView('darwin').device.voiceShortcut,
  binding: defaultSettingsView('darwin').device.voiceShortcut,
  keyPressed: false,
};

/*
 * The boot page now renders the semantic key returned by the main process in the current interface language.
 * useDesktopLocalization requires a bridge. A read-only stump can be injected into the SSR rendering.
 */
beforeAll(() => {
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      pressay: {
        app: { getPlatform: () => 'darwin' },
        settings: {
          get: () => Promise.resolve(defaultSettingsView('darwin', 'zh-CN')),
          onChanged: () => () => undefined,
        },
      },
    },
  });
});
const practiceStep = ONBOARDING_STEPS.find((step) => step.kind === 'practice')!;
const practiceEditStep = ONBOARDING_STEPS.find((step) => step.kind === 'practice-edit')!;
const result: OnboardingPracticeResult = {
  practiceId: 'practice-page',
  inputMode: 'dictation',
  destination: 'field',
  runId: 'practice',
  mode: 'dictation',
  selection: null,
  transcript: '嗯，明天下午三点，不对，改到四点。',
  refinedText: '明天下午四点。',
  detectedLanguage: 'zh',
  durationMs: 1_600,
};
const edited: OnboardingPracticeResult = {
  practiceId: 'practice-page',
  inputMode: 'command',
  delivery: 'replace',
  destination: 'field',
  runId: 'practice',
  mode: 'command',
  selection: '明天下午四点。',
  transcript: '整理成三点',
  refinedText: '· 时间：明天下午四点',
  detectedLanguage: null,
  durationMs: 1_200,
};

const continuePractice =
  /<button(?=[^>]*data-testid="onboarding-continue-practice")(?=[^>]*class="[^"]*button--primary)(?![^>]*\sdisabled=)[^>]*>Continue<\/button>/u;

describe('pressay-rf-2026-09-15-3 Onboarding 价值体验', () => {
  it('登录页优先展示邮箱并保留第三方登录与同意文案，已登录时回看当前账户', () => {
    const markup = renderToStaticMarkup(createElement(SignInForm));
    for (const method of ['google', 'apple', 'email'])
      expect(markup).toContain(`data-testid="sign-in-${method}"`);

    expect(markup).toContain('Sign in with Google');
    expect(markup).toContain('By continuing, you agree to the');
    expect(markup).not.toContain('type="checkbox"');
    expect(markup).toContain('type="email"');
    expect(markup.indexOf('type="email"')).toBeLessThan(
      markup.indexOf('data-testid="sign-in-google"'),
    );
    const signedIn = renderToStaticMarkup(
      createElement(SignInForm, { account: { email: 'person@example.com' }, onNext: noop }),
    );

    for (const state of [markup, signedIn]) {
      expect(state.match(/data-brand="mark"/gu)).toHaveLength(1);
      expect(state).toMatch(/data-brand="mark"[^>]*class="[^"]*text-foreground/u);
      expect(state).not.toContain('data-brand="wordmark"');
    }
    expect(signedIn).toContain('person@example.com');
    expect(signedIn).toContain('继续设置');
    expect(signedIn).not.toContain('type="email"');
    expect(markup).not.toContain('返回');
  });

  it('真实练习成功后左侧保留预置示例，右侧保留实际整理结果', () => {
    const markup = renderToStaticMarkup(
      createElement(PracticeStep, {
        ...shortcutProps,
        step: practiceStep,
        result,
        completed: true,
        onResult: noop,
        onComplete: noop,
        onMemoChange: noop,
        onNext: noop,
      }),
    );

    expect(markup).not.toContain('练习 1 / 2');
    expect(markup).toContain('明天下午四点。');
    expect(markup).not.toContain('已整理并写入练习框');
    expect(markup).not.toContain('刚才你说的');
    expect(markup).not.toContain(result.transcript);
    expect(markup).toContain('could we move our morning meeting to nine?');
    expect(markup).not.toContain('仅用于练习，不写入其他应用或历史记录');
    expect(markup).toMatch(continuePractice);
    expect(markup).not.toContain('看看长内容');
    expect(markup.match(/data-testid="onboarding-practice-guide"/gu)).toHaveLength(1);
    expect(markup).not.toContain('待命 · 点按开始');
  });

  it.each([
    ['fillers', 'Slack', 'Your reply', 'slack'],
    ['correction', 'Gmail', 'Email draft', 'gmail'],
    ['structure', 'Apple Notes', 'Page content', 'applenotes'],
    ['translate', 'WhatsApp', 'Your reply', 'whatsapp'],
    ['create', 'Gmail', 'Email draft', 'gmail'],
    ['rewrite', 'X (Twitter)', 'Post draft', 'x'],
  ])('案例 %s 只用 App 标题和真实文本框承载内容，字段名称留给读屏', (id, app, label, icon) => {
    const step = ONBOARDING_STEPS.find((item) => item.exercise === id)!;
    const props = {
      ...shortcutProps,
      step,
      result: null,
      completed: false,
      onResult: noop,
      onComplete: noop,
      onMemoChange: noop,
      onNext: noop,
    };
    const markup = renderToStaticMarkup(
      step.kind === 'practice'
        ? createElement(PracticeStep, props)
        : createElement(PracticeEditStep, { ...props, memo: SAMPLE_MEMO }),
    );

    expect(markup).toContain(`>${app}</span>`);
    expect(markup).toContain(`src="./app-icons/${icon}.webp"`);
    expect(markup).toContain('data-testid="practice-app-icon"');
    expect(markup).not.toMatch(/>(Messages|Mail|Notes)<\/span>/);
    expect(markup).toContain(`aria-label="${label}"`);
    expect(markup).not.toContain('practice-scene-context');
    expect(markup).not.toContain('<label');
    expect(markup).not.toContain('placeholder=');
    expect(markup).not.toContain('示例文字');
    expect(markup).not.toContain('>Practice</span>');
    expect(markup).not.toContain('已整理并写入练习框');
    expect(markup).not.toContain('已替换选中文字');
    // Only the Slack message replies include a single message indicating what will be returned this time; the other five examples only have titles and text boxes.
    expect(markup.includes('data-testid="practice-incoming-message"')).toBe(id === 'fillers');
    // The microphone icon is located to the left of the operation sentence: The voice input prompt appears as soon as you enter the voice input page; if you don't release the button before selecting a word on the command page, a word selection prompt will appear.
    expect(markup.includes('data-testid="practice-guide-mic"')).toBe(step.kind === 'practice');
    if (id === 'fillers') expect(markup).toContain('Does the original time still work for you?');
  });

  it('价值句只随真实回执出现：回执前只留位，回执后只说明真实交付', () => {
    const lines = (markup: string): number => markup.match(/<li /gu)?.length ?? 0;
    const dictation = {
      ...shortcutProps,
      step: practiceStep,
      completed: false,
      onResult: noop,
      onComplete: noop,
      onMemoChange: noop,
      onNext: noop,
    };
    const pending = renderToStaticMarkup(
      createElement(PracticeStep, { ...dictation, result: null }),
    );

    expect(pending).toContain('data-testid="onboarding-practice-value"');
    expect(lines(pending)).toBe(0);
    const done = renderToStaticMarkup(createElement(PracticeStep, { ...dictation, result }));

    expect(lines(done)).toBe(1);
    expect(done).toContain('Your dictated text is in the practice field');

    const command = { ...dictation, step: practiceEditStep, memo: SAMPLE_MEMO };
    // If not selected, clicking will obtain a verbal receipt, which does not count as completing the instruction exercise, nor does it display any value statements.
    expect(
      lines(renderToStaticMarkup(createElement(PracticeEditStep, { ...command, result }))),
    ).toBe(0);
    const commandDone = renderToStaticMarkup(
      createElement(PracticeEditStep, { ...command, result: { ...edited, destination: 'notice' } }),
    );

    expect(lines(commandDone)).toBe(2);
    expect(commandDone).toContain('The practice text is unchanged');
    // Rewrite: First provide feedback on actual delivery; open-ended conclusion only appears after the final creative example is successful.
    const rewriteStep = ONBOARDING_STEPS.find((step) => step.exercise === 'rewrite')!;
    const rewriteDone = renderToStaticMarkup(
      createElement(PracticeEditStep, { ...command, step: rewriteStep, result: edited }),
    );

    expect(lines(rewriteDone)).toBe(1);
    expect(rewriteDone).toContain('Your text is in the practice field');
    expect(rewriteDone).not.toContain('Try any command you like');
    expect(rewriteDone).not.toContain('text-2xl');
    const createStep = ONBOARDING_STEPS.find((step) => step.exercise === 'create')!;
    const createProps = { ...dictation, step: createStep };

    expect(
      renderToStaticMarkup(createElement(PracticeStep, { ...createProps, result: null })),
    ).not.toContain('Try any command you like');
    const createDone = renderToStaticMarkup(
      createElement(PracticeStep, {
        ...createProps,
        result: { ...edited, selection: null, delivery: 'insert' },
      }),
    );

    expect(createDone).toContain('Try any command you like');
    expect(createDone).toContain('text-2xl');
    expect(rewriteDone).not.toContain('Tone, emojis, hashtags');
  });

  it('返回口述案例时保留该例的手动编辑内容', () => {
    const markup = renderToStaticMarkup(
      createElement(PracticeStep, {
        ...shortcutProps,
        step: practiceStep,
        memo: '用户补充的内容',
        result,
        completed: false,
        onResult: noop,
        onComplete: noop,
        onMemoChange: noop,
        onNext: noop,
      }),
    );

    expect(markup).toContain('用户补充的内容</textarea>');
  });

  it('指令模式练习使用独立示例句，执行成功前只显示跳过', () => {
    const markup = renderToStaticMarkup(
      createElement(PracticeEditStep, {
        ...shortcutProps,
        step: practiceEditStep,
        memo: SAMPLE_MEMO,
        result: null,
        completed: false,
        onResult: noop,
        onComplete: noop,
        onMemoChange: noop,
        onNext: noop,
      }),
    );

    expect(markup).not.toContain('练习 2 / 2');
    expect(markup).toContain(SAMPLE_MEMO);
    expect(markup).not.toContain('示例文字');
    expect(markup).not.toContain('可以这样说');
    expect(markup).not.toContain(
      'Rewrite this as a confident, engaging X post in English with emojis and hashtags.',
    );
    expect(markup).not.toContain('翻译成英文');
    expect(markup).not.toContain('语气客气一点');
    // Not selected yet: Only the text on the right side will be selected. The second shortcut key will not be taught. Users only need to remember one key.
    expect(markup).not.toContain('⌘A');
    expect(markup).toContain(
      'Select all the text in the box on the right, then read the next step.',
    );
    expect(markup.match(/data-testid="onboarding-practice-guide"/gu)).toHaveLength(1);
    expect(markup).not.toContain('待命 · 点按开始');
    expect(markup).toContain('data-testid="onboarding-skip-practice"');
    expect(markup).not.toContain('data-testid="onboarding-continue-practice"');
  });

  it('改写成功后左侧保留预置指令，右侧直接显示结果而不增加说明', () => {
    const markup = renderToStaticMarkup(
      createElement(PracticeEditStep, {
        ...shortcutProps,
        step: practiceEditStep,
        memo: '· 时间：明天下午四点',
        result: edited,
        // The container marked this example as completed when the receipt arrived (app.tsx `markPracticeCompleted`).
        completed: true,
        onResult: noop,
        onComplete: noop,
        onMemoChange: noop,
        onNext: noop,
      }),
    );

    expect(markup).toContain('· 时间：明天下午四点</textarea>');
    expect(markup).not.toContain('已替换选中文字');
    expect(markup).not.toContain('查看修改前的文字');
    expect(markup).not.toContain('<details');
    expect(markup).not.toContain('Press ⌘Z to undo.');
    expect(markup).not.toContain(edited.transcript);
    expect(markup).toContain(
      'Rewrite this as a confident, engaging X post in English with emojis and hashtags.',
    );
    expect(markup).not.toContain('刚才你说的');
    expect(markup).not.toContain('可以这样说');
    expect(markup).not.toContain('示例文字');
    expect(markup).toMatch(continuePractice);
  });

  it('两张过渡页的标题分两色：逗号前的引语取 muted，正题取前景色', () => {
    const dictationIntro = ONBOARDING_STEPS.find((step) => step.kind === 'dictation-intro')!;
    const markup = renderToStaticMarkup(
      createElement(IntroStep, { step: dictationIntro, onBack: noop, onNext: noop }),
    );

    expect(markup).toContain('data-testid="onboarding-dictation-intro"');
    expect(markup).toContain(
      '<span data-testid="intro-title-lead" class="text-muted">Now, </span>start voice input',
    );
    expect(markup).toContain('Say it naturally.\nPressay polishes your words.');
    const commandIntro = ONBOARDING_STEPS.find((step) => step.kind === 'command-intro')!;
    const command = renderToStaticMarkup(
      createElement(IntroStep, { step: commandIntro, onBack: noop, onNext: noop }),
    );

    expect(command).toContain('data-testid="onboarding-command-intro"');
    expect(command).toContain(
      '<span data-testid="intro-title-lead" class="text-muted">Next, </span>try Command Mode',
    );
  });
});
