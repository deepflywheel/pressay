import { describe, expect, it } from 'vitest';
import { KEYBOARD_CATALOG } from '../domain/keyboard-catalog';
import { CATALOG_LAYOUTS } from './catalog-layouts';
import { lettersKeyFor, rowsFor, type KeySpec, type TypingKeyboard } from './layouts';
import { caseFor } from './shift';

const typingEntries = KEYBOARD_CATALOG.flatMap(({ entry }) =>
  entry.type === 'ime' ? [entry] : [],
);
const typing = (id: string): TypingKeyboard => {
  const entry = typingEntries.find((item) => item.id === id);
  if (!entry) throw new Error(`目录里没有 ${id}`);
  return { id: entry.id, layout: entry.layout };
};
const letters = (row: readonly KeySpec[]) =>
  row
    .filter((key) => key.kind === 'character')
    .map((key) => key.value)
    .join('');
const characterRow = (rows: readonly (readonly KeySpec[])[], index: number) =>
  rows[index].filter((key) => key.kind === 'character').map((key) => key.value);

describe('纯布局键盘的键面数据', () => {
  it('目录里每个纯布局键盘都有键面数据，键面数据也只给目录里的键盘', () => {
    const plain = typingEntries
      .filter((entry) => entry.layout !== 'pinyin-qwerty')
      .map((entry) => entry.id)
      .sort();

    expect(Object.keys(CATALOG_LAYOUTS).sort()).toEqual(plain);
  });

  it('切换条短名：拼音是「拼」，其余是 locale 前两位大写——与两端原生的推导同一规则', () => {
    for (const item of KEYBOARD_CATALOG) {
      if (item.entry.type !== 'ime') continue;
      const expected =
        item.entry.layout === 'pinyin-qwerty' ? '拼' : item.entry.locale.slice(0, 2).toUpperCase();
      expect(item.glyph, item.entry.id).toBe(expected);
    }
  });

  it('字母层逐键对齐 Typeless：芬兰语三个独立元音键、俄语每行十一键、法语 AZERTY、德语 QWERTZ', () => {
    const fi = rowsFor('alpha', typing('ime:fi:qwerty'));

    expect([letters(fi[0]), letters(fi[1]), letters(fi[2])]).toEqual([
      'qwertyuiopå',
      'asdfghjklöä',
      'zxcvbnm',
    ]);
    const ru = rowsFor('alpha', typing('ime:ru-RU:jcuken'));

    expect([letters(ru[0]), letters(ru[1]), letters(ru[2])]).toEqual([
      'йцукенгшщзх',
      'фывапролджэ',
      'ячсмитьбю',
    ]);
    expect(ru[2][0]).toMatchObject({ kind: 'shift', weight: 1 });
    const fr = rowsFor('alpha', typing('ime:fr-FR:azerty'));

    expect([letters(fr[0]), letters(fr[1]), letters(fr[2])]).toEqual([
      'azertyuiop',
      'qsdfghjklm',
      "wxcvbn'",
    ]);
    const de = rowsFor('alpha', typing('ime:de-DE:qwertz'));

    expect(letters(de[0])).toBe('qwertzuiop');
    expect(letters(de[2])).toBe('yxcvbnm');
    // The third line on both sides has empty spaces based on weights (Typeless as is), not the fixed intervals in English.
    expect(de[2].map((key) => [key.kind, key.weight])).toEqual([
      ['shift', 1.5],
      ['spacer', 0.5],
      ...[...'yxcvbnm'].map(() => ['character', 1]),
      ['spacer', 0.5],
      ['backspace', 1.5],
    ]);
    // Fixed interval spacing between adjacent function keys, denoted as edgeGap.
    const en = rowsFor('alpha', typing('ime:en-US:qwerty'));

    expect(en[2][0]).toMatchObject({ kind: 'shift', edgeGap: 'after' });
    expect(en[2][en[2].length - 1]).toMatchObject({ kind: 'backspace', edgeGap: 'before' });
  });

  it('长按字符取自 Typeless：英文弹层首位是原字母，土耳其语 i 长按出无点 ı', () => {
    const en = rowsFor('alpha', typing('ime:en-US:qwerty'));

    expect(en[1].find((key) => key.value === 'a')?.variants?.slice(0, 3)).toEqual(['a', 'à', 'á']);
    const tr = rowsFor('alpha', typing('ime:tr-TR:qwerty'));

    expect(tr[0].find((key) => key.value === 'i')?.variants).toEqual(['ı']);
  });

  it('拼音面沿用现有键面：字母不带长按，数字层是中文标点', () => {
    const pinyin = typing('ime:zh-CN:pinyin-qwerty');

    expect(
      rowsFor('alpha', pinyin)
        .flat()
        .some((key) => key.variants),
    ).toBe(false);
    expect(characterRow(rowsFor('numeric', pinyin), 2)).toEqual(['。', '，', '？', '！', '、']);
    expect(lettersKeyFor(pinyin)).toBeNull();
  });

  it('数字与符号层同一套行，只换货币、回字母键名、第二行尾、标点与长按', () => {
    expect(characterRow(rowsFor('numeric', typing('ime:en-US:qwerty')), 1)).toEqual([
      '-',
      '/',
      ':',
      ';',
      '(',
      ')',
      '$',
      '&',
      '@',
      '"',
    ]);
    expect(characterRow(rowsFor('numeric', typing('ime:de-DE:qwertz')), 1)[6]).toBe('€');
    const ru = typing('ime:ru-RU:jcuken');

    expect(characterRow(rowsFor('numeric', ru), 1)[6]).toBe('₽');
    expect(characterRow(rowsFor('numeric', ru), 2)).toEqual(['.', ',', '?', '!', '’']);
    expect(lettersKeyFor(ru)).toBe('АБВ');
    expect(lettersKeyFor(typing('ime:fr-FR:azerty'))).toBe('ABC');
    expect(characterRow(rowsFor('symbol', typing('ime:es-ES:qwerty')), 1).slice(6)).toEqual([
      '¿',
      '¡',
      '€',
      '·',
    ]);
    const dollar = rowsFor('numeric', typing('ime:en-US:qwerty'))[1].find(
      (key) => key.value === '$',
    );

    expect(dollar?.variants).toEqual(['$', '€', '£', '¥', '₩', '¢', '₹']);
  });

  it('目录外的 id 回落英文键面，不画空面', () => {
    const rows = rowsFor('alpha', { id: 'ime:xx-XX:unknown', layout: 'qwerty' });

    expect(letters(rows[0])).toBe('qwertyuiop');
  });
});

describe('大小写按输入语言', () => {
  it('土耳其语的 i、ı 大写为 İ、I，其余语言照常', () => {
    expect(caseFor('i', 'shifted', 'tr-TR')).toBe('İ');
    expect(caseFor('ı', 'shifted', 'tr-TR')).toBe('I');
    expect(caseFor('i', 'shifted', 'en-US')).toBe('I');
    expect(caseFor('ä', 'locked', 'de-DE')).toBe('Ä');
    expect(caseFor('i', 'off', 'tr-TR')).toBe('i');
  });
});
