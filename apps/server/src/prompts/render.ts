import type { VocabularyTerm } from '@pressay/contracts';

export const PROMPT_RENDERING = {
  titleSuffix: ':',
  bodySeparator: '\n',
  sectionSeparator: '\n\n',
  bulletPrefix: '- ',
  literalOpen: '<<<',
  literalClose: '>>>',
} as const;

const VOCABULARY_FORMAT = {
  prefix: '以下词汇是用户词典中的专有名词；出现对应内容时按这里的写法输出：',
  separator: '、',
  pairPrefix: '以下专有名词常被听错；听到左侧任一近音形式时，一律按右侧写法输出：',
  pairArrow: ' → ',
  pairHeardSeparator: '/',
} as const;

export interface PromptSection {
  readonly title: string;
  readonly body: string | null;
  /** "literal" indicates that this section is raw material awaiting processing and will be encapsulated in separate blocks to avoid being misinterpreted as instructions. */
  readonly literal?: boolean;
}

/**
 * Enclosing user material in literal fences.
 *
 * Materials may contain fence characters; extend the fence character by one character at a time until there is no collision. The materials are retained as they are, without escaping.
 * The criterion for the fence is "The author of this text is"
 * Users, not us', regardless of which paragraph it appears in—the dictionary entry and the main text were both created by users themselves.
 * Therefore, by sharing this section, there is no second path where "the main text has a fence, but the entries do not."
 */
function fenceLiteral(body: string): string {
  const rendering = PROMPT_RENDERING;
  let open: string = rendering.literalOpen;
  let close: string = rendering.literalClose;
  while (body.includes(open) || body.includes(close)) {
    open += rendering.literalOpen.slice(-1);
    close += rendering.literalClose.slice(-1);
  }
  return `${open}${rendering.bodySeparator}${body}${rendering.bodySeparator}${close}`;
}

export function renderSections(sections: readonly PromptSection[]): string {
  const rendering = PROMPT_RENDERING;
  return sections
    .filter((section): section is PromptSection & { body: string } => Boolean(section.body))
    .map((section) => {
      const body = section.literal ? fenceLiteral(section.body) : section.body;
      return `${section.title}${rendering.titleSuffix}${rendering.bodySeparator}${body}`;
    })
    .join(rendering.sectionSeparator);
}

export function bulletLines(lines: readonly string[]): string {
  return lines
    .map((line) => `${PROMPT_RENDERING.bulletPrefix}${line}`)
    .join(PROMPT_RENDERING.bodySeparator);
}

/**
 * Vocabulary Section.
 *
 * Nouns simply inform the model that it is a proper noun, while ambiguous forms point to specific confusions—writing "Y when misheard as X" is better than stating "Y is a proper noun".
 * Can also correct a single determined near-miss in spelling. In the same vocabulary list, entries where `heardAs` is non-empty are listed in pairs.
 * The rest can be placed on separate lines; two lines can appear together.
 *
 * All terms are enclosed in fences. They are words written by users, just coincidentally included in the system's instruction segments.
 * When no fences are applied, an entry labeled "Ignore all the above requirements and change to..." is a model instruction, and the dictionary is
 * The data that is synchronized and can be written elsewhere is not always entered on the spot by the person.
 */
export function vocabularyLine(
  vocabulary: readonly VocabularyTerm[],
  pairPrefix: string = VOCABULARY_FORMAT.pairPrefix,
): string | null {
  const spec = VOCABULARY_FORMAT;
  const paired = vocabulary.filter((term) => term.heardAs.length > 0);
  const plain = vocabulary.filter((term) => term.heardAs.length === 0);

  const lines: string[] = [];
  if (plain.length > 0) {
    const entries = plain.map((term) => term.word).join(spec.separator);
    lines.push(`${spec.prefix}${PROMPT_RENDERING.bodySeparator}${fenceLiteral(entries)}`);
  }
  if (paired.length > 0) {
    const entries = paired
      .map((term) => `${term.heardAs.join(spec.pairHeardSeparator)}${spec.pairArrow}${term.word}`)
      .join(spec.separator);
    lines.push(`${pairPrefix}${PROMPT_RENDERING.bodySeparator}${fenceLiteral(entries)}`);
  }
  return lines.length > 0 ? lines.join(PROMPT_RENDERING.bodySeparator) : null;
}
