/**
 * Dictionary extraction evaluation set.
 *
 * Structural alignment: The minimum pair method for 0.7 Prompt is to provide a pair of "the target" and "similar but not the target" for each group.
 * "Both have the same surface editing form, the difference lies in whether they can tell the story of ASR noise."
 *
 * This test case originally asserted the use of local pure functions. After being moved to the server side and determined by the model, it was not removed—
 * Determine that it has changed from deterministic to non-deterministic, the baseline becomes more important, and it must be run on the real model: mock the model.
 * Evaluation cannot prove anything.
 */

export interface LexemeEvalCase {
  readonly name: string;
  readonly baseline: string;
  readonly final: string;
  /** Desired entries in the dictionary; an empty array indicates that this example should not generate any entries. */
  readonly expect: readonly string[];
}

export const LEXEME_EVAL_CASES: readonly LexemeEvalCase[] = [
  {
    name: '中文近音专名',
    baseline: '我们在非轮上做了实验',
    final: '我们在飞轮上做了实验',
    expect: ['飞轮'],
  },
  {
    name: '中文未登录专名，边界要从常用词里裁出来',
    baseline: '我们用普日赛写作',
    final: '我们用普瑞赛写作',
    expect: ['普瑞赛'],
  },
  {
    name: '改动落在专名首字',
    baseline: '商海是个好地方',
    final: '上海是个好地方',
    expect: ['上海'],
  },
  {
    name: '英文连写被听成两个词',
    baseline: 'I use press say every day',
    final: 'I use Pressay every day',
    expect: ['Pressay'],
  },
  {
    name: '中英混说里的英文专名',
    baseline: '这个功能用 fly wheel 实现',
    final: '这个功能用 Flywheel 实现',
    expect: ['Flywheel'],
  },
  {
    name: '英文词内插字母：拼写纠正，不是补写内容',
    baseline: '文档债：Control Plan 和实现漂移，这是 agent naive 项目最致命的债',
    final: '文档债：Control Plane 和实现漂移，这是 agent native 项目最致命的债',
    expect: ['Control Plane', 'agent native'],
  },
  {
    name: '去掉词中空格的合并纠正',
    baseline: '测试。YouTube 的 Web VTT 解析器实际失效。',
    final: '测试。YouTube 的 WebVTT 解析器实际失效。',
    expect: ['WebVTT'],
  },
  {
    name: '两个专名之间夹着常用词：是两处改动，不是一处',
    baseline: '普瑞塞和麦克疯',
    final: '普瑞赛和麦克风',
    expect: ['普瑞赛', '麦克风'],
  },
  {
    name: '同一个专名在一句里被纠正两次，仍然只入一个词',
    baseline: '非轮和非轮都对',
    final: '飞轮和飞轮都对',
    expect: ['飞轮'],
  },
  {
    name: '同一个词内部有两处误听',
    baseline: '买克疯很好',
    final: '麦克风很好',
    expect: ['麦克风'],
  },
  {
    name: '相邻常用词不得并入词条（本地方案做不到，这是搬到服务端要修好的）',
    baseline: '今天中国人民共和过成立了',
    final: '今天中国人民共和国成立了',
    expect: ['共和国'],
  },
  {
    name: '英文相邻常用词同样不得并入',
    baseline: 'use Control Plan doc daily',
    final: 'use Control Plane doc daily',
    expect: ['Control Plane'],
  },
  {
    name: '中文吞字与拉丁漏字是同一类噪声',
    baseline: '我在拼多买东西',
    final: '我在拼多多买东西',
    expect: ['拼多多'],
  },
  {
    name: '同样是孤立替换，但是措辞改写',
    baseline: '这个方案很好',
    final: '这个方案不错',
    expect: [],
  },
  {
    name: '同样是孤立替换，但换成了另一个词',
    baseline: '我们在飞船上做了实验',
    final: '我们在飞轮上做了实验',
    expect: [],
  },
  {
    name: '英文同义替换',
    baseline: 'make it quick',
    final: 'make it fast',
    expect: [],
  },
  {
    name: '整段重写',
    baseline: '今天的会议讨论了很多问题',
    final: '本次评审确认了三个方向并给出结论',
    expect: [],
  },
  {
    name: '只增删内容，不是纠错',
    baseline: '飞轮很好',
    final: '飞轮真的很好',
    expect: [],
  },
  {
    name: '常用词的近音修正对下一次口述没有价值',
    baseline: '他说得对',
    final: '她说得对',
    expect: [],
  },
  {
    name: '只改标点',
    baseline: '飞轮很好',
    final: '飞轮，很好',
    expect: [],
  },
  {
    name: '补写一个完整的词，不是听错',
    baseline: '上海是个好地方',
    final: '上海市是个好地方',
    expect: [],
  },
];
