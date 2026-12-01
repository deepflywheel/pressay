import { expect, it } from 'vitest';
import {
  DEFAULT_MY_PREFERENCES,
  MY_PREFERENCES_SCHEMA,
  TRANSLATION_LANGUAGES_SCHEMA,
} from './auth-session.js';
import { UPDATE_MY_PREFERENCES_REQUEST_SCHEMA } from '../http/v1/me.contract.js';
it('翻译目标拒绝 auto 和第四项，去重并保留首项顺序，兼容旧地区码', () => {
  expect(TRANSLATION_LANGUAGES_SCHEMA.parse(['ja', 'en', 'en-US'])).toEqual(['ja', 'en-US']);
  for (const languages of [['auto'], ['ja', 'de', 'zh-CN', 'en-US']]) {
    expect(
      UPDATE_MY_PREFERENCES_REQUEST_SCHEMA.safeParse({ body: { translationLanguages: languages } })
        .success,
    ).toBe(false);
  }

  expect(
    UPDATE_MY_PREFERENCES_REQUEST_SCHEMA.safeParse({ body: { translationLanguage: 'ja' } }).success,
  ).toBe(false);
});
it('旧偏好响应缺少翻译字段时按空数组与 null 解析', () => {
  const {
    translationLanguages: _list,
    lastTranslationLanguage: _last,
    ...old
  } = DEFAULT_MY_PREFERENCES;
  const value = MY_PREFERENCES_SCHEMA.parse({ ...old, translationLanguage: 'ja' });

  expect(value).toEqual(DEFAULT_MY_PREFERENCES);
  expect(value).not.toHaveProperty('translationLanguage');
});
it('最近目标可独立 PATCH，拒绝 auto，兼容旧语言地区码', () => {
  expect(
    UPDATE_MY_PREFERENCES_REQUEST_SCHEMA.parse({ body: { lastTranslationLanguage: 'en' } }).body,
  ).toEqual({ lastTranslationLanguage: 'en-US' });
  expect(
    UPDATE_MY_PREFERENCES_REQUEST_SCHEMA.safeParse({ body: { lastTranslationLanguage: 'auto' } })
      .success,
  ).toBe(false);
  expect(
    UPDATE_MY_PREFERENCES_REQUEST_SCHEMA.parse({ body: { lastTranslationLanguage: null } }).body,
  ).toEqual({ lastTranslationLanguage: null });
});
