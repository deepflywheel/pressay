export function reviewKey(mode: string, quality: string, partial?: boolean): string | null {
  if (!partial) return null;
  if (mode === 'translation') return 'check_translation';
  return quality === 'raw_recovery' ? 'check_raw' : 'check_dictation';
}

export function receiptText(
  copied: boolean,
  review: string | null,
  tr: (key: string) => string,
): string {
  const outcome = tr(copied ? 'copied' : 'copyFailed');
  return review ? tr(review) + '\n' + outcome : outcome;
}
