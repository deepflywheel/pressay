import { readFileSync } from 'node:fs';
import type { LlmMessage } from '@deepflywheel/llm';
import type { DisplayLocale, VocabularyTerm } from '@pressay/contracts';
import { renderSections, vocabularyLine } from './render.js';

const commandPromptText = readFileSync(new URL('./command.md', import.meta.url), 'utf8').trimEnd();
const vocabularyPlaceholder = '\n\n{{vocabulary}}';
const cachePrefixLength = commandPromptText.indexOf(vocabularyPlaceholder);

interface WritingPromptInput {
  readonly displayLocale?: DisplayLocale | undefined;
  readonly text: string;
  readonly instruction: string;
  readonly vocabulary: readonly VocabularyTerm[];
}

export function buildHttpWritingPrompt(input: WritingPromptInput): readonly LlmMessage[] {
  const vocabulary = vocabularyLine(input.vocabulary);
  const locale = input.displayLocale ? `界面语言（displayLocale）：${input.displayLocale}` : null;
  const settings = [vocabulary, locale].filter(Boolean).join('\n\n');
  const system = commandPromptText.replace(vocabularyPlaceholder, () =>
    settings ? `\n\n${settings}` : '',
  );
  return [
    { role: 'system', content: system, cachePrefixLength },
    {
      role: 'user',
      content: renderSections([
        { title: '指令', body: input.instruction, literal: true },
        { title: '选中文字', body: input.text, literal: true },
      ]),
    },
  ];
}
