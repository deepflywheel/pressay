import type { LlmMessage } from '@deepflywheel/llm';
import { bulletLines, renderSections } from './render.js';

/**
 * Assembly of Prompt (marked with dictionary "Determination and Reference").
 * Input consists of three paragraphs of directly written observation text and a obtainable application name.
 */

// The model is responsible for judgment, while the code is responsible for ensuring: invariants of the substring of word/heardAs, morphology verification, number of items, and upper limits on length.
// Normalization and deduplication are performed entirely by the lexeme-engine after the model is returned, and do not depend on the wording in this specification.
const LEXEME_PROMPT_SPEC = {
  titles: {
    role: '角色',
    criteria: '判据（按机制判定，与语言无关）',
    examples: '最小对',
    output: '输出',
    inserted: 'WRITTEN（Pressay 写进输入框的文字）',
    before: 'FIELD BEFORE（写入那一刻的输入框局部快照）',
    after: 'FIELD AFTER（这个人改过之后的输入框局部快照）',
    application: '所在应用',
  },
  role: '你在维护一个人的个人词典。Pressay 刚把一段语音识别成文字写进这个人的输入框（WRITTEN），几秒钟内这个人亲手改了输入框里的内容（FIELD AFTER）。找出改动里「同一个东西被写对了」的地方——尤其是人名、产品名、机构名、地名、术语、缩写与行话——把写对的那个写法收进词典。收进来的每一条此后都会随这个人的每一次语音输入下发，用来偏置识别与成稿，所以它必须是下一次还会原样出现的书写单位。',
  criteria: {
    rules: [
      '只看 WRITTEN 被改成了什么：输入框里 WRITTEN 之外的文字是这个人早先写的上下文，只用来理解，不从里面收词。',
      '同一所指：改动前后指向同一个东西，差别只在写法——同音、近音、形近、断词、连写、大小写、增删一两个字符。换成另一个意思、补写内容、删去内容、调整语气、改标点或语法，都不是词条。',
      '可复用单位：词条是人名、产品名、机构名、地名、术语、缩写这类能被整体写对的书写单位。一句话、一个短语、一个任何人都会写的常见词都不是；紧邻的常见词不得并入词条。',
      "只收最终上屏的写法。疑似输入法组词中的拼音（如 he'kang）、注音、假名或未完成的候选及其片段都不收。",
      '宁缺毋滥：不确定就不返回。漏掉的词下次还会遇到，收错的词会污染这个人此后每一次输入。',
    ],
  },
  examples: [
    {
      written: '今天中国人民共和过成立了',
      edited: '今天中国人民共和国成立了',
      take: '共和国',
      reason: '不收「人民共和国成立」——「人民」与「成立」是任何人都会写的常见词，不属于这个词条。',
    },
    {
      written: 'use Control Plan doc daily',
      edited: 'use Control Plane doc daily',
      take: 'Control Plane',
      reason: '不收「Control Plane doc」——同一条机制在拉丁下的样子，`doc` 是紧邻的常见词。',
    },
    {
      written: '这个方案很好',
      edited: '这个方案不错',
      take: null,
      reason: '换了说法，不是同一个东西的两种写法。',
    },
  ],
  output:
    '输出 JSON 数组，最多 3 项，每项 {"word": ..., "heardAs": ...}。word 必须逐字出现在 FIELD AFTER 中，heardAs 必须逐字出现在 WRITTEN 中。没有可收的返回 []。除 JSON 外不输出任何文字。',
} as const;

interface LexemePromptInput {
  readonly insertedText: string;
  readonly fieldBefore: string;
  readonly fieldAfter: string;
  readonly applicationName: string | null;
}

function renderExamples(): string {
  const spec = LEXEME_PROMPT_SPEC;
  return bulletLines(
    spec.examples.map((example) => {
      const taken = example.take === null ? '不收' : `收「${example.take}」`;
      return `${example.written} → ${example.edited}：${taken}。${example.reason}`;
    }),
  );
}

export function buildLexemePrompt(input: LexemePromptInput): readonly LlmMessage[] {
  const spec = LEXEME_PROMPT_SPEC;
  const system = renderSections([
    { title: spec.titles.role, body: spec.role },
    { title: spec.titles.criteria, body: bulletLines(spec.criteria.rules) },
    { title: spec.titles.examples, body: renderExamples() },
    { title: spec.titles.output, body: spec.output },
  ]);
  const user = renderSections([
    { title: spec.titles.inserted, body: input.insertedText, literal: true },
    { title: spec.titles.before, body: input.fieldBefore, literal: true },
    { title: spec.titles.after, body: input.fieldAfter, literal: true },
    ...(input.applicationName
      ? [{ title: spec.titles.application, body: input.applicationName, literal: true }]
      : []),
  ]);
  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];
}
