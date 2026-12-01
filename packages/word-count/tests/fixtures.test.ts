import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { countWords } from '@pressay/word-count';

interface CountCase {
  name: string;
  text: string;
  expected: number;
}

const fixture = JSON.parse(
  readFileSync(new URL('../fixtures/cases.json', import.meta.url), 'utf8'),
) as { countWords: CountCase[] };

describe('共享夹具验证总字数', () => {
  for (const c of fixture.countWords) {
    it(c.name, () => {
      expect(countWords(c.text)).toBe(c.expected);
    });
  }
});

describe('不变量', () => {
  it('NFC 与 NFD 输入结果相等', () => {
    for (const c of fixture.countWords) {
      expect(countWords(c.text.normalize('NFD'))).toBe(countWords(c.text.normalize('NFC')));
    }
  });
});
