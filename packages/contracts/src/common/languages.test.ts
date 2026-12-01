import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

import { OUTPUT_LANGUAGE_SCHEMA } from './languages.js';

import {
  findLanguage,
  LANGUAGE_NAMES,
  languageName,
  normalizeSpokenLanguages,
  OUTPUT_LANGUAGES,
  OUTPUT_LANGUAGE_CODES,
  resolveOnboardingSpokenLanguages,
  resolveSpokenLanguages,
  TRANSCRIPTION_LANGUAGES,
} from './languages.js';

describe('语言目录', () => {
  it('[pressay-rf-2026-11-02-2] 运行默认与原生镜像共用夹具，解析不修改保存值', () => {
    const cases = JSON.parse(
      readFileSync(new URL('../../fixtures/spoken-languages.json', import.meta.url), 'utf8'),
    ) as {
      name: string;
      saved: string[];
      effective: string[];
    }[];
    for (const row of cases) {
      const saved = Object.freeze([...row.saved]);
      const actual = resolveSpokenLanguages(saved);
      expect(actual, row.name).toEqual(row.effective);
      actual.push('es');
      expect(saved, row.name).toEqual(row.saved);
      expect(resolveSpokenLanguages(saved), row.name).toEqual(row.effective);
    }
  });
  it('目录里的每个输出语言码都是 OUTPUT_LANGUAGE 的合法取值（含三字母 ISO 639-3，如 haw）', () => {
    for (const code of OUTPUT_LANGUAGE_CODES)
      expect(OUTPUT_LANGUAGE_SCHEMA.safeParse(code).success, code).toBe(true);
  });

  it('识别语言和翻译输出语言是两个独立集合', () => {
    expect(TRANSCRIPTION_LANGUAGES).toHaveLength(18);
    expect(OUTPUT_LANGUAGES).toHaveLength(109);
    expect(OUTPUT_LANGUAGE_CODES).toHaveLength(new Set(OUTPUT_LANGUAGE_CODES).size);
    expect(OUTPUT_LANGUAGE_CODES).toContain('haw');
    expect(TRANSCRIPTION_LANGUAGES.some((language) => language.code === 'haw')).toBe(false);
    expect(TRANSCRIPTION_LANGUAGES.some((language) => language.code === 'ko')).toBe(false);
  });

  it('[pressay-rf-2026-11-03-3] 目标目录只有 109 项，旧目标归并而说话语言不变', () => {
    for (const [legacy, region] of [
      ['en', 'en-US'],
      ['es', 'es-ES'],
      ['fr', 'fr-FR'],
      ['zh', 'zh-CN'],
    ]) {
      expect(OUTPUT_LANGUAGE_CODES).not.toContain(legacy);
      expect(OUTPUT_LANGUAGE_CODES).toContain(region);
      expect(OUTPUT_LANGUAGE_SCHEMA.parse(legacy)).toBe(region);
      expect(TRANSCRIPTION_LANGUAGES.some((language) => language.code === legacy)).toBe(true);
      expect(findLanguage(legacy)?.code).toBe(legacy);
    }
    for (const code of [...OUTPUT_LANGUAGE_CODES, 'auto', 'fr-CH']) {
      expect(OUTPUT_LANGUAGE_SCHEMA.parse(code)).toBe(code);
    }
    for (const code of [null, '', 'english', 'en-US-extra']) {
      expect(OUTPUT_LANGUAGE_SCHEMA.safeParse(code).success).toBe(false);
    }
  });

  it('保留地区变体并为 Hermes 提供确定性的三语显示名', () => {
    expect(findLanguage('zh-TW')?.code).toBe('zh-TW');
    expect(LANGUAGE_NAMES['en-US']['zh-CN']).toContain('英语');
    expect(LANGUAGE_NAMES.ja['zh-TW']).toContain('日');
    expect(LANGUAGE_NAMES.zh['en-US']).toBe('Chinese');
  });

  it('Onboarding 只补一次中英文推荐，用户选择始终在前且去重', () => {
    expect(resolveOnboardingSpokenLanguages([])).toEqual(['zh', 'en']);
    expect(resolveOnboardingSpokenLanguages(['ja'])).toEqual(['ja', 'zh', 'en']);
    expect(resolveOnboardingSpokenLanguages(['zh'])).toEqual(['zh', 'en']);
    expect(resolveOnboardingSpokenLanguages(['ja', 'fr'])).toEqual(['ja', 'fr', 'en']);
    expect(resolveOnboardingSpokenLanguages(['ja', 'fr', 'de'])).toEqual(['ja', 'fr', 'de']);
  });

  it('说话语言规范为已验收交集内的去重主语言码', () => {
    expect(normalizeSpokenLanguages(['ZH-cn', 'en-US', 'en-GB', 'ko', 'ja'])).toEqual([
      'zh',
      'en',
      'ja',
    ]);
  });
});

/*
 * The language name has two origins: TRANSCRIPTION_LANGUAGES comes with a set of handwritten native/english.
 * OUTPUT_LANGUAGES is taken from the generation directory, and the latter in BY_CODE overrides the former.
 * On the same screen, `Français` (handwritten) and `français` (ICU) appear simultaneously.
 */
describe('语言名只有一个来源', () => {
  it('转写目录的名字全部来自生成目录', () => {
    for (const language of TRANSCRIPTION_LANGUAGES) {
      const names = LANGUAGE_NAMES[language.code as keyof typeof LANGUAGE_NAMES];
      expect(names, language.code).toBeDefined();
      expect(language.native).toBe(names.native);
      expect(language.english).toBe(names['en-US']);
    }
  });

  it('同一 code 在转写目录与输出目录里的名字一致', () => {
    const output = new Map(OUTPUT_LANGUAGES.map((language) => [language.code, language]));
    for (const language of TRANSCRIPTION_LANGUAGES) {
      const twin = output.get(language.code);
      if (twin) expect(twin.native, language.code).toBe(language.native);
    }
  });
});

describe('languageName', () => {
  it('按界面语言给名字', () => {
    expect(languageName('en-US', 'fr')).toBe('French');
    expect(languageName('zh-CN', 'fr')).toBe('法语');
    expect(languageName('zh-TW', 'fr')).toBe('法文');
  });

  it('地区变体取不到时回退到主语言', () => {
    expect(languageName('zh-CN', 'fr-CH')).toBe('法语');
  });

  // `auto` is a sentinel for "following spoken language", not a language itself; the contract does not produce user-visible documentation.
  // Each client uses its own locale key for the automatic option (`自动 / Automatic / 自動`).
  it('auto 没有名字', () => {
    expect(languageName('zh-CN', 'auto')).toBeUndefined();
    expect(languageName('en-US', 'auto')).toBeUndefined();
  });
});
