import { LANGUAGE_NAMES, OUTPUT_LANGUAGE_CODES } from '@pressay/contracts';
import { describe, expect, it } from 'vitest';

import { translatePillAt, translatePills, TRANSLATE_PILL_INSET } from './geometry';
import { MAX_TRANSLATION_LANGUAGES, parseKeyboardModel } from './model';
import { translationLanguageName, translationPillLabel } from './translation-language-name';
import { TRANSLATION_LANGUAGE_NAMES } from './translation-language-names.localized';

describe('键盘表面的翻译目标（surface runtime 线格式 `translationLanguages`）', () => {
  it('语言名投影与契约语言目录逐项相等：契约目录是唯一来源', () => {
    expect(Object.keys(TRANSLATION_LANGUAGE_NAMES)).toEqual([...OUTPUT_LANGUAGE_CODES]);
    for (const code of OUTPUT_LANGUAGE_CODES) {
      expect(TRANSLATION_LANGUAGE_NAMES[code]).toBe(
        LANGUAGE_NAMES[code as keyof typeof LANGUAGE_NAMES].native,
      );
    }
  });

  it('语言名只取母语名、不随界面语言翻译（与桌面翻译目标条同）；目录里没有的码回落主语言，再回落码本身', () => {
    expect(translationLanguageName('ja')).toBe('日本語');
    expect(translationLanguageName('en-US')).toBe('English (United States)');
    expect(translationLanguageName('ja-JP')).toBe('日本語');
    expect(translationLanguageName('xx')).toBe('xx');
  });

  it('三块并排时带地区的长名字在地区括号前显式换行、两行内部不再断；一两块时原样一行（DF-334）', () => {
    const nbsp = String.fromCharCode(0x00a0);
    const joiner = String.fromCharCode(0x2060);
    const plain = (label: string) => label.replaceAll(joiner, '').replaceAll(nbsp, ' ');
    // Half-width brackets: Wrap the text before the brackets, and replace the spaces inside the brackets with non-wrapping spaces.
    expect(translationPillLabel('en-US', 3)).toBe(`English\n(United${nbsp}States)`);
    // Full-width brackets: Chinese characters can be separated anywhere, and lines within two lines are connected using a connector.
    const chinese = translationPillLabel('zh-CN', 3);

    expect(plain(chinese)).toBe('简体中文\n（中国大陆）');
    expect(
      chinese
        .split('\n')
        .every((line) => line.split(joiner).every((part) => [...part].length === 1)),
    ).toBe(true);
    // Names without regional parentheses, and a few specific cases: retained as is.
    expect(translationPillLabel('ja', 3)).toBe('日本語');
    expect(translationPillLabel('en-US', 2)).toBe('English (United States)');
    expect(translationPillLabel('zh-CN', 1)).toBe(translationLanguageName('zh-CN'));
  });

  it('翻译录音提示的语言名由 RN 填入，与语言块同一份母语名；原生只带语言码（DF-334）', () => {
    const listening = (translationLanguage?: unknown) =>
      parseKeyboardModel({
        voice: {
          state: 'listening',
          text: '译为 {language} · 再次点击以完成',
          translationLanguage,
        },
      }).voice.text;

    expect(listening('ja-JP')).toBe('译为 日本語 · 再次点击以完成');
    expect(listening('en-US')).toBe('译为 English (United States) · 再次点击以完成');
    // Do not display placeholders when a code error occurs.
    expect(listening()).toBe('译为 · 再次点击以完成');
    // No placeholders, the text is passed as is.
    expect(
      parseKeyboardModel({ voice: { text: '点击说话', translationLanguage: 'ja-JP' } }).voice.text,
    ).toBe('点击说话');
  });

  it('模型宽容读入：缺字段为空，去重、丢坏项并截到三项；choosing 是合法状态', () => {
    expect(parseKeyboardModel({}).translationLanguages).toEqual([]);
    expect(parseKeyboardModel({ translationLanguages: 'en-US' }).translationLanguages).toEqual([]);
    expect(
      parseKeyboardModel({ translationLanguages: ['en-US', 3, '', 'en-US', 'ja', 'de', 'fr-FR'] })
        .translationLanguages,
    ).toEqual(['en-US', 'ja', 'de']);
    expect(MAX_TRANSLATION_LANGUAGES).toBe(3);
    expect(parseKeyboardModel({ voice: { state: 'choosing' } }).voice.state).toBe('choosing');
  });

  it('语言块一行排开成弧：两侧向外倾并下沉，一块或中间那块端平；命中按外接矩形判，块外即取消区', () => {
    expect(translatePills(390, 0)).toEqual([]);
    const [only] = translatePills(390, 1);

    expect(only).toMatchObject({
      left: TRANSLATE_PILL_INSET,
      width: 390 - TRANSLATE_PILL_INSET * 2,
      tiltDeg: 0,
      top: 60,
    });
    const three = translatePills(390, 3);

    expect(three.map((pill) => pill.tiltDeg)).toEqual([-6, 0, 6]);
    expect(three.map((pill) => pill.top)).toEqual([70, 60, 70]);
    expect(three[2]!.left + three[2]!.width).toBeCloseTo(390 - TRANSLATE_PILL_INSET);
    const two = translatePills(390, 2);

    expect(translatePillAt(two, two[1]!.left + 5, two[1]!.top + 5)).toBe(1);
    expect(translatePillAt(two, two[0]!.left + two[0]!.width + 2, two[0]!.top + 5)).toBe(-1);
    expect(translatePillAt(two, 195, 220)).toBe(-1);
  });
});
