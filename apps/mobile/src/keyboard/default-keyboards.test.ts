import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { KEYBOARD_CATALOG } from '../domain/keyboard-catalog';
import { recommendedTypingKeyboards } from '../domain/onboarding';

/**
 * When full access is not enabled, the iOS keyboard extension derives the default list locally.
 * There is only one derivation rule, implemented once in JS and once in Swift: both sides run the same fixture, with the Swift side replayed by `scripts/verification/test-ios-semantics.mjs`.
 */
const fixtures = JSON.parse(
  readFileSync(path.resolve('src/keyboard/default-keyboards.fixtures.json'), 'utf8'),
) as {
  cases: { locale: string; expected: string[] }[];
};

describe('系统语言对应的默认打字键盘：JS 与 Swift 共用夹具', () => {
  it('JS 的推荐规则逐条等于夹具', () => {
    expect(fixtures.cases.length).toBeGreaterThan(20);
    for (const { locale, expected } of fixtures.cases) {
      expect(recommendedTypingKeyboards(locale), locale).toEqual(expected);
    }
  });

  it('夹具里的 id 都在目录内，且每个多区域语言都覆盖到「按区域」与「按语言取第一个」两条路径', () => {
    const ids = new Set(KEYBOARD_CATALOG.map((item) => item.entry.id));
    for (const { expected } of fixtures.cases)
      for (const id of expected) expect(ids.has(id), id).toBe(true);
    const expectedSets = fixtures.cases.map((item) => item.expected.join(','));
    for (const pair of [
      ['ime:es-ES:qwerty', 'ime:es-MX:qwerty'],
      ['ime:pt-PT:qwerty', 'ime:pt-BR:qwerty'],
      ['ime:fr-FR:azerty', 'ime:fr-CA:qwerty'],
    ]) {
      for (const id of pair)
        expect(
          expectedSets.some((set) => set.endsWith(id)),
          id,
        ).toBe(true);
    }
  });

  it('Swift 由目录 id 还原条目：每个目录 id 恰为 `ime:<locale>:<layout>`', () => {
    for (const { entry } of KEYBOARD_CATALOG) {
      expect(entry.type).toBe('ime');
      if (entry.type === 'ime') expect(entry.id).toBe(`ime:${entry.locale}:${entry.layout}`);
    }
  });
});
