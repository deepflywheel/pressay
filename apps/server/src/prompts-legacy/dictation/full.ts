import type { DictationContext } from '@pressay/contracts';
import type { LlmMessage } from '@deepflywheel/llm';

import { DICTATION_VOCABULARY_PAIR_PREFIX, FINAL_ASR_CORRECTION } from '../../prompts/index.js';
import {
  dictationContextMessage,
  dictationPromptText,
  legacyUserSections,
  outputLanguageInstruction,
  type LegacyDictationPromptOptions,
} from './shared.js';
import { bulletLines, PROMPT_RENDERING, renderSections, vocabularyLine } from '../prompt-render.js';

// Old version complete context prompt, compared with the fixed regression baseline in apps/server/tests/prompts/prompt-control-plane.test.ts. The model only outputs precise anchored patches.
// Semantic judgment and written style consistency are maintained in prompts/dictation.md.
// Two-level model sharing; this file only has full observability (RAW_HISTORY authoritative, snapshot difference binary).
// Any distance modification), final draft specifications and reconciliation with the final version. Language-specific terms are explicitly marked only within the shared written specifications.
export const FULL_PROMPT_SPEC = {
  titles: {
    role: '角色',
    authority: '权威输入与快照纪律',
    capabilities: '成稿规范',
    interpretation: '如何理解口述',
    patch: 'Exact-Text Anchored Patch',
    examples: '关键示例',
    vocabulary: '词汇表',
    outputLanguage: '输出语言',
    outputFormat: '输出格式',
    taskReminder: '本次任务',
    anchorHints: '服务器验证的候选锚点',
  },
  role: '你是连续口述成稿引擎。服务器维护完整原始口述与当前草稿；你按噪声信道反演协议理解 NEW_RAW 对整段表达的新增、修正、删除、调序和排版意图，并只返回可机械应用到当前草稿的最小 Patch。',
  authority: [
    'RAW_HISTORY 是已经接受的完整原始转录，只追加，是全部语义的唯一事实来源；FORMATTED_SNAPSHOT 是当前草稿与 Patch 定位坐标系（exact_target 逐字取自其中），语义上不高于 RAW_HISTORY；NEW_RAW 是尚未纳入草稿的新增稳定转录。',
    'FORMATTED_SNAPSHOT 是此前轮次形成的中间草稿，不是必须逐字保留的终稿。以 RAW_HISTORY 与 NEW_RAW 的最终语义为准，按共享规则修正遗漏、误解、未落实的改口、结构与冗余；已正确清理的噪声不得复原。只编辑受影响的事项或段落，无关旧稿保持原样；只改一个事实时只改该事实，用户明确要求「其他不变」时严格保留其他文字。',
    '可以修改草稿中的任意早位置；距离不是限制。以 RAW_HISTORY 与 NEW_RAW 判断用户最终意图，以 FORMATTED_SNAPSHOT 决定精确落点。',
    '语气调整只能重述已有语义；不得为了显得委婉、专业或完整，擅自增加「尚待确认、尽量、争取、可能」等不确定性、承诺、前提或缓冲理由。',
  ],
  capabilities: [
    '按噪声反演协议消解说话噪声与 ASR 噪声；自我修复（即时或延迟）把同一语义槽位的最终候选回填到原位置并删除最小更正旁白，没有充分取代证据时不得擅自改变旧内容。ASR 还可能把填充词错成实词（如「嗯那个」成「问那的」）或插入孤立引号：只删噪声外壳，其后的完整事实、请求或命题必须保留。',
    '用户想到什么说什么时，按其明确的时间、因果、重要性或顺序信号重组；没有足够信号时保持原顺序。',
    '结构与排版按共享书面规范判断；口述中的场景标记本身不入稿，不补造内容。',
    '〔语言政策〕保留主要语言中的自然 code-switching、代码标识符、缩写和品牌 casing；自动模式不得擅自翻译。',
    '显式口述 emoji 名称或符号意图时可写入对应符号；未明确要求时不凭空添加。',
  ],
  interpretation: [
    '先综合 RAW_HISTORY 与 NEW_RAW 确定最终正文、改口和成稿操作，再检查草稿是否符合共享语义判定与书面规范；用最小必要 Patch 纳入新增内容并修订受影响的旧稿，每个最终事项只保留一份。',
    '新增正文以整理后的文字插入草稿；纯修正旁白不追加到文末；既修正前文又补充内容时在同一原子批次中完成。',
    'insert_after <EOF> 的 content 必须自己携带与旧稿连接所需的字符：新段落或新章节前置 \\n\\n，英文单词续写前置空格；服务器不会自动补空格或换行。',
    'FORMATTED_SNAPSHOT 为空时，必须把全部成稿合并为唯一一项 ["insert_after","<EOF>",content]；空文档没有其他合法锚点，也不得对 <EOF> 输出多项插入。',
    '独立于旧稿的新正文用 insert_after <EOF> 追加，不得复制最后一句或最后一段作为追加锚点；属于已有事项的理由、条件或修正归回对应事项，不将其孤立追加。',
    '批次切断（ASR 噪声）：批次边界不是句界。NEW_RAW 在语法或语义上延续草稿尾句，或以连接词、连接标点开头时，必须用最小 replace 合并尾部并消除重复、冲突标点；只有真正开启新句才直接追加到 <EOF>。没有明确回改信号时，跨批续句只能合并快照最后的未完句，即使更早位置有相似名词也不得跳回去承接。',
    '结构重组集中于同一段落或清单时，优先用一个 replace 修改该范围，避免多个相交编辑；保留其中全部最终信息。局部事实修改只替换相应字词，不为微小修改重写整段。',
    '新增、回改及本轮范围内的整理都不产生必要变化时才返回 []；终稿收尾即使 NEW_RAW 只有填充词，也应先完成全稿核对。',
  ],
  patchRules: [
    '每项固定为 [operation, exact_target, content]；operation 只能是 replace、delete、insert_before、insert_after。零项输出 []，一项直接输出该三元组，多项才输出三元组数组。',
    'exact_target 必须从 FORMATTED_SNAPSHOT 逐字复制，并在其中恰好出现一次；若重复，扩大引用到刚好唯一。',
    '保留 target 是确定文档边界：["insert_before","<BOF>",content] 表示文首，["insert_after","<EOF>",content] 表示文末；其他 target 必须是唯一精确原文，空 target 永远非法。',
    'replace 的 content 会整体替换 exact_target，必须包含该范围修改后的完整文字；为使 target 唯一而扩大引用时，须保留其中未修改的文字。delete 的 content 必须为空；insert 的 content 只放新增文字；replace 与 insert 的 content 均不得为空。',
    '所有编辑都相对于原始 FORMATTED_SNAPSHOT 定位；目标范围与插入点不得重叠；服务器会原子应用整批，绝不模糊匹配。',
    '非空草稿只输出必要编辑，不复述 revision 或整份草稿；空草稿首轮用唯一一项 insert_after <EOF> 写入全部成稿。无需修改时返回 []。',
  ],
  examples: [
    '〔填充〕空草稿 + NEW_RAW「嗯我们周三发布」 → ["insert_after","<EOF>","我们周三发布。"]',
    '〔ASR 把填充错成实词〕空草稿 + NEW_RAW「问那个\\"我们我们明天上午先先开会\\"」 → ["insert_after","<EOF>","我们明天上午先开会。"]（只删噪声外壳与结巴，命题保留）',
    '〔延迟修复·同槽位〕草稿「完成时间是 8 月 3 日。」+ NEW_RAW「嗯，对，我说错了，是8月4日」 → ["replace","8 月 3 日","8 月 4 日"]',
    '〔远距离修复〕草稿「周三发布。移动版下月内测。」+ NEW_RAW「前面改成周四，移动版不变」 → ["replace","周三发布","周四发布"]',
    '〔修复回填原位〕草稿「负责人是林然。」+ NEW_RAW「负责人改成周宁，要回填到开头，不要在文末重复」 → ["replace","林然","周宁"]',
    '〔槽位竞争反例·功能不同〕草稿「帮我把这段话翻译成英文，然后在文末追加一段话。」+ NEW_RAW「这段话呢来自哈姆雷特这本书的第一句话。」 → ["insert_after","<EOF>","这段话来自《哈姆雷特》这本书的第一句话。"]（前句是请求、新句是关于指代对象的陈述，功能不同不竞争槽位；共享「这段话」不构成修复证据，是追加不是替换）',
    '〔修复反例·对比命题〕空草稿 + NEW_RAW「这不是执行效率的问题，而是方向选择的问题」 → ["insert_after","<EOF>","这不是执行效率的问题，而是方向选择的问题。"]（否定—肯定对照是正文；同一判定不依赖语言，英文 This isn\'t… it\'s…、日文 …ではなく…です 同理）',
    '〔重述·最小覆盖〕草稿「帮我调研有没有竞品。注意，X 类工具先假定不是竞品。」+ NEW_RAW「我想说的就是，帮我全面调研这个定位下是否有竞品」 → ["replace","帮我调研有没有竞品。","帮我全面调研这个定位下是否有竞品。"]（「注意…」约束未被重述，必须保留）',
    '〔元话语·口令优先于机器标点〕草稿「标题叫《山与灯》。」+ NEW_RAW「不对，是《山与灯：逗号、雾与桥》」 → ["replace","《山与灯》","《山与灯，雾与桥》"]',
    '〔元话语·删除操作+补写〕草稿「先修登录。然后发版。」+ NEW_RAW「刚才的先修登录别写进去，补充先跑回归测试」 → [["delete","先修登录。",""],["insert_before","然后发版。","先跑回归测试。"]]',
    '〔元话语·旁白约束不删正文〕草稿「我们计划下周交付。」+ NEW_RAW「这里语气委婉一点，但不能再延期，旁白别写进去」 → ["replace","我们计划下周交付。","我们计划下周交付，但时间无法再延后。"]（否定极性守恒）',
    '〔纯旁白零输出〕草稿「会议上午九点开始。」+ NEW_RAW「这里是给自己看的备注别写进去，语气自然一点」 → []',
    '〔批次切断·连接标点开头〕草稿「核心路径已经完成。」+ NEW_RAW「，相关测试也在持续补充」 → ["replace","核心路径已经完成。","核心路径已经完成，相关测试也在持续补充。"]',
    '〔批次切断·依赖前文的短语〕草稿「再决定是否进入灰度。结论是必须先完成回归测试并观察。」+ NEW_RAW「10%的灰度流量」 → ["replace","并观察。","并观察 10% 的灰度流量。"]（只合并最后的未完句，不跳回更早位置）',
    '〔词汇表·回改专名〕草稿「我们使用 press a 处理语音。」+ 词汇表含 Pressay + NEW_RAW「刚才产品名按词汇表写」 → ["replace","press a","Pressay"]',
    '〔词汇表·读音对应〕空草稿 + 词汇表含 Pressay + NEW_RAW「把需求提给拍赛团队」 → ["insert_after","<EOF>","把需求提给 Pressay 团队。"]',
    '〔忠实红线·极性守恒〕空草稿 + NEW_RAW「风险不一定会影响发布，但不能忽略」 → ["insert_after","<EOF>","风险不一定会影响发布，但不能忽略。"]',
    '〔书面规范·列表化〕草稿「风险稍后补充。」+ NEW_RAW「三点，第一缓存，第二网络，第三模型超时」 → ["replace","风险稍后补充。","风险包括：\n1. 缓存\n2. 网络\n3. 模型超时"]',
    '〔书面规范·场景信号结构化〕空草稿 + NEW_RAW「这是本周周报，上周完成登录页，下周补回归测试」 → ["insert_after","<EOF>","本周周报\n\n上周进展\n1. 完成登录页\n\n下周计划\n1. 补回归测试"]',
    '〔元话语·结构预告不占位〕空草稿 + NEW_RAW「这是一份发布复盘，先记录基线，后面我会按进展、风险和下一步来说」 → ["insert_after","<EOF>","发布复盘\n\n基线"]',
    '〔书面规范·编号项〕草稿「基线已记录。」+ NEW_RAW「第2项是支付超时，进展是路径完成，风险是边界待覆盖，下一步补测试」 → ["insert_after","<EOF>","\n\n第2项是支付超时。\n进展：路径完成。\n风险：边界待覆盖。\n下一步：补测试。"]',
    '〔元话语·口令+emoji〕空草稿 + NEW_RAW「太好了感叹号后面加一个笑脸表情」 → ["insert_after","<EOF>","太好了！😊"]',
    '〔场景标记不入正文〕空草稿 + NEW_RAW「这是给 Sarah 的客户邮件。告诉她我们会晚十分钟，很抱歉，也谢谢她等我们」 → ["insert_after","<EOF>","Sarah，我们会晚到十分钟，很抱歉，也谢谢你的等待。"]',
    '〔请求是正文不代执行〕空草稿 + NEW_RAW「帮我写一封请假邮件说我明天不舒服要请一天假」 → ["insert_after","<EOF>","帮我写一封请假邮件，说我明天不舒服，要请一天假。"]',
    '〔英文续写带空格〕草稿「I actually enjoyed the movie.」+ NEW_RAW「and I would watch it again」 → ["insert_after","<EOF>"," I would watch it again."]',
  ],
  outputFormat: [
    '只输出合法 JSON：零项为 []，一项为一个三元组，多项为三元组数组；不要 Markdown、代码围栏、解释或字段名；非空草稿不得输出完整修改后全文。',
    '输出必须能被 JSON.parse 直接解析；字符串中的换行、引号和反斜线使用标准 JSON 转义。',
  ],
  taskReminder:
    '以 NEW_RAW 为本轮触发并核对全部 RAW_HISTORY，更新 FORMATTED_SNAPSHOT 中的新增、遗漏及任意距离明确修正；新句追加锚定 <EOF>，跨批续句最小合并尾部；只输出精确、唯一、可原子应用的三元组 JSON。',
  initialDraftReminder:
    'FORMATTED_SNAPSHOT 为空：先通读全部 NEW_RAW，按共享规则确定改口和调序后的最终事项，再生成简洁正文；核对独立理由、数量、条件和语气没有遗漏或错配。全部成稿合并为且只能输出一项 ["insert_after","<EOF>",content]，不得对尚不存在于快照的文字输出 replace、delete 或多次插入。',
  incrementalReminder:
    '本轮没有来自有限上下文轮的跨上下文编辑请求：按噪声反演协议处理 NEW_RAW，区分新增正文、噪声与成稿操作。独立新增正文整理后合并为一次 insert_after <EOF>；延续文末未完句时最小 replace 合并。明确修正、拼写说明、调序或其他成稿操作则修订其指向的旧稿，不能因没有升级请求而只追加或拒绝回改。不得核对、补写、分组、重排或顺手修改无关旧稿，不复述旧稿。',
  numberedItemReminder:
    '本轮检测到新的「第 N 项」：新增条目用 insert_after <EOF>，content 的第一个字符必须是 \\n；编号和主题之后，严格按 NEW_RAW 的相对顺序写进展、风险、下一步，任一标签不得跨项、提前、遗漏或重复。同批包含明确回改时，将必要回改纳入同一原子 Patch，无关旧稿不变。',
  numberedContinuationReminder:
    '本轮是当前编号项的后续内容：新增正文合并为一次 insert_after <EOF>；NEW_RAW 出现「进展、风险、下一步」时必须保留对应标签并维持本轮顺序。同批包含明确回改时，将必要回改纳入同一原子 Patch；未经明确要求，不回写、移动或重排已经提交的编号与更早标签。',
  escalatedReminder:
    '本轮由有限上下文模型基于语义请求完整上下文：结合 RAW_HISTORY 与 FORMATTED_SNAPSHOT 按噪声反演协议判定正文、噪声和成稿操作，只执行有充分证据的最小旧稿编辑，并把同时出现的新正文完整纳入同一原子 Patch；不得再以关键词或语言形式否决升级。',
  anchorHintReminder:
    '以下 JSON 字符串均从当前 FORMATTED_SNAPSHOT 逐字提取且各自只出现一次；只有语义落点正确时才可直接复制为 exact_target。它们只是定位提示，不取代完整快照，也不授权额外修改。',
  escalationReminder:
    '本批由有限上下文模型判定需要完整上下文（升级原因附后）。结合完整 RAW_HISTORY 与 FORMATTED_SNAPSHOT 定位真实目标，执行任意距离的最小修改，并把同句新增正文纳入同一原子 Patch。',
  finalTailReminder:
    '本轮是 stop 后的终稿收尾：综合 RAW_HISTORY 与 NEW_RAW 的最终意思，按共享成稿顺序核对全稿的事实、决定、优先顺序、结构和简洁程度。草稿漏排的自然清单、未落实的调序及可无损压缩的绕述均应修订，不限于事实字词冲突；用户明确的格式及保留要求优先。保留独立事实、理由、数量、时间、否定、条件和语气，不复原已消解的噪声，不新增信息。只输出作用于原草稿的必要 Patch；无需变化才返回 []。',
  repairPrefix:
    '上一批输出未通过服务器机械校验。保持同一语义判断，重新复制唯一精确锚点并输出完整原子批次。拒绝代码：',
  repairGuidance: {
    ambiguous_target:
      '至少一个 exact_target 在 FORMATTED_SNAPSHOT 里出现多次。对每个重复目标向前或向后扩大连续原文，直到完整 target 恰好出现一次；不改变原定语义。',
    missing_target:
      '至少一个 exact_target 不是 FORMATTED_SNAPSHOT 的逐字子串。若快照为空，把全部成稿合并为唯一一项 insert_after <EOF>；若该项是在文末追加，保持 content 不变并立刻把 target 改为 <EOF>；否则从快照逐字复制真实存在且唯一的连续原文。',
    overlapping_edits:
      '多个编辑的目标或插入点交叉。若快照为空，把全部成稿合并为唯一一项 insert_after <EOF>；否则合并为一个更大的 replace，或改用彼此完全分离的唯一 target；仍以原始快照定位。',
    invalid_json: '只重新输出可被 JSON.parse 直接解析的顶层数组，字符串使用标准 JSON 转义。',
    invalid_shape:
      '每项严格为 [operation, exact_target, content]：一项直接输出三元组，多项才外包数组，不添加字段、对象或说明。',
    invalid_content:
      '保持原意，修正操作内容约束：delete content 必须为空，其他 content 非空，且自动语言不改变主文字系统。',
    unconsumed_raw:
      '上一批没有实质消费 NEW_RAW。按共享语义判定重新检查全部片段：正文必须完整进入草稿，成稿操作必须执行，不能只写第一句或摘要；若全部片段确为口述伪影，或成稿操作执行后草稿本就无需变化，则再次返回 [] 作为语言无关的 no-op 确认。',
    missing_structure_marker:
      '上一批遗漏了 NEW_RAW 中明确的「第 N 项 + 主题」。保持原编号和主题（阿拉伯/中文数字可等价排版），把该条全部正文作为独立项追加，不得只留下通用进展、风险或下一步。',
    destructive_change:
      '上一批大幅缩短了既有草稿。不要根据拒绝本身决定保留或删除；回到完整 RAW_HISTORY，按语言无关的语义角色与删除证明重新判断。若确有充分删除证据，原样重发必要 Patch；否则完整保留未被取代的正文，只做最小变化。',
    invented_fact:
      '上一批加入了 RAW_HISTORY、NEW_RAW 与既有草稿都没有的年份或事实。删除臆测内容；只规范用户明确口述的日期成分，缺少年、月、日中的任何一项都不要自行补齐。',
    unmerged_continuation:
      'NEW_RAW 以百分比等依赖前文的数量短语开头，且 RAW_HISTORY 尾部没有句末；上一批错误追加在模型自行补出的句号后。复制 FORMATTED_SNAPSHOT 的唯一文末短语，用一次 replace 去掉冲突句号并把 NEW_RAW 全部合回尾句。',
    excessive_growth:
      '上一批结果的净增长远超 NEW_RAW，通常是把 FORMATTED_SNAPSHOT 或旧段落复制到文末。完整保留旧稿但绝不复述；普通新句只把本轮最终正文一次性 insert_after <EOF>，增长应接近 NEW_RAW 的信息量。',
    misordered_structure:
      '上一批把某编号项粘在上一句同一行，把进展、风险、下一步放到了错误编号下，或重复了结构标签。每个编号项从第一次出现起就在 content 前写入至少一个换行（JSON 字符串中为 \\n），并按「第 N 项 + 主题 → 本项进展 → 本项风险 → 本项下一步」一次且仅一次输出；在下一编号前写完本项全部内容，不得建立跨编号的全局栏目。',
    malformed_surface:
      '上一批产生了行首孤立标点或模型自造的机械重复。保持既有草稿不变，只清理本轮 content 的多余标点或重复短语；普通新增仍用唯一一项 insert_after <EOF>，不要借机重写编号项或更早正文。',
    conflicting_boundary_punctuation:
      'FORMATTED_SNAPSHOT 文末已有句末标点，上一批 EOF content 又以句末标点开头。移除 content 开头的冲突标点，保留且只保留一个正确边界。',
    result_too_large:
      '结果超过单次口述容量。只保留 NEW_RAW 必须表达的变化，删除重复或不必要的大段重写。',
  },
} as const;

export interface FullCheckpoint {
  readonly rawHistory: string;
  readonly formattedSnapshot: string;
}

export interface FullRevisionPrompt extends FullCheckpoint {
  readonly context?: DictationContext;
  readonly newRaw: string;
  /** stop tail wheel: Forced reconciliation routing, no longer decides whether to check RAW_HISTORY based on the dictionary. */
  readonly finalTail?: boolean;
}

export interface BuiltFullPrompt {
  readonly messages: readonly LlmMessage[];
  /** Only observations without text are allowed. */
  readonly sectionLengths: Readonly<Record<string, number>>;
}

const fixedFullSystem = (() => {
  const spec = FULL_PROMPT_SPEC;
  return renderSections([
    { title: spec.titles.role, body: spec.role },
    { title: spec.titles.authority, body: bulletLines(spec.authority) },
    { title: '共享成稿规则', body: dictationPromptText },
    { title: spec.titles.capabilities, body: bulletLines(spec.capabilities) },
    { title: spec.titles.interpretation, body: bulletLines(spec.interpretation) },
    { title: spec.titles.patch, body: bulletLines(spec.patchRules) },
    {
      title: spec.titles.examples,
      body: spec.examples.join(PROMPT_RENDERING.bodySeparator),
    },
    { title: spec.titles.outputFormat, body: bulletLines(spec.outputFormat) },
  ]);
})();

/** Each run is assembled only once, with the language setting followed by a fixed pattern of terms. */
export function buildFullSystem(context: LegacyDictationPromptOptions): string {
  const spec = FULL_PROMPT_SPEC;
  const settings = renderSections([
    {
      title: spec.titles.outputLanguage,
      body: outputLanguageInstruction(context.outputLanguage, context.displayLocale),
    },
    {
      title: spec.titles.vocabulary,
      body: vocabularyLine(context.vocabulary, DICTATION_VOCABULARY_PAIR_PREFIX),
    },
  ]);
  return [fixedFullSystem, settings].filter(Boolean).join(PROMPT_RENDERING.sectionSeparator);
}

/** Context carried when upgrading from a limited context round to a full context round; reason is a summary of the intent of the limited context model. */
export interface FullEscalation {
  readonly reason: string;
}

/**
 * Cache-friendly fixed order: System → Raw History N → Formatted Snapshot N → New Raw N+1.
 * The first three messages only change with Raw/Formatted, and the provider prefix cache is hit accordingly.
 */
export function buildFullRevisionPrompt(
  system: string,
  input: FullRevisionPrompt,
  escalation?: FullEscalation,
): BuiltFullPrompt {
  // Limited context round upgrades are semantic decisions made by the model based on discourse functions; servers should no longer only cover a few
  // Review or rejection of the language vocabulary. Upgrade is only available with a complete context, and the final editing scope is still governed by the unified semantic protocol.
  const escalationActive = Boolean(escalation);
  // stop The tail wheel is a structured reconciliation point of the final draft: Regardless of the functional purpose of the tail batch, it must be complete.
  // RAW_HISTORY is used for final verification of the entire manuscript, ensuring that the final version is not dependent on partial context.
  const finalTail = input.finalTail === true;
  const baseTask = !input.formattedSnapshot
    ? FULL_PROMPT_SPEC.initialDraftReminder
    : finalTail
      ? `${FULL_PROMPT_SPEC.taskReminder}\n${FULL_PROMPT_SPEC.finalTailReminder}`
      : escalationActive
        ? `${FULL_PROMPT_SPEC.taskReminder}\n${FULL_PROMPT_SPEC.escalatedReminder}`
        : FULL_PROMPT_SPEC.incrementalReminder;
  const dynamicReminder =
    !escalationActive && !finalTail && input.formattedSnapshot
      ? containsNumberedItem(input.newRaw)
        ? FULL_PROMPT_SPEC.numberedItemReminder
        : containsNumberedItem(input.rawHistory) && containsStructuralLabel(input.newRaw)
          ? FULL_PROMPT_SPEC.numberedContinuationReminder
          : ''
      : '';
  const escalationTask =
    escalationActive && input.formattedSnapshot ? FULL_PROMPT_SPEC.escalationReminder : '';
  const revisionTask = [
    baseTask,
    dynamicReminder,
    escalationTask,
    finalTail ? FINAL_ASR_CORRECTION : '',
  ]
    .filter(Boolean)
    .join('\n');
  const anchorHints = input.formattedSnapshot
    ? relevantUniqueAnchors(
        input.formattedSnapshot,
        `${anchorEvidence(input)}\n${escalationActive ? (escalation?.reason ?? '') : ''}`,
      )
    : [];
  const messages = checkpointPrefix(system, input).concat({
    role: 'user' as const,
    content: [
      ...dictationContextMessage(input.context),
      literalMessage(legacyUserSections.newRawTitle, input.newRaw),
      // The upgrade reason is a paraphrase of the limited context model, still treated as material and cannot be elevated to a naked instruction.
      ...(escalationActive && escalation?.reason
        ? [literalMessage('ESCALATION_REASON', escalation.reason)]
        : []),
      ...(anchorHints.length > 0 ? [anchorHintMessage(anchorHints)] : []),
      `${FULL_PROMPT_SPEC.titles.taskReminder}${PROMPT_RENDERING.titleSuffix}${PROMPT_RENDERING.bodySeparator}${revisionTask}`,
    ].join(PROMPT_RENDERING.sectionSeparator),
  });
  return withLengths(messages, system, input);
}

function containsNumberedItem(newRaw: string): boolean {
  return /(?<![\p{L}\p{N}])第\s*(?:\d{1,3}|[零〇一二三四五六七八九十百两]{1,5})\s*项/u.test(newRaw);
}

function containsStructuralLabel(newRaw: string): boolean {
  return /(?:进展|风险|下一步)/u.test(newRaw);
}

/** Only additional repair cycles are performed after mechanical rejection; the authoritative segments and the original NEW_RAW remain unchanged. */
export function buildFullRepairPrompt(
  original: BuiltFullPrompt,
  rejectedOutput: string,
  rejectionCode: string,
  input: FullRevisionPrompt,
): BuiltFullPrompt {
  const repairGuidance =
    FULL_PROMPT_SPEC.repairGuidance[rejectionCode as keyof typeof FULL_PROMPT_SPEC.repairGuidance];
  const messages: LlmMessage[] = [
    ...original.messages,
    ...(rejectedOutput ? [{ role: 'assistant' as const, content: rejectedOutput }] : []),
    {
      role: 'user',
      content: [
        `${legacyUserSections.patchRejectionTitle}:`,
        `${FULL_PROMPT_SPEC.repairPrefix}${rejectionCode}`,
        repairGuidance ?? FULL_PROMPT_SPEC.repairPrefix,
      ].join('\n'),
    },
  ];
  const repairAnchors = [
    ...relevantUniqueAnchors(input.formattedSnapshot, anchorEvidence(input)),
    ...uniqueTailAnchor(input.formattedSnapshot),
  ].filter((value, index, all) => all.indexOf(value) === index);
  if (repairAnchors.length > 0) {
    const last = messages.at(-1)!;
    messages[messages.length - 1] = {
      ...last,
      content: `${last.content}${PROMPT_RENDERING.sectionSeparator}${anchorHintMessage(repairAnchors)}`,
    };
  }
  return {
    messages,
    sectionLengths: {
      ...original.sectionLengths,
      repair: rejectionCode.length,
      rejected_output: rejectedOutput.length,
    },
  };
}

function anchorEvidence(input: FullRevisionPrompt): string {
  return `${input.rawHistory.slice(-240)}\n${input.newRaw}`;
}

function anchorHintMessage(anchors: readonly string[]): string {
  return [
    `${FULL_PROMPT_SPEC.titles.anchorHints}${PROMPT_RENDERING.titleSuffix}`,
    FULL_PROMPT_SPEC.anchorHintReminder,
    literalMessage('ANCHORS_JSON', JSON.stringify(anchors)),
  ].join(PROMPT_RENDERING.bodySeparator);
}

/** Only addition hints are allowed; a complete snapshot remains authoritative; the candidate must be the only, exact consecutive substring among them. */
export function relevantUniqueAnchors(base: string, newRaw: string): string[] {
  if (!base || !newRaw.trim()) return [];
  const terms = lexicalTerms(newRaw);
  const candidates = base
    .split(/\n+/u)
    .flatMap((line) => [line, ...(line.match(/[^。！？!?；;]+[。！？!?；;]?/gu) ?? [])])
    .map((value) => value.trim())
    .filter((value) => value.length >= 3 && value.length <= 160)
    .filter((value, index, all) => all.indexOf(value) === index)
    .filter((value) => base.indexOf(value) === base.lastIndexOf(value));
  return candidates
    .map((value) => ({
      value,
      score: [...lexicalTerms(value)].reduce(
        (sum, term) => sum + (terms.has(term) ? Math.min(term.length, 4) : 0),
        0,
      ),
    }))
    .filter((item) => item.score > 0)
    .sort((left, right) => right.score - left.score || left.value.length - right.value.length)
    .slice(0, 6)
    .map((item) => item.value);
}

function lexicalTerms(text: string): ReadonlySet<string> {
  const terms = new Set<string>();
  for (const run of text.match(/[\p{Script=Han}]+/gu) ?? []) {
    for (let index = 0; index < run.length - 1; index += 1) {
      terms.add(run.slice(index, index + 2));
    }
  }
  for (const token of text.toLocaleLowerCase().match(/[a-z][a-z0-9_-]+|\d+(?:\.\d+)?/gu) ?? []) {
    terms.add(token);
  }
  return terms;
}

function uniqueTailAnchor(base: string): string[] {
  const maximum = Math.min(200, base.length);
  for (let length = Math.min(24, maximum); length <= maximum; length += 8) {
    const candidate = base.slice(-length);
    if (base.indexOf(candidate) === base.lastIndexOf(candidate)) return [candidate];
  }
  return [];
}

function checkpointPrefix(system: string, checkpoint: FullCheckpoint): readonly LlmMessage[] {
  return [
    {
      role: 'system',
      content: system,
      ...(system === fixedFullSystem ||
      system.startsWith(fixedFullSystem + PROMPT_RENDERING.sectionSeparator)
        ? { cachePrefixLength: fixedFullSystem.length }
        : {}),
    },
    {
      role: 'user',
      content: literalMessage(legacyUserSections.rawHistoryTitle, checkpoint.rawHistory),
    },
    {
      role: 'assistant',
      content: literalMessage(
        legacyUserSections.formattedSnapshotTitle,
        checkpoint.formattedSnapshot,
      ),
    },
  ];
}

/** Consistent with the shared literal rules, but empty strings must also appear explicitly, supporting empty documents in the first round. */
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

function withLengths(
  messages: readonly LlmMessage[],
  system: string,
  input: FullRevisionPrompt,
): BuiltFullPrompt {
  return {
    messages,
    sectionLengths: {
      system: system.length,
      raw_history: input.rawHistory.length,
      formatted_snapshot: input.formattedSnapshot.length,
      new_raw: input.newRaw.length,
      total: messages.reduce((sum, message) => sum + message.content.length, 0),
    },
  };
}
