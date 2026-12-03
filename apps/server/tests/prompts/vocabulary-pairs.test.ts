import type { VocabularyTerm } from '@pressay/contracts';
import { describe, expect, it } from 'vitest';

import { buildDictationPrompt } from '../../src/prompts/index.js';
import baselines from './fixtures/prompt-baselines.json' with { type: 'json' };

/**
 * The dictionary has only one form: `{ word, heardAs }`. For entries with incorrect pronunciations, it is stated that "when pronounced as X, it should be written as Y".
 * No lexical segments present—segmentation is determined by whether heardAs is empty. The caller no longer provides two lists.
 *
 * Both pieces put vocabulary entries inside literal fences. The entries are user text and belong on a separate line from the preceding instruction.
 */
const {
  rendering: { literalOpen, literalClose, bodySeparator },
  vocabulary: format,
} = baselines.shared;

function systemPrompt(vocabulary: readonly VocabularyTerm[]): string {
  const system = buildDictationPrompt({
    outputLanguage: 'auto',
    vocabulary,
    previous: '',
    raw: '',
    finalTail: false,
  }).find((message) => message.role === 'system');
  if (!system) throw new Error('口述提示词缺少 system 消息');
  return system.content;
}

/** Extract the content within the fence block after a certain prefix. */
function fencedAfter(line: string, prefix: string): string {
  const start = line.indexOf(`${prefix}${bodySeparator}${literalOpen}${bodySeparator}`);
  if (start === -1) return '';
  const from =
    start + prefix.length + bodySeparator.length + literalOpen.length + bodySeparator.length;
  const end = line.indexOf(`${bodySeparator}${literalClose}`, from);
  return line.slice(from, end === -1 ? undefined : end);
}
describe('词汇表段', () => {
  it('没有词条时不产生段落', () => {
    const system = systemPrompt([]);

    expect(system).not.toContain(format.prefix);
    expect(system).not.toContain(format.dictationPairPrefix);
  });

  it('全部词条都没有误听形时只产生裸词行', () => {
    const system = systemPrompt([
      { word: '飞轮', heardAs: [] },
      { word: 'Pressay', heardAs: [] },
    ]);

    expect(system).toContain(
      `${format.prefix}${bodySeparator}${literalOpen}${bodySeparator}飞轮${format.separator}Pressay${bodySeparator}${literalClose}`,
    );
    expect(system).not.toContain(format.dictationPairPrefix);
  });

  it('误听形式和对应词条作为候选下发', () => {
    const line = systemPrompt([{ word: '飞轮', heardAs: ['非轮', '飞伦'] }]);

    expect(line).toContain(format.dictationPairPrefix);
    expect(line).toContain(`非轮${format.pairHeardSeparator}飞伦`);
    expect(line).toContain(`${format.pairArrow}飞轮`);
  });

  it('同一个词不会既出现在裸词行又出现在成对行', () => {
    const line = systemPrompt([
      { word: '飞轮', heardAs: ['非轮'] },
      { word: 'Pressay', heardAs: [] },
    ]);
    const plain = fencedAfter(line, format.prefix);

    expect(plain).toContain('Pressay');
    expect(plain).not.toContain('飞轮');
  });

  it('误听形为空的词条退回裸词，不产生空箭头', () => {
    const line = systemPrompt([{ word: '飞轮', heardAs: [] }]);

    expect(fencedAfter(line, format.prefix)).toBe('飞轮');
    expect(line).not.toContain(format.pairArrow);
  });
});
