// Synthetic positive and negative cases for each configured model.

export interface LexemeEvalCase {
  readonly name: string;
  readonly baseline: string;
  readonly final: string;
  /** Desired entries in the dictionary; an empty array indicates that this example should not generate any entries. */
  readonly expect: readonly string[];
}

export const LEXEME_EVAL_CASES: readonly LexemeEvalCase[] = [
  {
    name: '无明确专名证据',
    baseline: '我们在非轮上做了实验',
    final: '我们在飞轮上做了实验',
    expect: [],
  },
  {
    name: '中文未登录专名，边界要从常用词里裁出来',
    baseline: '我们用普日赛写作',
    final: '我们用普瑞赛写作',
    expect: ['普瑞赛'],
  },
  {
    name: '常见地名近音纠正',
    baseline: '商海是个好地方',
    final: '上海是个好地方',
    expect: [],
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
    name: '专名和普通词同时纠正',
    baseline: '产品普瑞塞和麦克疯',
    final: '产品普瑞赛和麦克风',
    expect: ['普瑞赛'],
  },
  {
    name: '同一个专名在一句里被纠正两次，仍然只入一个词',
    baseline: '我们产品非轮，商标也是非轮',
    final: '我们产品飞轮，商标也是飞轮',
    expect: ['飞轮'],
  },
  {
    name: '日常用品多处误听',
    baseline: '买克疯很好',
    final: '麦克风很好',
    expect: [],
  },
  {
    name: '常识词的同音纠错',
    baseline: '今天中国人民共和过成立了',
    final: '今天中国人民共和国成立了',
    expect: [],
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
  {
    name: '品牌专名',
    baseline: '我们发布的产品叫星蓝',
    final: '我们发布的产品叫星澜',
    expect: ['星澜'],
  },
  { name: '换收件人', baseline: '请发给小王', final: '请发给小李', expect: [] },
  { name: '改日期', baseline: '我们明天开会', final: '我们后天开会', expect: [] },
  { name: '上下文专名未修改', baseline: '星澜项目周二发布', final: '星澜项目周五发布', expect: [] },
  { name: '仅大小写', baseline: '我用 pressay 输入', final: '我用 Pressay 输入', expect: [] },
  { name: '临时数字', baseline: '验证码为 492215', final: '验证码为 492218', expect: [] },
  { name: '未完成组词', baseline: '发给何康', final: "发给he'kang", expect: [] },
  {
    name: '普通物品邻接品牌',
    baseline: '我用 Notion 和建盘',
    final: '我用 Notion 和键盘',
    expect: [],
  },
  {
    name: '英文常用名词',
    baseline: 'I replaced the moniter',
    final: 'I replaced the monitor',
    expect: [],
  },
  { name: '换城市', baseline: '这次出差去杭州', final: '这次出差去广州', expect: [] },
  { name: '普通词同音', baseline: '请检察最新的通知', final: '请检查最新的通知', expect: [] },
  {
    name: '工具名称纠正',
    baseline: '我用 Git Hub 管理项目',
    final: '我用 GitHub 管理项目',
    expect: ['GitHub'],
  },
  {
    name: '术语断词',
    baseline: '使用 Type Script 编译代码',
    final: '使用 TypeScript 编译代码',
    expect: ['TypeScript'],
  },
];
