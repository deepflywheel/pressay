import { describe, expect, it } from 'vitest';

import {
  MAX_TRANSLATION_LANGUAGES,
  moveTranslationLanguage,
  normalizeTranslationLanguages,
  onboardingTranslationLanguages,
  recommendedTranslationLanguages,
  translationLanguagesPatch,
} from './translation-languages';

describe('账户常用翻译目标', () => {
  it('去重、丢掉 auto 并截到三项，保留首次出现的顺序', () => {
    expect(normalizeTranslationLanguages(['ja', 'auto', 'en-US', 'ja', 'fr-FR', 'de'])).toEqual([
      'ja',
      'en-US',
      'fr-FR',
    ]);
    expect(MAX_TRANSLATION_LANGUAGES).toBe(3);
  });

  it('列表补丁平时不写上次选择；上次选择被移出新列表时一并改写，避免合并后的补丁被 409 整体拒绝', () => {
    expect(translationLanguagesPatch(['ja', 'en-US'], 'en-US')).toEqual({
      translationLanguages: ['ja', 'en-US'],
    });
    expect(translationLanguagesPatch(['ja', 'en-US'], null)).toEqual({
      translationLanguages: ['ja', 'en-US'],
    });
    expect(translationLanguagesPatch(['ja'], 'en-US')).toEqual({
      translationLanguages: ['ja'],
      lastTranslationLanguage: 'ja',
    });
    expect(translationLanguagesPatch([], 'en-US')).toEqual({
      translationLanguages: [],
      lastTranslationLanguage: null,
    });
  });

  it('引导预填：英语加界面语言对应的中文书写；英文界面只有英语', () => {
    expect(recommendedTranslationLanguages('zh-CN')).toEqual(['en-US', 'zh-CN']);
    expect(recommendedTranslationLanguages('zh-TW')).toEqual(['en-US', 'zh-TW']);
    expect(recommendedTranslationLanguages('en-US')).toEqual(['en-US']);
  });

  it('推荐只是未确认且账户没有保存值时的预填：确认过（含清空）或已有保存值只回显保存值', () => {
    expect(
      onboardingTranslationLanguages({ saved: [], confirmed: false, locale: 'zh-CN' }),
    ).toEqual(['en-US', 'zh-CN']);
    expect(onboardingTranslationLanguages({ saved: [], confirmed: true, locale: 'zh-CN' })).toEqual(
      [],
    );
    expect(
      onboardingTranslationLanguages({ saved: ['ja'], confirmed: false, locale: 'zh-CN' }),
    ).toEqual(['ja']);
  });

  it('排序只挪一项，越界不动', () => {
    expect(moveTranslationLanguage(['a', 'b', 'c'], 0, 2)).toEqual(['b', 'c', 'a']);
    expect(moveTranslationLanguage(['a', 'b', 'c'], 2, 0)).toEqual(['c', 'a', 'b']);
    expect(moveTranslationLanguage(['a', 'b'], 0, 5)).toEqual(['a', 'b']);
  });
});
