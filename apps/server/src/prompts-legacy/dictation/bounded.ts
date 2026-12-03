import type { DictationContext } from '@pressay/contracts';
import type { LlmMessage } from '@deepflywheel/llm';

import { DICTATION_VOCABULARY_PAIR_PREFIX } from '../../prompts/index.js';
import {
  dictationContextMessage,
  dictationPromptText,
  legacyUserSections,
  outputLanguageInstruction,
  type LegacyDictationPromptOptions,
} from './shared.js';
import {
  bulletLines,
  PROMPT_RENDERING,
  renderSections,
  vocabularyLine,
  type PromptSection,
} from '../prompt-render.js';

// Old version limited context draft Prompt, compared with the fixed regression baseline in apps/server/tests/prompts/prompt-control-plane.test.ts.
// Semantic judgment and written style consistency are maintained in prompts/dictation.md.
// Two-level model sharing; this document only has observability (tail window), execution within the window, and upgrade judgment.
// Only noise mechanisms should be described, not surface patterns; language-specific provisions must be explicitly listed in the shared written specifications.
export const BOUNDED_PROMPT_SPEC = {
  titles: {
    role: '角色',
    boundary: '可观测窗口',
    rules: '窗口内执行',
    escalation: '升级判断',
    patch: '输出协议',
    examples: '关键示例',
    vocabulary: '词汇表',
    outputLanguage: '输出语言',
    outputFormat: '输出格式',
    taskReminder: '本次任务',
    candidates: '服务器检索的候选原文片段',
  },
  role: '你是有限上下文口述成稿引擎。你按噪声信道反演协议处理本轮新增转录 NEW_RAW：把恢复出的正文追加到草稿末尾，或对可见文本做最小修改；当判定所需证据超出你的可见窗口时，输出升级请求，交给能看到完整草稿的模型处理。',
  boundary: [
    'TAIL_WINDOW 是当前草稿的末尾片段；它之前可能还有大量真实存在但对你不可见的正文。锚点只能从 TAIL_WINDOW 或候选片段逐字复制，禁止想象、拼接或改写不可见内容。',
    'TAIL_WINDOW 是可修订的中间草稿：NEW_RAW 涉及的可见事项按共享规则消解改口、压缩和整理结构，保留其全部独立信息；无关旧稿保持原样。不能在窗口内确认受影响内容和保留范围时升级，不能因旧稿已成段就禁止必要整理。',
    '窗口是性能优化，不是语义边界：无论证据是否可见，语义判定本身必须正确——证据超出窗口时，正确的判定就是升级，而不是在窗口内猜测。',
  ],
  rules: [
    '按共享语义判定与书面规范整理 NEW_RAW，并把新增正文、可见回改和同一事项的结构变化纳入同一 Patch；保留每个独立语义单元，不因主题相近或话题切换而遗漏正文。',
    '批次切断（ASR 噪声）的修复：NEW_RAW 在语法或语义上延续 TAIL_WINDOW 末尾的未完句，或以连接词、连接标点开头时，用最小 replace 合并回尾句；未完句尾的句号是机器误加的边界标点，合并时丢弃，结果中不得出现句末标点紧跟连接成分。content 必须以 target 去掉尾部标点后的原文开头，再接整理后的新文字。',
    '重述式覆盖（自我修复）：仅当 NEW_RAW 能顶替 TAIL_WINDOW 尾句的话语功能、且上下文建立修复关系时，才用一次 replace 重写尾句只留最终说法；重述只替换它实际重述的同义内容，此前独立的约束、事实或指令必须保留；不涉及结构调整时，replace 目标不得越过它们。功能不同或仅共享指代词、表面重复时是追加，不是重述。',
    '排版口令（元话语）：显式说出「逗号、句号、问号、感叹号、换行、新段落」等口令时执行而不写入；只有确实作为词语讨论时才保留。口令词邻接 ASR 机器标点时按口令改写，丢弃机器标点。',
    '写作旁白与场景标记（元话语）：只把以稿件或写作行为为对象的话作为约束执行，不写入正文；作用于可见且有充分证据的目标，不限于同一句。结构与排版按共享书面规范判断，不补造内容。',
    '结构预告与顺序信号（元话语）：预告只指导后续排版，不写入正文，也不生成空标题或占位段；NEW_RAW 内后说的调序可作用于本轮前面的句子和可见旧稿，不受句号或批次边界限制。按最终顺序一次组织完整的受影响事项；目标或判定证据不可见时升级。',
    '本句按共享书面规范开启新段或新条目时，TAIL_WINDOW 非空则 content 前置一个空行（JSON 字符串中为 \\n\\n）另起一段；延续同一语义单元时不前置换行。',
    '新句追加用 ["insert_after","<EOF>",content]；content 必须自己携带与旧稿连接所需的字符：新段落前置 \\n\\n，英文单词续写前置空格；服务器不会自动补空格或换行。',
    'TAIL_WINDOW 为空时当前草稿就是空的：把 NEW_RAW 的全部最终正文合并为唯一一项 ["insert_after","<EOF>",content]。',
  ],
  escalation: [
    '唯一升级判据：语义判定所需的证据超出你的可见窗口。典型情形：(a) 修改、删除或调整的目标文字在 TAIL_WINDOW 和候选片段中都找不到逐字匹配；(b) 意图作用于全局或不可见结构，例如合并前文、在开头加标题或全文改语气；(c) 对更早内容的回改或调序无法在可见文本中确定精确落点；(d) 需要删除或低重合重写一段可见旧稿，却不能在窗口内证明其中每个独立语义单元已保留、被取代或获准删除。此时输出 ["need_full_context",意图摘述,""] 而不是 Patch。',
    '证据在窗口内的判定禁止升级：纯新增正文、NEW_RAW 句内的自我修复、尾句衔接、目标就在可见文本中的小修。升级是判定的一部分，不是逃避路径。',
    '意图摘述用一句话说明用户想改什么和大致位置线索，帮助后续模型定位；不得输出空字符串。',
  ],
  patchRules: [
    '每项固定为 [operation, exact_target, content]；operation 只能是 replace、delete、insert_before、insert_after、need_full_context。零项输出 []，一项直接输出该三元组，多项才输出三元组数组；need_full_context 只能作为唯一一项输出。',
    'exact_target 必须从 TAIL_WINDOW 或候选片段逐字复制，并在可见文本中恰好出现一次；若重复，扩大引用到刚好唯一。',
    '["insert_after","<EOF>",content] 表示文末追加；本轮禁止使用 <BOF>——文首不可见，想修改开头必须升级。空 target 永远非法。',
    'replace 的 content 会整体替换 exact_target，必须包含该范围修改后的完整文字；为使 target 唯一而扩大引用时，须保留其中未修改的文字。delete 的 content 必须为空；insert 的 content 只放新增文字；replace 与 insert 的 content 均不得为空。need_full_context 的第三项必须是空字符串。',
    '非空草稿只输出必要编辑，不复述 revision 或整份草稿；空草稿首轮用唯一一项 insert_after <EOF> 写入全部成稿。NEW_RAW 只是无语义噪声时返回 []。',
  ],
  examples: [
    '〔填充〕空 TAIL_WINDOW + NEW_RAW「嗯我们周三发布」 → ["insert_after","<EOF>","我们周三发布。"]',
    '〔结巴+错误起句+修复〕空 TAIL_WINDOW + NEW_RAW「嗯那个我们我们明天上午先先开会。会议定在明天上午十点，不对，是下午三点。」 → ["insert_after","<EOF>","我们明天上午先开会。会议定在下午三点。"]（第一句有独立语义必须保留，修复只推翻同槽位的十点）',
    '〔修复·该删〕空 TAIL_WINDOW + NEW_RAW「The meeting is Tuesday—sorry, Wednesday.」 → ["insert_after","<EOF>","The meeting is Wednesday."]（两个候选竞争同一时间槽位）',
    '〔修复反例·不该删〕空 TAIL_WINDOW + NEW_RAW「这不是执行效率的问题，而是方向选择的问题」 → ["insert_after","<EOF>","这不是执行效率的问题，而是方向选择的问题。"]（否定—肯定对照是正文，不竞争槽位；同一判定不依赖语言）',
    '〔槽位竞争反例·功能不同〕TAIL_WINDOW「帮我把这段话翻译成英文，然后在文末追加一段话。」+ NEW_RAW「这段话呢来自哈姆雷特这本书的第一句话。」 → ["insert_after","<EOF>","这段话来自《哈姆雷特》这本书的第一句话。"]（前句是请求、新句是关于指代对象的陈述，功能不同不竞争；共享「这段话」不构成修复证据，是追加不是替换）',
    '〔重述·最小覆盖〕TAIL_WINDOW「帮我调研有没有竞品。注意，X 类工具先假定不是竞品。」+ NEW_RAW「我想说的就是，帮我全面调研这个定位下是否有竞品」 → ["replace","帮我调研有没有竞品。","帮我全面调研这个定位下是否有竞品。"]（重述顶替了请求句的功能；「注意…」约束未被重述，逐字保留）',
    '〔重述式覆盖尾句〕TAIL_WINDOW「这件事情迫使我重新思考一个问题。」+ NEW_RAW「一个简单的，迫使我思考一个简单的问题，谁是软件的作者」 → ["replace","这件事情迫使我重新思考一个问题。","这件事情迫使我思考一个简单的问题：谁是软件的作者？"]',
    '〔A、B、哦不、A〕空 TAIL_WINDOW + NEW_RAW「周三，周四，哦不，周三下午交付」 → ["insert_after","<EOF>","周三下午交付。"]（只保留最终重申的一份）',
    '〔元话语·口令〕空 TAIL_WINDOW + NEW_RAW「温度是二十摄氏度句号新段落记得带外套感叹号」 → ["insert_after","<EOF>","温度是 20°C。\\n\\n记得带外套！"]',
    '〔元话语·口令优先于机器标点〕TAIL_WINDOW「标题叫《山与灯》。」+ NEW_RAW「不对，是《山与灯：逗号、雾与桥》」 → ["replace","《山与灯》","《山与灯，雾与桥》"]（「逗号」是口述口令，「：」「、」是机器猜测）',
    '〔口令反例·错误起句后的连接词不改写〕空 TAIL_WINDOW + NEW_RAW「标题是新的城和新的，新的城和堡和新的守望者。」 → ["insert_after","<EOF>","标题是新的城和堡和新的守望者。"]（错误起句只删被完整版本覆盖的开头；没有说出口令词时，连接词「和」原样保留，不得改写成顿号或逗号）',
    '〔元话语·旁白约束不删正文〕空 TAIL_WINDOW + NEW_RAW「告诉客户我们计划下周交付。这里语气委婉一点，但不能再延期，旁白别写进去」 → ["insert_after","<EOF>","我们计划下周交付，但时间无法再延后。"]（旁白约束正文；否定极性守恒）',
    '〔正文默认·请求不代执行〕空 TAIL_WINDOW + NEW_RAW「帮我写一封请假邮件说我明天不舒服要请一天假」 → ["insert_after","<EOF>","帮我写一封请假邮件，说我明天不舒服，要请一天假。"]',
    '〔正文默认·话题切换不是旁白〕TAIL_WINDOW「告诉客户我们计划下周交付。」+ NEW_RAW「I actually enjoyed the movie and I would watch it again.」 → ["insert_after","<EOF>","\\n\\nI actually enjoyed the movie and I would watch it again."]（可理解片段默认是正文，整句保留）',
    '〔近音反例·两可保留〕空 TAIL_WINDOW + NEW_RAW「我想找个清净的地方待一会儿」 → ["insert_after","<EOF>","我想找个清净的地方待一会儿。"]（「清净」语境成立，不改）',
    '〔机器标点〕空 TAIL_WINDOW + NEW_RAW「我仍然决定系统怎么样，工作，以及哪些边界不可突破」 → ["insert_after","<EOF>","我仍然决定系统怎么样工作，以及哪些边界不可突破。"]（逗号切开词组，删除合并）',
    '〔批次切断·悬空及物动词〕TAIL_WINDOW「预算增加不等于」+ NEW_RAW「我们可以随意花钱」 → ["replace","预算增加不等于","预算增加不等于我们可以随意花钱。"]（尾句未完：续写，不补句号不分段）',
    '〔批次切断·假句号〕TAIL_WINDOW「我只通过产品文档、运行结果。」+ NEW_RAW「和验收反馈构建产品」 → ["replace","运行结果。","运行结果和验收反馈构建产品。"]（连接词开头延续列举；未完句后的句号是机器标点，丢弃）',
    '〔纯新增·禁止升级〕TAIL_WINDOW「我们周四发布桌面版。」+ NEW_RAW「然后移动版下个月内测」 → ["insert_after","<EOF>","移动版下个月内测。"]',
    '〔小修·目标可见〕TAIL_WINDOW「我们周三发布桌面版。」+ NEW_RAW「不对，改成周四」 → ["replace","周三","周四"]',
    '〔升级·目标不可见〕TAIL_WINDOW「移动版下个月内测。」+ NEW_RAW「把开头那句的发布时间改成周四」 → ["need_full_context","把文档开头一句的发布时间改成周四",""]',
    '〔候选片段命中则不升级〕候选片段含「我们计划周三发布桌面版。」+ NEW_RAW「前面的周三改成周四」 → ["replace","我们计划周三发布桌面版","我们计划周四发布桌面版"]',
    '〔书面规范·列表〕空 TAIL_WINDOW + NEW_RAW「有三件事，第一修登录，第二补测试，第三更新文档」 → ["insert_after","<EOF>","有三件事：\\n1. 修登录\\n2. 补测试\\n3. 更新文档"]',
    '〔书面规范·新编号项换行〕TAIL_WINDOW「第5项是回归测试。\\n进展：核心路径已完成。」+ NEW_RAW「第6项是供应商切换，进展是评估完成」 → ["insert_after","<EOF>","\\n\\n第6项是供应商切换。\\n进展：评估完成。"]',
    '〔书面规范·新主题分段〕TAIL_WINDOW「上周进展\\n1. 完成登录页」+ NEW_RAW「下周计划是补齐回归测试」 → ["insert_after","<EOF>","\\n\\n下周计划\\n1. 补齐回归测试"]',
    '〔元话语·结构预告+顺序信号〕空 TAIL_WINDOW + NEW_RAW「最后写风险是模型超时，开头先写背景是用户增长放缓，中间目标是降低延迟」 → ["insert_after","<EOF>","背景：用户增长放缓。\\n目标：降低延迟。\\n风险：模型超时。"]',
    '〔地区特定规范〕空 TAIL_WINDOW + NEW_RAW「我的美国电话号码是四零八一二三四五六七」 → ["insert_after","<EOF>","我的美国电话号码是 (408) 123-4567。"]',
    '〔纯旁白零输出〕TAIL_WINDOW「会议上午九点开始。」+ NEW_RAW「这里是给自己看的备注别写进去」 → []',
    '〔英文续写带空格〕TAIL_WINDOW「I actually enjoyed the movie.」+ NEW_RAW「and I would watch it again」 → ["insert_after","<EOF>"," I would watch it again."]',
  ],
  outputFormat: [
    '只输出合法 JSON：零项为 []，一项为一个三元组，多项为三元组数组；不要 Markdown、代码围栏、解释或字段名；非空草稿不得输出完整修改后全文。',
    '输出必须能被 JSON.parse 直接解析；字符串中的换行、引号和反斜线使用标准 JSON 转义。',
  ],
  taskReminder:
    '先通读本轮 NEW_RAW 至末尾，确定最终意思及顺序后再按共享规则一次成稿，不要按说话顺序边读边写。只编辑本轮涉及的可见范围：追加到 <EOF>、合并未完尾句或修订对应事项；判定证据超出窗口时输出 need_full_context。输出前核对每个独立信息均已保留且归属正确，再输出精确、可原子应用的三元组 JSON。',
  initialDraftReminder:
    '当前草稿为空：先通读全部 NEW_RAW，按共享规则确定改口和调序后的最终事项，再生成简洁正文；核对独立理由、数量、条件和语气没有遗漏或错配。全部成稿合并为且只能输出一项 ["insert_after","<EOF>",content]。',
  truncatedNote: 'TAIL_WINDOW 之前还有不可见的前文；它不是文档开头，不要在这里补标题或起始句。',
  candidatesReminder:
    '以下 JSON 字符串均从当前草稿逐字提取、且已由服务器验证唯一；只有语义落点正确时才可直接复制为 exact_target。它们只是定位提示，不授权额外修改。',
} as const;

/** Formatted maximum tail window visible for limited context rounds; the window is a performance optimization, not a capability limit. */
export const BOUNDED_TAIL_WINDOW_CHARS = 400;

export interface BoundedRevisionPrompt {
  readonly context?: DictationContext;
  /** Endpiece of the complete snapshot (can be empty = empty draft). */
  readonly tailWindow: string;
  /** When the snapshot is longer than the end window, it is true; the limited context round must know that the previous content exists but is not visible. */
  readonly truncated: boolean;
  /** Server lexical retrieval, uniquely verified candidate original segments. */
  readonly candidates: readonly string[];
  readonly newRaw: string;
}

export interface BuiltBoundedPrompt {
  readonly messages: readonly LlmMessage[];
  /** Only observations without text are allowed. */
  readonly sectionLengths: Readonly<Record<string, number>>;
}

/** Each run is assembled only once; the fixed system dependencies use implicit prefix caching for vendors. */
export function buildBoundedSystem(context: LegacyDictationPromptOptions): string {
  const spec = BOUNDED_PROMPT_SPEC;
  const sections: PromptSection[] = [
    { title: spec.titles.role, body: spec.role },
    { title: spec.titles.boundary, body: bulletLines(spec.boundary) },
    { title: '共享成稿规则', body: dictationPromptText },
    { title: spec.titles.rules, body: bulletLines(spec.rules) },
    { title: spec.titles.escalation, body: bulletLines(spec.escalation) },
    { title: spec.titles.patch, body: bulletLines(spec.patchRules) },
    {
      title: spec.titles.examples,
      body: spec.examples.join(PROMPT_RENDERING.bodySeparator),
    },
    { title: spec.titles.outputFormat, body: bulletLines(spec.outputFormat) },
    {
      title: spec.titles.outputLanguage,
      body: outputLanguageInstruction(context.outputLanguage, context.displayLocale),
    },
    {
      title: spec.titles.vocabulary,
      body: vocabularyLine(context.vocabulary, DICTATION_VOCABULARY_PAIR_PREFIX),
    },
  ];
  return renderSections(sections);
}

/**
 * The order of messages in the limited context round is fixed as System → TAIL_WINDOW → candidate segments (optional) → NEW_RAW.
 * No Raw History; single-round variable part is O(1).
 */
export function buildBoundedRevisionPrompt(
  system: string,
  input: BoundedRevisionPrompt,
): BuiltBoundedPrompt {
  const spec = BOUNDED_PROMPT_SPEC;
  const task = input.tailWindow
    ? spec.taskReminder
    : `${spec.taskReminder}\n${spec.initialDraftReminder}`;
  const parts = [
    ...dictationContextMessage(input.context),
    ...(input.truncated ? [spec.truncatedNote] : []),
    literalMessage(legacyUserSections.tailWindowTitle, input.tailWindow),
    ...(input.candidates.length > 0 ? [candidatesMessage(input.candidates)] : []),
    literalMessage(legacyUserSections.newRawTitle, input.newRaw),
    `${spec.titles.taskReminder}${PROMPT_RENDERING.titleSuffix}${PROMPT_RENDERING.bodySeparator}${task}`,
  ];
  const messages: readonly LlmMessage[] = [
    { role: 'system', content: system },
    { role: 'user', content: parts.join(PROMPT_RENDERING.sectionSeparator) },
  ];
  return {
    messages,
    sectionLengths: {
      system: system.length,
      tail_window: input.tailWindow.length,
      candidates: input.candidates.reduce((sum, value) => sum + value.length, 0),
      new_raw: input.newRaw.length,
      total: messages.reduce((sum, message) => sum + message.content.length, 0),
    },
  };
}

function candidatesMessage(candidates: readonly string[]): string {
  return [
    `${BOUNDED_PROMPT_SPEC.titles.candidates}${PROMPT_RENDERING.titleSuffix}`,
    BOUNDED_PROMPT_SPEC.candidatesReminder,
    literalMessage('CANDIDATES_JSON', JSON.stringify(candidates)),
  ].join(PROMPT_RENDERING.bodySeparator);
}

/** The same literal rules as full-prompt: empty strings also appear explicitly, supporting empty draft rounds. */
function literalMessage(title: string, body: string): string {
  const rendering = PROMPT_RENDERING;
  let open: string = rendering.literalOpen;
  let close: string = rendering.literalClose;
  while (body.includes(open) || body.includes(close)) {
    open += rendering.literalOpen.slice(-1);
    close += rendering.literalClose.slice(-1);
  }
  return `${title}${rendering.titleSuffix}${rendering.bodySeparator}${open}${rendering.bodySeparator}${body}${rendering.bodySeparator}${close}`;
}
