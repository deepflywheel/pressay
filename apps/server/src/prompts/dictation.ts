// Assembly, Segment Oral Description, and Translation Prompt.

import { readFileSync } from 'node:fs';
import type { LlmMessage } from '@deepflywheel/llm';
import {
  LANGUAGE_NAMES,
  type DictationContext,
  type DisplayLocale,
  type VocabularyTerm,
} from '@pressay/contracts';
import { renderSections, vocabularyLine } from './render.js';

const dictationPromptText = readFileSync(new URL('./dictation.md', import.meta.url), 'utf8');
const languageSettingsPlaceholder = '{{languageSettings}}';
const cachePrefixLength = dictationPromptText.indexOf(`\n\n${languageSettingsPlaceholder}`);

export const FINAL_ASR_CORRECTION =
  '最后一轮，综合所有可用上下文，仅在近音候选明显更符合用户原意时修正 ASR 错词。';

export const DICTATION_VOCABULARY_PAIR_PREFIX = '以下是用户词典中的误听形式及对应词条：';

export function buildDictationPrompt({
  outputLanguage,
  displayLocale,
  vocabulary,
  previous,
  raw,
  finalTail,
  dictationContext,
}: {
  outputLanguage: string;
  displayLocale?: DisplayLocale | undefined;
  vocabulary: readonly VocabularyTerm[];
  previous: string;
  raw: string;
  finalTail: boolean;
  dictationContext?: DictationContext | undefined;
}): readonly LlmMessage[] {
  const vocabularyText = vocabularyLine(vocabulary, DICTATION_VOCABULARY_PAIR_PREFIX);
  const languageSettings = {
    outputLanguage,
    targetLanguage: LANGUAGE_NAMES[outputLanguage as keyof typeof LANGUAGE_NAMES]?.native,
    displayLocale,
  };
  const system = dictationPromptText
    .replace(languageSettingsPlaceholder, () => JSON.stringify(languageSettings))
    .replace('\n\n{{vocabulary}}', () => (vocabularyText ? `\n\n${vocabularyText}` : ''));
  return [
    {
      role: 'system',
      content: finalTail ? `${system.trimEnd()}\n\n${FINAL_ASR_CORRECTION}\n` : system,
      cachePrefixLength,
    },
    ...(dictationContext
      ? [
          {
            role: 'user' as const,
            content: renderSections([
              {
                title: 'DICTATION_CONTEXT',
                body: JSON.stringify(dictationContext),
                literal: true,
              },
            ]),
          },
        ]
      : []),
    { role: 'user', content: JSON.stringify({ formattedPrefix: previous }) },
    {
      role: 'user',
      content: JSON.stringify({
        scope: finalTail ? 'final' : 'continuing',
        raw,
      }),
    },
  ];
}
