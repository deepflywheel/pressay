import { describe, expect, it } from 'vitest';
import { hasNewDictionaryPreedit } from './dictionary-composition.js';

describe('dictionary preedit fallback', () => {
  it('preserves English apostrophes, unsegmented words and committed Han text', () => {
    expect(hasNewDictionaryPreedit('原文', "O'Connor don’t Pressay liwei 何康")).toBe(false);
  });

  it('ignores existing context but catches a second occurrence in a correction', () => {
    expect(hasNewDictionaryPreedit("xi'an 原文", "xi'an 何康")).toBe(false);
    expect(hasNewDictionaryPreedit("xi'an 原文", "xi'an 改为xi'an")).toBe(true);
  });

  it('handles quoted preedit and multiple syllables', () => {
    expect(hasNewDictionaryPreedit('', "‘he'kang’")).toBe(true);
    expect(hasNewDictionaryPreedit('', "ni'hao'ma")).toBe(true);
  });
});
