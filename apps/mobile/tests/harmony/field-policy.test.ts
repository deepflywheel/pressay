import { describe, expect, it } from 'vitest';

import { initialShift } from '../../harmony/entry/src/main/ets/ime/FieldPolicy';

// Stand-ins for the SDK's inputMethodEngine pattern constants (the real values come from the device).
const PATTERN_NULL = -1;
const PATTERN_TEXT = 0;
const PATTERN_EMAIL = 5;
const PATTERN_PASSWORD = 7;
const LOWERCASE = new Set([PATTERN_EMAIL, PATTERN_PASSWORD]);

function shift(
  inputPattern: number,
  overrides: { qwerty?: boolean; queryReturnKey?: boolean } = {},
) {
  return initialShift({
    qwerty: overrides.qwerty ?? true,
    queryReturnKey: overrides.queryReturnKey ?? false,
    inputPattern,
    lowercasePatterns: LOWERCASE,
  });
}

describe('HarmonyOS keyboard initial capitalization', () => {
  it('starts shifted in plain text, NULL and unknown fields', () => {
    expect(shift(PATTERN_TEXT)).toBe('shifted');
    // System Notes reports its body as PATTERN_NULL; a newer SDK may report a pattern this build does not know.
    expect(shift(PATTERN_NULL)).toBe('shifted');
    expect(shift(42)).toBe('shifted');
  });

  it('starts lowercase in address, secret and query fields and on non-QWERTY layouts', () => {
    expect(shift(PATTERN_EMAIL)).toBe('off');
    expect(shift(PATTERN_PASSWORD)).toBe('off');
    expect(shift(PATTERN_TEXT, { queryReturnKey: true })).toBe('off');
    expect(shift(PATTERN_NULL, { queryReturnKey: true })).toBe('off');
    expect(shift(PATTERN_TEXT, { qwerty: false })).toBe('off');
  });
});
