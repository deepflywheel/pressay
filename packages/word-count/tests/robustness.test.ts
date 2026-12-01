import { describe, expect, it, vi } from 'vitest';

import { countWords } from '@pressay/word-count';

/** Pseudorandom but reproducible junk input: various scripts, punctuation, isolated proxy items, and a mix of control characters. */
function garbage(seed: number, length: number): string {
  const pool = [
    'a',
    'Z',
    '3',
    ' ',
    '\n',
    '\u200B',
    '\u00A0',
    '，',
    '。',
    '、',
    '!',
    '-',
    '.',
    '/',
    '@',
    '中',
    '文',
    '々',
    'ー',
    'あ',
    'ア',
    'ﾃ',
    '한',
    '글',
    'ก',
    'ไ',
    '่',
    'ລ',
    'ក',
    'မ',
    'ས',
    '་',
    '𠀀',
    '👍',
    '́',
    '\u200D',
    'é',
    'Ü',
    '١',
    'ㄅ',
    'Ａ',
    '３',
    '…',
    '—',
    '\uD83D',
    '\u0000',
  ];
  let state = seed >>> 0;
  let out = '';
  for (let i = 0; i < length; i += 1) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    out += pool[state % pool.length];
  }
  return out;
}

describe('健壮性', () => {
  it('可分词环境下，伪随机混排文本的计数为非负整数', () => {
    for (let seed = 1; seed <= 300; seed += 1) {
      const text = garbage(seed, 1 + (seed % 80));
      const n = countWords(text);
      expect(Number.isInteger(n)).toBe(true);
      expect(n).toBeGreaterThanOrEqual(0);
    }
  });

  it('孤立代理项与控制字符不计', () => {
    expect(countWords('\uD83D')).toBe(0);
    expect(countWords('\u0000\u0001')).toBe(0);
    expect(countWords('\uD83D a')).toBe(1);
  });
});

describe('词典分词运行时', () => {
  it('缺少 Intl.Segmenter 时，英文、汉字和泰文仍按包内规则计量', async () => {
    vi.resetModules();
    const intlWithoutSegmenter = Object.create(Intl, { Segmenter: { value: undefined } });
    vi.stubGlobal('Intl', intlWithoutSegmenter);

    try {
      const { countWords } = await import('@pressay/word-count');
      expect(countWords('hello world')).toBe(2);
      expect(countWords('你好')).toBe(2);
      expect(countWords('ภาษาไทย')).toBe(2);
      expect(countWords('中文ภาษาไทย')).toBe(4);
    } finally {
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });
});
