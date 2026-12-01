import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  normalizeDisplayLocaleOrDefault,
  DEFAULT_HISTORY_RETENTION,
  DEFAULT_MY_PREFERENCES,
  HISTORY_RETENTION_OPTIONS,
} from './auth-session.js';

it('历史保留选项从长到短，未设置默认永远', () => {
  expect(HISTORY_RETENTION_OPTIONS).toEqual(['forever', '30d', '7d', '1d', 'none']);
  expect(DEFAULT_HISTORY_RETENTION).toBe('forever');
  expect(DEFAULT_MY_PREFERENCES.historyRetention).toBe('forever');
});

describe('normalizeDisplayLocaleOrDefault', () => {
  it('已知取值原样返回', () => {
    expect(normalizeDisplayLocaleOrDefault('en-US')).toBe('en-US');
    expect(normalizeDisplayLocaleOrDefault('zh-CN')).toBe('zh-CN');
  });

  it('英语的其它变体归并到 en-US', () => {
    expect(normalizeDisplayLocaleOrDefault('en')).toBe('en-US');
    expect(normalizeDisplayLocaleOrDefault('en-GB')).toBe('en-US');
  });

  it('繁体中文地区归并到 zh-TW', () => {
    expect(normalizeDisplayLocaleOrDefault('zh-Hant')).toBe('zh-TW');
    expect(normalizeDisplayLocaleOrDefault('zh-HK')).toBe('zh-TW');
    expect(normalizeDisplayLocaleOrDefault('zh-MO')).toBe('zh-TW');
  });

  it('其它中文地区归并到 zh-CN', () => {
    expect(normalizeDisplayLocaleOrDefault('zh')).toBe('zh-CN');
    expect(normalizeDisplayLocaleOrDefault('zh-SG')).toBe('zh-CN');
  });

  it('未知取值与非字符串回落到英语', () => {
    expect(normalizeDisplayLocaleOrDefault('fr-FR')).toBe('en-US');
    expect(normalizeDisplayLocaleOrDefault(undefined)).toBe('en-US');
    expect(normalizeDisplayLocaleOrDefault(42)).toBe('en-US');
  });

  /*
   * Prefix matching crossing sub-tag boundaries can lead to two types of errors, both of which actually exist in the system locale:
   * `zha` (Zhuang language) is translated into Chinese by `startsWith('zh')`; the subtitle `zh-Hant-HK` is placed in the middle.
   * Any rule starting with `zh-hant`/`zh-hk` does not match, so traditional Chinese users switched to the simplified interface.
   */
  it('按子标签判定，不做前缀匹配', () => {
    expect(normalizeDisplayLocaleOrDefault('zha')).toBe('en-US');
    expect(normalizeDisplayLocaleOrDefault('zh-Hant-HK')).toBe('zh-TW');
    expect(normalizeDisplayLocaleOrDefault('zh_TW')).toBe('zh-TW');
    expect(normalizeDisplayLocaleOrDefault('english')).toBe('en-US');
  });

  it('文字子标签优先于地区：香港用简体就是简体', () => {
    expect(normalizeDisplayLocaleOrDefault('zh-Hans-HK')).toBe('zh-CN');
    expect(normalizeDisplayLocaleOrDefault('zh-Hans')).toBe('zh-CN');
  });

  it('汉语族其它主语言按同一套规则归并', () => {
    expect(normalizeDisplayLocaleOrDefault('yue-Hant-HK')).toBe('zh-TW');
    expect(normalizeDisplayLocaleOrDefault('yue')).toBe('zh-CN');
  });
});

/*
 * Normalization is implemented in Contracts, Swift, and Kotlin, each with its own implementation. The consequences of these three migrations are not abstracted:
 * On the same device, the host app and the keyboard extension may display different interface languages, but the user sees the same Pressay.
 * When three parties run the same fixture, if one side is modified without the other two being updated, a red color will appear.
 * The Swift side is executed from apps/mobile/scripts/localization/check-native-localizations.mjs, while the Kotlin side is executed from PressayStoreTest.
 */
describe('三端共享的归一化 fixture', () => {
  const fixture = JSON.parse(
    readFileSync(new URL('../../fixtures/display-locale.json', import.meta.url), 'utf8'),
  ) as { cases: { input: string; expected: string }[] };

  it('契约实现与 fixture 逐条一致', () => {
    const failures = fixture.cases
      .map(({ input, expected }) => ({
        input,
        expected,
        actual: normalizeDisplayLocaleOrDefault(input),
      }))
      .filter(({ expected, actual }) => expected !== actual)
      .map(({ input, expected, actual }) => `"${input}" → ${actual}，应为 ${expected}`);

    expect(failures).toEqual([]);
  });

  it('fixture 覆盖三种结果，不是只测一条路径', () => {
    const outcomes = new Set(fixture.cases.map((item) => item.expected));

    expect([...outcomes].sort()).toEqual(['en-US', 'zh-CN', 'zh-TW']);
  });
});
