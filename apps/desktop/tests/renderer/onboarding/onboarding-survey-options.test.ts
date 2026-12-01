import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  ONBOARDING_SURVEY_INDUSTRY_SCHEMA,
  ONBOARDING_SURVEY_ROLE_SCHEMA,
  ONBOARDING_SURVEY_SOURCE_SCHEMA,
  type OnboardingSurveyQuestion,
} from '@pressay/contracts';
import { describe, expect, it } from 'vitest';

import { t } from '../../../src/shared/i18n.js';
import { SurveyChoiceIcon } from '../../../src/renderer/onboarding/survey-icons.js';
import {
  SURVEY_ORDER,
  shuffleSurveyChoices,
  shuffledSurveyOrders,
  surveyChoices,
  surveyLabelKey,
  type AnySurveyChoice,
} from '../../../src/renderer/onboarding/survey-options.js';

/** Data surface of questionnaire options. */

const QUESTIONS = [
  'source',
  'role',
  'industry',
] as const satisfies readonly OnboardingSurveyQuestion[];
const CONTRACT = {
  source: ONBOARDING_SURVEY_SOURCE_SCHEMA.options,
  role: ONBOARDING_SURVEY_ROLE_SCHEMA.options,
  industry: ONBOARDING_SURVEY_INDUSTRY_SCHEMA.options,
};

describe('问卷选项', () => {
  it('每题的选项全集恰好等于契约取值，「其他」在末位', () => {
    for (const question of QUESTIONS) {
      expect([...SURVEY_ORDER[question]].sort()).toEqual([...CONTRACT[question]].sort());
      expect(SURVEY_ORDER[question].at(-1)).toBe('other');
    }
  });

  it('两套渠道并起来覆盖契约全集，共有六项', () => {
    const mainland = surveyChoices('source', 'zh-CN');
    const international = surveyChoices('source', 'en-US');

    expect(surveyChoices('source', 'zh-TW')).toEqual(international);
    expect(new Set([...mainland, ...international])).toEqual(new Set(CONTRACT.source));
    expect(
      mainland.filter((item) => international.includes(item) && item !== 'other').sort(),
    ).toEqual([
      'ai_tools',
      'friend_colleague',
      'newsletter_blog_podcast',
      'search_engine',
      'x',
      'youtube',
    ]);
  });

  it('打乱是全集上的一个排列，「其他」固定末位；同一顺序按语言过滤不重洗', () => {
    let seed = 0.37;
    const random = (): number => {
      seed = ((seed * 9301 + 49297) % 233280) / 233280;
      return seed;
    };
    const shuffled = shuffleSurveyChoices(SURVEY_ORDER.role, random);

    expect([...shuffled].sort()).toEqual([...SURVEY_ORDER.role].sort());
    expect(shuffled.at(-1)).toBe('other');

    const orders = shuffledSurveyOrders(random);
    const mainland = surveyChoices('source', 'zh-CN', orders);

    expect(mainland).toEqual(orders.source.filter((item) => mainland.includes(item)));
    expect(mainland.at(-1)).toBe('other');
  });

  it('每个选项三语都有文案与图标', () => {
    for (const question of QUESTIONS) {
      expect(t('zh-CN', `onboarding.survey_${question}_title`)).toMatch(/？$/u);
      for (const choice of SURVEY_ORDER[question] as readonly AnySurveyChoice[]) {
        const key = surveyLabelKey(question, choice as never);
        for (const locale of ['en-US', 'zh-CN', 'zh-TW'] as const) {
          expect(t(locale, key), `${locale} ${key}`).not.toBe(key);
        }
        const icon = renderToStaticMarkup(
          createElement(SurveyChoiceIcon, { question, choice: choice as never }),
        );
        expect(icon, `${question}.${choice} 缺图标`).toMatch(/^<svg/u);
      }
    }
  });

  it('品牌名在三语里保持平台自己的写法', () => {
    for (const brand of [
      'x',
      'youtube',
      'threads',
      'linkedin',
      'instagram',
      'tiktok',
      'facebook',
    ] as const) {
      const key = surveyLabelKey('source', brand);
      expect(new Set([t('en-US', key), t('zh-CN', key), t('zh-TW', key)]).size, brand).toBe(1);
    }

    expect(t('zh-CN', surveyLabelKey('source', 'xiaohongshu'))).toBe('小红书');
    expect(t('en-US', surveyLabelKey('source', 'xiaohongshu'))).toBe('RedNote');
  });
});
