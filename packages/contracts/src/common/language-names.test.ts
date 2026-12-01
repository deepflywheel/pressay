import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { LANGUAGE_NAMES, OUTPUT_LANGUAGES, searchLanguages } from './languages.js';

describe('[pressay-rf-2026-11-03-5] 目标语言命名与检索', () => {
  it('母语名称不静默回退英文，Tagalog 与代码含义一致', () => {
    expect(LANGUAGE_NAMES.ht.native).toBe('Kreyòl Ayisyen');
    expect(LANGUAGE_NAMES.la.native).toBe('Latina');
    expect(LANGUAGE_NAMES.tl).toEqual({
      native: 'Tagalog',
      'en-US': 'Tagalog',
      'zh-CN': '他加禄语',
      'zh-TW': '他加祿語',
    });
    expect(LANGUAGE_NAMES.ht['zh-TW']).toBe('海地克里奧爾文');
  });

  it('中文明确字形与地区，地区变体统一使用括号', () => {
    expect(LANGUAGE_NAMES['zh-CN'].native).toBe('简体中文（中国大陆）');
    expect(LANGUAGE_NAMES['zh-HK'].native).toBe('繁體中文（香港）');
    expect(LANGUAGE_NAMES['zh-TW'].native).toBe('繁體中文（台灣）');
    for (const language of OUTPUT_LANGUAGES.filter((item) => item.code.includes('-'))) {
      const names = LANGUAGE_NAMES[language.code as keyof typeof LANGUAGE_NAMES];
      for (const name of Object.values(names))
        expect(name, language.code).toMatch(/[（(].+[）)]$/u);
    }
  });

  it.each([
    ['德语', ['de', 'sd']],
    ['德文', ['de', 'sd']],
    [
      '法语',
      OUTPUT_LANGUAGES.filter((item) => item.code.startsWith('fr')).map((item) => item.code),
    ],
    ['简体', ['zh-CN']],
    ['繁體', ['zh-HK', 'zh-TW']],
    ['他加禄', ['tl']],
    ['Tagalog', ['tl']],
    ['Kreyòl', ['ht']],
    ['日本語', ['ja']],
    [' EN-us ', ['en-US']],
    ['zz-no-match', []],
  ])('通过 %s 找到对应目标', (query, expected) => {
    expect(searchLanguages(query, OUTPUT_LANGUAGES).map((item) => item.code)).toEqual(expected);
  });

  it('空搜索保留整个目录与顺序', () => {
    expect(searchLanguages('  ', OUTPUT_LANGUAGES)).toBe(OUTPUT_LANGUAGES);
  });

  it('生成源可重放当前目录，所有母语 locale 均受支持或有明确例外', () => {
    const directory = mkdtempSync(join(tmpdir(), 'pressay-language-names-'));
    try {
      mkdirSync(join(directory, 'scripts'));
      mkdirSync(join(directory, 'src/common'), { recursive: true });
      const generator = join(directory, 'scripts/generate-language-catalog.mjs');
      writeFileSync(
        generator,
        readFileSync(new URL('../../scripts/generate-language-catalog.mjs', import.meta.url)),
      );
      execFileSync(process.execPath, [generator]);

      expect(
        readFileSync(join(directory, 'src/common/language-catalog.generated.ts'), 'utf8'),
      ).toBe(readFileSync(new URL('./language-catalog.generated.ts', import.meta.url), 'utf8'));
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
