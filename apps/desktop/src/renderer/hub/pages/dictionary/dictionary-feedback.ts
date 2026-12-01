import type { DictionaryWordRejection } from '@pressay/contracts';

export const REJECTION_MESSAGE: Record<
  DictionaryWordRejection,
  | 'dictionary.reject_short'
  | 'dictionary.reject_long'
  | 'dictionary.reject_multiline'
  | 'dictionary.reject_symbols'
  | 'dictionary.reject_sentence'
  | 'dictionary.reject_code'
  | 'dictionary.reject_edge'
> = {
  empty: 'dictionary.reject_short',
  'too-short': 'dictionary.reject_short',
  'too-long': 'dictionary.reject_long',
  multiline: 'dictionary.reject_multiline',
  'no-letter': 'dictionary.reject_symbols',
  'digits-only': 'dictionary.reject_symbols',
  'sentence-punctuation': 'dictionary.reject_sentence',
  'code-like': 'dictionary.reject_code',
  'edge-punctuation': 'dictionary.reject_edge',
};
