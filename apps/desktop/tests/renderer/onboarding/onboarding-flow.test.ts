import { describe, expect, it } from 'vitest';

import {
  advanceOnboarding,
  isStepConfirmed,
  ONBOARDING_START,
  rewindOnboarding,
  seekOnboarding,
} from '../../../src/renderer/onboarding/progress.js';
import { t } from '../../../src/shared/i18n.js';
import { PRACTICE_EXAMPLES } from '../../../src/renderer/onboarding/practice-examples.js';
import { ONBOARDING_STEPS, STAGES } from '../../../src/renderer/onboarding/steps.js';

/**
 * Structural constraints of the guidance process.
 *
 * This process is the first impression of the product, and it is also the area that is most likely to be quietly damaged in subsequent iterations.
 * Adding a step, missing a step, or writing the table of contents in a shortened way will not cause the build to fail.
 */
describe('引导流程', () => {
  it('pressay-rf-2026-09-15-3 第五版：口述先行，翻译与指令各有独立过渡、键位确认和真实练习', () => {
    expect(ONBOARDING_STEPS.map((step) => step.key)).toEqual([
      'provider',
      'permissions',
      'microphone',
      'languages',
      'dictation-intro',
      'shortcut',
      'practice-fillers',
      'practice-correction',
      'practice-structure',
      'translation-intro',
      'translation-shortcut',
      'translation-settings',
      'practice-translate',
      'command-intro',
      'command-shortcut',
      'practice-rewrite',
      'practice-create',
      'survey-source',
      'survey-role',
      'survey-industry',
    ]);
    expect(
      ONBOARDING_STEPS.filter((step) => step.kind === 'shortcut').map((step) => step.mode),
    ).toEqual(['dictation', 'translation', 'command']);
    for (const mode of ['dictation', 'translation', 'command'] as const) {
      const intro = ONBOARDING_STEPS.find((step) => step.key === `${mode}-intro`)!;
      expect(intro.description).toBe(`modes.${mode}_description`);
      const confirmation = ONBOARDING_STEPS.findIndex(
        (step) => step.key === (mode === 'dictation' ? 'shortcut' : `${mode}-shortcut`),
      );
      expect(ONBOARDING_STEPS.indexOf(intro)).toBe(confirmation - 1);
      for (const step of ONBOARDING_STEPS.filter((item) => item.exercise && item.mode === mode))
        expect(step.title).toBe(`modes.${mode}`);
    }
  });

  it('每个体验页有模式标题和简短说明，步骤表不再重复动态操作提示', () => {
    for (const step of ONBOARDING_STEPS.filter(
      (item) => item.kind === 'practice' || item.kind === 'practice-edit',
    )) {
      expect(step.title, `${step.key} 缺模式标题`).toBeTruthy();
      expect(step.description, `${step.key} 缺模式说明`).toBeTruthy();
    }
  });

  it('对用户只呈现账号、设置、体验一下三个阶段；注册在登录窗完成，引导第一步就是设置', () => {
    expect(STAGES.map((stage) => stage.label)).toEqual(['账号', '设置', '体验一下']);
    expect(ONBOARDING_STEPS[0]?.stage).toBe('setUp');
    expect(ONBOARDING_STEPS[0]?.kind).toBe('provider');
    expect(ONBOARDING_STEPS[1]?.kind).toBe('permissions');
    expect(ONBOARDING_STEPS.some((step) => step.stage === 'signUp')).toBe(false);
  });

  it('阶段只能向前推进，不能来回跳', () => {
    const order = STAGES.map((stage) => stage.key);
    let seen = 0;
    for (const step of ONBOARDING_STEPS) {
      const position = order.indexOf(step.stage);
      expect(position, `${step.key} 的阶段回退了`).toBeGreaterThanOrEqual(seen);
      seen = position;
    }
  });

  it('权限、麦克风与快捷键测试排在真实体验之前', () => {
    const firstPractice = ONBOARDING_STEPS.findIndex((step) => step.kind === 'practice');

    expect(firstPractice, '真实体验步骤缺失').toBeGreaterThanOrEqual(0);
    for (const kind of ['permissions', 'microphone', 'shortcut'] as const) {
      const index = ONBOARDING_STEPS.findIndex((step) => step.kind === kind);
      expect(index, `${kind} 步骤缺失`).toBeGreaterThanOrEqual(0);
      expect(index, `${kind} 应该排在体验之前`).toBeLessThan(firstPractice);
    }
  });

  it('步骤 key 唯一', () => {
    const keys = ONBOARDING_STEPS.map((step) => step.key);

    expect(new Set(keys).size).toBe(keys.length);
  });

  it('问卷排在六次练习之后、不打断激活；没有独立套餐页或结束页，最后一页就是行业问卷', () => {
    const serialized = JSON.stringify(ONBOARDING_STEPS);
    const lastPractice = ONBOARDING_STEPS.map((step) => Boolean(step.exercise)).lastIndexOf(true);

    expect(ONBOARDING_STEPS.findIndex((step) => step.kind === 'survey')).toBe(lastPractice + 1);
    expect(serialized).not.toContain('pricing');
    expect(serialized).not.toContain('"done"');
    expect(ONBOARDING_STEPS.at(-1)?.key).toBe('survey-industry');
    expect(ONBOARDING_STEPS.at(-1)?.description).toBeUndefined();
  });
});

/**
 * Bootstrap progress. The step components will unmount when returning to the previous step, so the statement "This step has been confirmed" can only be remembered by the container:
 * Once it is rolled back together with the return, the language steps will reapply the recommendations that the user deleted.
 */
describe('引导进度', () => {
  it('返回上一步只移动浏览位置，已确认过的步骤仍然算已确认', () => {
    const languages = ONBOARDING_STEPS.findIndex((step) => step.kind === 'languages');
    let progress = ONBOARDING_START;
    while (progress.index < languages)
      progress = advanceOnboarding(progress, ONBOARDING_STEPS.length);

    expect(isStepConfirmed(progress)).toBe(false);

    progress = rewindOnboarding(advanceOnboarding(progress, ONBOARDING_STEPS.length));

    expect(progress.index).toBe(languages);
    expect(isStepConfirmed(progress)).toBe(true);

    // Back to earlier steps, which are also confirmed.
    expect(isStepConfirmed(rewindOnboarding(progress))).toBe(true);
  });

  it('返回只能回到到过的步骤，且不改变进度', () => {
    let progress = ONBOARDING_START;
    for (let round = 0; round < 3; round += 1)
      progress = advanceOnboarding(progress, ONBOARDING_STEPS.length);

    expect(progress).toEqual({ index: 3, reached: 3 });

    expect(seekOnboarding(progress, 1)).toEqual({ index: 1, reached: 3 });
    // Steps not taken cannot be skipped: jump back to the farthest step taken.
    expect(seekOnboarding(progress, 7)).toEqual({ index: 3, reached: 3 });
    expect(seekOnboarding(progress, -2)).toEqual({ index: 0, reached: 3 });
    // Jump back and then forward, the progress is still calculated from the farthest point, without going back.
    expect(advanceOnboarding(seekOnboarding(progress, 1), ONBOARDING_STEPS.length)).toEqual({
      index: 2,
      reached: 3,
    });
  });

  it('最后一步不再前进，进度也不会越过步骤表', () => {
    let progress = ONBOARDING_START;
    for (let round = 0; round < ONBOARDING_STEPS.length + 3; round += 1) {
      progress = advanceOnboarding(progress, ONBOARDING_STEPS.length);
    }

    expect(progress).toEqual({
      index: ONBOARDING_STEPS.length - 1,
      reached: ONBOARDING_STEPS.length - 1,
    });
    expect(rewindOnboarding(ONBOARDING_START)).toEqual(ONBOARDING_START);
  });
});

it('pressay-rf-2026-09-15-3 六例均有三语素材，翻译只说正文，指令覆盖创作与改写', () => {
  expect(PRACTICE_EXAMPLES.map((example) => example.id)).toEqual([
    'fillers',
    'correction',
    'structure',
    'translate',
    'rewrite',
    'create',
  ]);
  expect(
    PRACTICE_EXAMPLES.filter((example) => example.mode === 'dictation').map(
      (example) => example.app,
    ),
  ).toEqual(['Slack', 'Gmail', 'Apple Notes']);
  expect(
    PRACTICE_EXAMPLES.filter((example) => example.mode === 'translation').map(
      (example) => example.app,
    ),
  ).toEqual(['WhatsApp']);
  expect(
    PRACTICE_EXAMPLES.filter((example) => example.mode === 'command').map(
      (example) => example.scene,
    ),
  ).toEqual(['post', 'email']);
  for (const locale of ['en-US', 'zh-CN', 'zh-TW'] as const) {
    expect(
      new Set(PRACTICE_EXAMPLES.map((example) => t(locale, `onboarding.${example.id}_prompt`)))
        .size,
    ).toBe(6);
    for (const mode of ['dictation', 'translation', 'command'] as const)
      expect(t(locale, `modes.${mode}_description`).length).toBeGreaterThan(10);
    expect(t(locale, 'onboarding.translate_prompt')).toBe(t(locale, 'onboarding.translate_sample'));
  }
});
