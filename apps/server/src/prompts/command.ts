import { readFileSync } from 'node:fs';
import type { LlmMessage } from '@deepflywheel/llm';
import type { CommandRequestBody, DisplayLocale, VocabularyTerm } from '@pressay/contracts';
import { renderSections, vocabularyLine } from './render.js';

const commandPromptText = readFileSync(new URL('./command.md', import.meta.url), 'utf8').trimEnd();
const vocabularyPlaceholder = '\n\n{{vocabulary}}';
const cachePrefixLength = commandPromptText.indexOf(vocabularyPlaceholder);

const defaultChineseScript: Partial<Record<DisplayLocale, string>> = {
  'zh-CN': '独立起草中文正文且用户未指定简繁时，全文用简体中文成稿，即使选区或指令是繁体。',
  'zh-TW': '獨立起草中文正文且使用者未指定簡繁時，全文用繁體中文成稿，即使選區或指令是簡體。',
};

interface WritingPromptInput {
  readonly context?: CommandRequestBody['context'];
  readonly displayLocale?: DisplayLocale | undefined;
  readonly text: string;
  readonly instruction: string;
  readonly vocabulary: readonly VocabularyTerm[];
}

export function buildHttpWritingPrompt(input: WritingPromptInput): readonly LlmMessage[] {
  const vocabulary = vocabularyLine(input.vocabulary);
  const locale = input.displayLocale ? `界面语言（displayLocale）：${input.displayLocale}` : null;
  const script = input.displayLocale ? defaultChineseScript[input.displayLocale] : undefined;
  const settings = [vocabulary, locale, script].filter(Boolean).join('\n\n');
  const system = commandPromptText.replace(vocabularyPlaceholder, () =>
    settings ? `\n\n${settings}` : '',
  );
  return [
    { role: 'system', content: system, cachePrefixLength },
    {
      role: 'user',
      content: renderSections([
        { title: '指令', body: input.instruction, literal: true },
        { title: '光标前文', body: input.context?.before ?? null, literal: true },
        { title: '选中文字', body: input.text, literal: true },
        { title: '光标后文', body: input.context?.after ?? null, literal: true },
      ]),
    },
  ];
}
