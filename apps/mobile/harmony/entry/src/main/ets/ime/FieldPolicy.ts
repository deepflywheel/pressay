/**
 * Pure keyboard decisions taken from the editor attributes. No `@ohos` imports: the mobile vitest suite loads this
 * file too, so the caller passes the SDK constants in.
 */

/**
 * Initial capitalization (keys.md): a QWERTY layout starts shifted in a field that takes sentences. Fields that
 * take addresses, numbers, codes or secrets start lowercase, and so do fields whose return key is Search / Go
 * (browser address and search boxes report plain text). Everything else is a sentence field, including
 * `PATTERN_NULL` and any pattern this build does not know: system editors such as Notes report those for body
 * text, and Android's default for an unknown field is to capitalize sentences too.
 */
export function initialShift(input: {
  qwerty: boolean;
  inputPattern: number;
  queryReturnKey: boolean;
  lowercasePatterns: ReadonlySet<number>;
}): 'shifted' | 'off' {
  if (!input.qwerty || input.queryReturnKey) return 'off';
  return input.lowercasePatterns.has(input.inputPattern) ? 'off' : 'shifted';
}
