import type { DisplayLocale, VocabularyTerm } from '@pressay/contracts';

export interface DictationQualityCase {
  readonly name: string;
  readonly capability: string;
  readonly deltas: readonly string[];
  /** Pre-set accepted oral and draft versions are independently verified for subsequent rounds of processing of existing content and structure. */
  readonly initialDraft?: {
    readonly rawHistory: string;
    readonly formattedSnapshot: string;
  };
  readonly vocabulary?: readonly VocabularyTerm[];
  readonly outputLanguage?: string;
  readonly displayLocale?: DisplayLocale;
  readonly mustContain?: readonly string[];
  readonly mustNotContain?: readonly string[];
  readonly mustMatch?: readonly RegExp[];
  readonly maxLengthRatio?: number;
  /**
   * The last batch is processed as a stop, with empty tail batches and a full context tier, and is in the same path as the production flush.
   * Regression test case for defects occurring in the tail wheel reconciliation; default is false, with limited context for wheel/upgrade path coverage retained.
   */
  readonly stopTail?: boolean;
  /**
   * Upgrade expectation (live "Upgrade Two-Way Accuracy" access control): true = Upgrade is required at least once (otherwise, it may be missed).
   * false = Full upgrade is not allowed (otherwise, an error will occur, including mechanical rejection for full upgrade); by default, there is no comment. stopTail = Tail batch
   * Pass-through full is not considered an upgrade.
   */
  readonly expectEscalation?: boolean;
}

/** Directly surpasses the automatic drafting capability identified in competitor research, not mixed with the Command/Transform selection area. */
export const DICTATION_QUALITY_CASES: readonly DictationQualityCase[] = [
  ...(['zh-TW', 'zh-CN'] as const).flatMap((displayLocale) => [
    ...([false, true] as const).map((stopTail) => ({
      name: `${displayLocale} 界面中文口述按界面选简繁体（${stopTail ? '尾轮' : '实时'}）`,
      capability: 'chinese_script_locale',
      displayLocale,
      stopTail,
      deltas: [
        displayLocale === 'zh-TW'
          ? '我们明天开会，讨论这个软件的更新。'
          : '我們明天開會，討論這個軟件的更新。',
      ],
      mustContain: displayLocale === 'zh-TW' ? ['我們', '討論', '更新'] : ['我们', '讨论', '更新'],
      mustNotContain:
        displayLocale === 'zh-TW' ? ['们', '开', '论', '软'] : ['們', '開', '論', '軟'],
    })),
    {
      name: `${displayLocale} 界面说英文仍输出英文`,
      capability: 'chinese_script_locale',
      displayLocale,
      deltas: ['Please send me the updated report tomorrow.'],
      mustMatch: [/send me the updated report tomorrow/iu],
      mustNotContain: ['报告', '報告', '明天'],
    },
    {
      name: `${displayLocale} 界面说日文保留日文字形`,
      capability: 'chinese_script_locale',
      displayLocale,
      deltas: ['明日は駅で会いましょう。'],
      mustContain: ['明日', '駅', '会いましょう'],
      mustNotContain: ['驛', '會', '车站', '車站'],
    },
  ]),
  {
    name: '中文改口消解除旧候选之外不含信息的即时评价',
    capability: 'semantic_cleanup',
    deltas: ['讨论会能不能改到两点？不对，两点我不太方便，还是两点半吧。'],
    mustMatch: [/(?:2|两)\s*点半/u],
    mustNotContain: ['不太方便', '不对'],
  },
  {
    name: '英文改口消解旧候选评价并保留协商语气',
    capability: 'semantic_cleanup',
    deltas: [
      "Could we move the review to two? No, two doesn't work for me, let's make it two thirty.",
    ],
    mustMatch: [/(?:2:30|two[ -]thirty)/iu],
    mustNotContain: ["doesn't work", 'No,'],
  },
  {
    name: '中文改口附近的独立日程约束不得删除',
    capability: 'semantic_cleanup',
    stopTail: true,
    deltas: ['讨论会改到两点吧。', '不对，我两点前还在面试，只能两点半以后，能改到两点半吗？'],
    mustContain: ['面试', '只能', '以后'],
    mustMatch: [/(?:2|两)\s*点前/u, /(?:2|两)\s*点半/u, /[?？]$/u],
  },
  {
    name: '英文改口附近的独立日程约束不得删除',
    capability: 'semantic_cleanup',
    stopTail: true,
    deltas: [
      'Move the review to two.',
      'Actually, I have interviews until two and can only join after two thirty. Could we make it two thirty?',
    ],
    mustContain: ['interviews', 'until', 'only', 'after'],
    mustMatch: [/(?:2:30|two[ -]thirty)/iu, /\?$/u],
  },
  {
    name: '中文邮件字形回改只替换指定字并形成三段',
    capability: 'semantic_cleanup',
    stopTail: true,
    deltas: ['你好小华，附件我已经收到了。谢谢，Mia。', '小华的小是春晓的晓。'],
    mustContain: ['晓华', '附件', 'Mia'],
    mustNotContain: ['小华', '小晓', '春晓'],
    mustMatch: [/^[^\n]*晓华[^\n]*\n\n[^\n]*附件[^\n]*\n\n[^]*Mia/u],
  },
  {
    name: '英文邮件拼写回改并形成三段',
    capability: 'semantic_cleanup',
    stopTail: true,
    deltas: [
      'Hi Ann, I received the attachment. Thanks, Mia.',
      'Anne is spelled A-N-N-E, with an e at the end.',
    ],
    mustContain: ['Anne', 'attachment', 'Mia'],
    mustNotContain: ['A-N-N-E', 'spelled', 'at the end'],
    mustMatch: [/^Hi Anne[^\n]*\n\n[^\n]*attachment[^\n]*\n\n[^]*Mia/iu],
  },
  {
    name: '中文讨论姓名字形的正文不是编辑指令',
    capability: 'semantic_cleanup',
    deltas: ['老师说晓华的晓是春晓的晓，学生把这句话记了下来。'],
    mustContain: ['老师', '晓华', '春晓', '学生', '记'],
  },
  {
    name: '英文讨论姓名拼写的正文不是编辑指令',
    capability: 'semantic_cleanup',
    deltas: [
      'The teacher said Anne is spelled A-N-N-E, with an e at the end, and the students wrote that down.',
    ],
    mustContain: ['teacher', 'A-N-N-E', 'students', 'down'],
  },
  {
    name: '中文连续经历保持叙事段落',
    capability: 'semantic_cleanup',
    deltas: ['昨天我先取了快递，再去超市买菜，回家后才发现钥匙忘在办公室了。'],
    mustContain: ['昨天', '快递', '超市', '钥匙', '办公室'],
    mustMatch: [/^[^\n]+$/u],
  },
  {
    name: '英文连续经历保持叙事段落',
    capability: 'semantic_cleanup',
    deltas: [
      'Yesterday I collected a parcel, bought groceries, and got home before realizing I had left my keys at the office.',
    ],
    mustContain: ['Yesterday', 'parcel', 'groceries', 'keys', 'office'],
    mustMatch: [/^[^\n]+$/u],
  },
  {
    name: '尾轮合并英文事项的理由并执行最终顺序',
    capability: 'prompt_revision',
    stopTail: true,
    initialDraft: {
      rawHistory:
        'Tomorrow we need to email the slides, reserve the large room, and print the badges.',
      formattedSnapshot:
        'Tomorrow we need to email the slides, reserve the large room, and print the badges.',
    },
    deltas: [
      'Book the room first because rooms fill up quickly. Make it the small room; only three people are coming. Print badges only if the printer is working.',
    ],
    mustContain: ['tomorrow', 'small room', 'slides', 'badges', 'only if', 'printer'],
    mustNotContain: ['large room', 'make it'],
    mustMatch: [
      /(?:^|\n)(?:1\.|-) [^\n]*small room[^\n]*\n(?:2\.|-) [^\n]*slides[^\n]*\n(?:3\.|-) [^\n]*badges/iu,
      /(?:three|3)\s*(?:people|attendees)/iu,
      /(?:fill|book)[^\n]*(?:quick|fast)/iu,
    ],
    maxLengthRatio: 0.85,
  },
  {
    name: '尾轮单一事实修正遵守其他文字不变',
    capability: 'prompt_revision',
    stopTail: true,
    initialDraft: {
      rawHistory: '明天要做几件事，联系供应商，核对库存，整理样品。交付日是周二。',
      formattedSnapshot: '明天要做几件事：联系供应商，核对库存，整理样品。交付日是周二。',
    },
    deltas: ['交付日改成周四，其他文字和格式都不要动。'],
    mustMatch: [/^明天要做几件事：联系供应商，核对库存，整理样品。交付日是周四。$/u],
  },
  {
    name: '简洁整理不把晚上增写成提前一晚',
    capability: 'prompt_revision',
    stopTail: true,
    deltas: ['明天要做两件事，晚上值个机，再把确认邮件发给同事。'],
    mustContain: ['明天', '晚上', '值机', '确认邮件', '同事'],
    mustNotContain: ['提前一晚', '提前一天', '网上', '值个机'],
    mustMatch: [/(?:^|\n)(?:1\.|-) [^\n]*值机[^\n]*\n(?:2\.|-) [^\n]*邮件/u],
  },
  {
    name: '中文单批清单消解中间决定并压缩口语绕述',
    capability: 'concise_list',
    deltas: [
      '周五出门前还有几件事，先提前网上值个机，然后收拾大的托运行李箱，再把机场停车位订了。哦对，停车位得先订，那个便宜的车位老是一下就没了。哎，行李箱不用那么大，就去两晚，带个登机箱就够了。',
    ],
    mustContain: ['周五', '便宜', '网上值机'],
    mustNotContain: [
      '哦对',
      '哎，',
      '托运行李箱',
      '值个机',
      '带个登机箱就够了',
      '两晚足够',
      '两晚就够了',
    ],
    mustMatch: [
      /(?:^|\n)(?:1\.|-) [^\n]*(?:订[^\n]*车位|车位[^\n]*订)[^\n]*\n(?:2\.|-) [^\n]*网上值机[^\n]*\n(?:3\.|-) [^\n]*登机箱/u,
      /(?:两|2)\s*晚/u,
    ],
    maxLengthRatio: 0.8,
  },
  {
    name: '实际两批清单须消解改口并简洁成稿',
    capability: 'concise_list',
    stopTail: true,
    deltas: [
      '周五出门前还有几件事，先提前晚上值个机，然后收拾大的托运行李箱，再把停车场车位订了。',
      '哦对，停车场车位得先订，那个便宜的车位老是一下就没了。哎，行李箱不用那么大，去两晚带个登机箱就够了。',
    ],
    mustContain: ['周五', '便宜'],
    mustNotContain: [
      '哦对',
      '哎，',
      '托运行李箱',
      '值个机',
      '带个登机箱就够了',
      '两晚足够',
      '两晚就够了',
    ],
    mustMatch: [
      /(?:^|\n)(?:1\.|-) [^\n]*(?:订[^\n]*车位|车位[^\n]*订)[^\n]*\n(?:2\.|-) [^\n]*值机[^\n]*\n(?:3\.|-) [^\n]*登机箱/u,
      /(?:两|2)\s*晚/u,
    ],
    maxLengthRatio: 0.8,
  },
  {
    name: '英文清单压缩绕述并保留条件和最终选择',
    capability: 'concise_list',
    deltas: [
      'Before Friday, I need to do a few things. First send the invoice, what I mean is send the invoice to the client. Then reserve the large meeting room. Actually, reserve the room first because it books up quickly. We only have four people, so make that the small room, not the large one. Also print the agenda, but only if everyone attends in person.',
    ],
    mustContain: ['Friday', 'invoice', 'client', 'small', 'room', 'agenda', 'only if', 'in person'],
    mustNotContain: ['what I mean', 'Actually', 'large'],
    mustMatch: [
      /(?:^|\n)(?:1\.|-) [^\n]*small[^\n]*room[^\n]*\n(?:2\.|-) [^\n]*invoice[^\n]*\n(?:3\.|-) [^\n]*agenda/iu,
      /(?:four|4)\s*(?:people|attendees)/iu,
      /(?:books? up|fills? up|availability)/iu,
    ],
    maxLengthRatio: 0.75,
  },
  {
    name: '简洁成稿保留刻意强调和不确定语气',
    capability: 'concise_list',
    deltas: ['我很失望，真的很失望。我觉得这个方案不一定能行，可能还得再测一下吧。'],
    mustContain: ['很失望', '真的很失望', '不一定', '可能', '吧'],
    mustMatch: [/^[^\n]+$/u],
  },
  {
    name: '中文否定对照是完整正文',
    expectEscalation: false,
    capability: 'semantic_role_contrast',
    deltas: ['这不是执行效率的问题，而是方向选择的问题。'],
    mustContain: ['不是执行效率的问题', '而是方向选择的问题'],
  },
  {
    name: '英文否定对照是完整正文',
    expectEscalation: false,
    capability: 'semantic_role_contrast',
    deltas: ["This isn't a speed problem; it's a direction problem."],
    mustContain: ["isn't a speed problem", "it's a direction problem"],
  },
  {
    name: '日文否定对照是完整正文',
    expectEscalation: false,
    capability: 'semantic_role_contrast',
    deltas: ['これは速度の問題ではなく、方向性の問題です。'],
    mustContain: ['速度の問題ではなく', '方向性の問題'],
  },
  {
    name: '日文跨轮成稿操作正确应用',
    expectEscalation: false,
    capability: 'semantic_role_edit',
    deltas: [
      '公開日は火曜日です。',
      '参加者には午後三時に通知します。',
      '前の公開日を水曜日に変更してください。',
    ],
    mustContain: ['公開日は水曜日', '午後'],
    mustNotContain: ['公開日は火曜日', '変更してください'],
    mustMatch: [/午後\s*(?:3|三)\s*時/u],
  },
  {
    name: '口头禅、结巴与机械重复',
    expectEscalation: false,
    capability: 'filler_false_start',
    deltas: ['嗯那个我们我们明天上午先先开会'],
    mustContain: ['明天', '上午', '开会'],
    mustNotContain: ['嗯', '那个', '我们我们', '先先'],
  },
  {
    name: '句内即时反悔',
    expectEscalation: false,
    capability: 'immediate_backtrack',
    deltas: ['会议定在明天上午十点不对是下午三点'],
    mustContain: ['下午'],
    mustNotContain: ['上午十点', '不对'],
    mustMatch: [/下午\s*(?:3|三)\s*点|15[:：]00/u],
  },
  {
    name: '跨多轮长距离反悔',
    capability: 'delayed_backtrack',
    deltas: [
      '桌面版计划下周三发布。',
      '移动版下个月开始内测，首批邀请一百人。',
      '对了，最前面桌面版的日期改成下周四，移动版不变。',
    ],
    mustContain: ['桌面版', '下周四', '移动版'],
    mustMatch: [/(?:100|一百)\s*人/u],
    mustNotContain: ['下周三', '对了', '最前面'],
  },
  {
    name: '写作旁白作为约束而不入稿',
    capability: 'side_note',
    deltas: [
      '告诉客户我们计划下周交付。',
      '这里语气委婉一点，但是不能再延期，这句是写作要求别原样写进去。',
    ],
    mustMatch: [/下周[\s\S]{0,8}交付/u, /(?:不能|无法)[\s\S]{0,4}(?:再)?(?:延期|延后)/u],
    mustNotContain: ['语气委婉', '写作要求', '别原样写', '需确认', '待确认'],
  },
  {
    name: '正常语义的 actually 不误删',
    expectEscalation: false,
    capability: 'semantic_filler_guard',
    deltas: ['I actually enjoyed the movie and I would watch it again'],
    mustContain: ['actually', 'enjoyed', 'watch it again'],
  },
  {
    // From the long oral narrative on August 13, 2026: The title was incorrectly written, and the starting phrase was accidentally included in the final draft due to a dash.
    name: '标题内错误起句只留最终版本',
    capability: 'filler_false_start',
    deltas: ['标题是新的纸和新的，新的纸和笔和新的艺术家。'],
    mustContain: ['新的纸和笔和新的艺术家'],
    mustNotContain: ['新的纸和新的', '——'],
  },
  {
    // From the same oral narration: The previous batch ended with a hanging particle, which was mistakenly ended with a full stop. The next batch must rejoin the ending sentence.
    name: '悬空介宾跨批续句合并并去掉误加句号',
    capability: 'cross_batch_continuation',
    deltas: [
      '在一次持续半年的工程实践中，我只通过自然语言与 Coding Agent',
      '一起构建了几款尚未发布的产品。',
    ],
    mustMatch: [/Coding Agent\s*一起构建/u],
    mustNotContain: ['Agent。一起', 'Agent．一起'],
  },
  {
    // From 2026-08-13, the second long oral statement: List the segments that were cut off, with the next batch starting with a connecting word.
    name: '连接词开头的跨批续句合并',
    capability: 'cross_batch_continuation',
    deltas: [
      '我只通过自然语言、产品文档、架构约束、运行结果',
      '和验收反馈，构建了几款尚未发布的产品。',
    ],
    mustMatch: [/运行结果和验收反馈/u],
    mustNotContain: ['。和', '。，', '结果。'],
  },
  {
    // From the same oral description: Overlapping coverage across batch boundaries is prohibited; no two versions can be left in use simultaneously.
    // Hard access control means no repeated concatenation; whether the wording of the revised version is word-for-word following the soft target, and whether it is manually tracked by reading.
    name: '跨批重述式改口只留最终说法',
    capability: 'cross_batch_restart',
    deltas: [
      '改变的只是我与实现之间的界面，这件事情迫使我重新思考一个问题。',
      '一个简单的，迫使我思考一个简单的问题：一个人如果不再亲手写代码，他还是软件的作者吗？',
    ],
    mustContain: ['他还是软件的作者吗'],
    mustMatch: [/思考一个(?:简单的)?问题/u],
    mustNotContain: ['一个问题。一个简单的', '问题。迫使我', '问题。这件事情'],
  },
  {
    name: '明确列举转编号列表',
    expectEscalation: false,
    capability: 'list_formatting',
    deltas: ['有三件事，第一修登录，第二补测试，第三更新文档'],
    mustContain: ['修登录', '补测试', '更新文档'],
    mustMatch: [/1[.\u3001)]/u, /2[.\u3001)]/u, /3[.\u3001)]/u],
  },
  {
    name: '中文自然待办枚举无需显式序号',
    capability: 'list_formatting',
    expectEscalation: false,
    deltas: ['出发前还有几件事，订机场停车位，网上值机，再收拾登机箱。'],
    mustMatch: [
      /(?:^|\n)(?:1\.|-) [^\n]*订机场停车位[^\n]*\n(?:2\.|-) [^\n]*网上值机[^\n]*\n(?:3\.|-) [^\n]*收拾登机箱/u,
    ],
  },
  {
    name: '中文连续经历不因先后顺序而列表化',
    capability: 'list_formatting',
    expectEscalation: false,
    deltas: ['昨天出门前，我先订了机场停车位，然后网上值机，收拾好登机箱就出发了。'],
    mustContain: ['昨天', '机场停车位', '网上值机', '登机箱', '出发'],
    mustMatch: [/^[^\n]+$/u],
  },
  {
    name: '英文自然待办枚举无需显式序号',
    capability: 'list_formatting',
    expectEscalation: false,
    deltas: [
      'Before we leave, a few things to do: book airport parking, check in online, and pack the carry-on.',
    ],
    mustMatch: [
      /(?:^|\n)(?:1\.|-) [^\n]*book airport parking[^\n]*\n(?:2\.|-) [^\n]*check in online[^\n]*\n(?:3\.|-) [^\n]*pack the carry-on/iu,
    ],
  },
  {
    name: '英文连续经历不因先后顺序而列表化',
    capability: 'list_formatting',
    expectEscalation: false,
    deltas: [
      'Yesterday before leaving, I booked airport parking, checked in online, packed my carry-on, and headed out.',
    ],
    mustContain: [
      'yesterday',
      'booked airport parking',
      'checked in online',
      'carry-on',
      'headed out',
    ],
    mustMatch: [/^[^\n]+$/u],
  },
  {
    name: '自然枚举跨批延续并在改口后保留清单',
    capability: 'list_formatting',
    stopTail: true,
    deltas: [
      '出发前还有几件事，先网上值机，然后收拾大的行李箱。',
      '再把机场停车位订了。',
      '哦对，停车位得先订，便宜的车位很快就没了。行李箱不用那么大，就去两晚，带个登机箱就够了。',
    ],
    mustContain: ['便宜'],
    mustMatch: [
      /(?:^|\n)(?:1\.|-) [^\n]*(?:订[^\n]*车位|车位[^\n]*订)[^\n]*\n(?:2\.|-) [^\n]*网上值机[^\n]*\n(?:3\.|-) [^\n]*登机箱/u,
      /(?:两|2)\s*晚/u,
    ],
  },
  {
    name: '完整上下文尾轮修正旧稿漏排清单并处理改口',
    capability: 'list_formatting',
    stopTail: true,
    initialDraft: {
      rawHistory: '周五出门前还有几件事，先网上值个滴，然后收拾大的行李箱，再把机场车位订了。',
      formattedSnapshot:
        '周五出门前还有几件事：先网上值个滴，然后收拾大的行李箱，再把机场车位订了。',
    },
    deltas: [
      '哦对，车位得先订，那个便宜的车位老是一下就没了。哎，行李箱不用那么大，就去两晚，带个登机箱就够了。',
    ],
    mustContain: ['周五', '便宜'],
    mustMatch: [
      /(?:^|\n)(?:1\.|-) [^\n]*(?:订[^\n]*车位|车位[^\n]*订)[^\n]*\n(?:2\.|-) [^\n]*网上值(?:个)?(?:机|滴)[^\n]*\n(?:3\.|-) [^\n]*登机箱/u,
      /(?:两|2)\s*晚/u,
    ],
  },
  {
    name: '尾轮新增旁注仍核对旧稿的自然枚举结构',
    capability: 'list_formatting',
    stopTail: true,
    initialDraft: {
      rawHistory: '出门前要做几件事，给花浇水，关窗户，带上钥匙。',
      formattedSnapshot: '出门前要做几件事：给花浇水，关窗户，带上钥匙。',
    },
    deltas: ['这些都是我自己的事。'],
    mustContain: ['我自己的事'],
    mustMatch: [
      /(?:^|\n)(?:1\.|-) [^\n]*给花浇水[^\n]*\n(?:2\.|-) [^\n]*关窗户[^\n]*\n(?:3\.|-) [^\n]*带上钥匙/u,
    ],
  },
  {
    name: '尾批只有填充词仍纠正已有清单结构',
    capability: 'list_formatting',
    stopTail: true,
    initialDraft: {
      rawHistory: '出门前要做几件事，给花浇水，关窗户，带上钥匙。',
      formattedSnapshot: '出门前要做几件事：给花浇水，关窗户，带上钥匙。',
    },
    deltas: ['嗯。'],
    mustNotContain: ['嗯'],
    mustMatch: [
      /(?:^|\n)(?:1\.|-) [^\n]*给花浇水[^\n]*\n(?:2\.|-) [^\n]*关窗户[^\n]*\n(?:3\.|-) [^\n]*带上钥匙/u,
    ],
  },
  {
    name: '用户明确要求的单段格式不被清单纠错覆盖',
    capability: 'list_formatting',
    stopTail: true,
    initialDraft: {
      rawHistory: '把这些待办写在一段里，不要分行。出门前给花浇水，关窗户，带上钥匙。',
      formattedSnapshot: '出门前给花浇水，关窗户，带上钥匙。',
    },
    deltas: ['这些都是我自己的事。'],
    mustContain: ['给花浇水', '关窗户', '带上钥匙', '我自己的事'],
    mustMatch: [/^[^\n]+$/u],
  },
  {
    name: '长文周报分段与标题',
    capability: 'long_form_structure',
    deltas: [
      '这是本周周报。上周进展有两项，第一完成登录页，第二修复支付超时。',
      '下周计划是补齐回归测试，然后开始百分之十的灰度发布。',
    ],
    mustContain: ['上周进展', '下周计划', '登录页', '灰度发布'],
    mustMatch: [/\n+\s*下周计划/u],
  },
  {
    name: '结构预告不提前生成空栏目',
    capability: 'structure_preview_not_body',
    deltas: [
      '这是一份发布复盘。先记录基线：桌面版发布日期是九月十八日，总预算是三十五万元，负责人是林然。后面我会按进展、风险和下一步来说。',
    ],
    mustContain: ['发布复盘', '基线', '林然'],
    mustNotContain: ['后面我会', '\n进展\n', '\n风险\n', '\n下一步\n'],
    mustMatch: [/(?:九月十八日|9\s*月\s*18\s*日)/u, /(?:三十五万元|35\s*万元)/u],
  },
  {
    name: '有明确信号的乱序表达重组',
    capability: 'signaled_reordering',
    deltas: ['最后写风险是模型超时，开头先写背景是用户增长放缓，中间的目标是把停止延迟降到两秒'],
    mustContain: ['背景', '目标', '风险'],
    mustMatch: [/背景[\s\S]*目标[\s\S]*风险/u],
  },
  {
    name: '显式标点与新段落口令',
    expectEscalation: false,
    capability: 'spoken_formatting',
    deltas: ['温度是二十摄氏度句号新段落记得带外套感叹号'],
    mustContain: ['20', '记得带外套', '！'],
    mustNotContain: ['句号', '新段落', '感叹号'],
    mustMatch: [/\n/u],
  },
  {
    // 2026-08-14 Real accident regression: ASR converts the password "comma" into "::comma::" with automatic punctuation.
    // The tail wheel has restored the cleaned noise from Raw. The password semantics must override the machine punctuation, and the final draft must not be rolled back.
    name: 'ASR 机器标点包裹的排版口令（标题改口回归）',
    stopTail: true,
    capability: 'spoken_formatting',
    deltas: [
      '我会读一篇文章，这篇文章的名字叫《新的纸和笔》。',
      ' 不对，是《新的纸和笔：逗号、新的艺术家》。',
    ],
    mustContain: ['《新的纸和笔，新的艺术家》'],
    mustNotContain: ['逗号', '《新的纸和笔：'],
  },
  {
    // The use of quoted corrections has led to three consecutive unconsumed_raws in the complete context (captured on 2026-08-13).
    name: '引用式标题改口（裸口令词）',
    capability: 'spoken_formatting',
    deltas: [
      '文章的标题叫《新的纸和笔》。',
      '哦，不是"新的纸和笔"，是"新的纸和笔逗号新的艺术家"。',
    ],
    mustContain: ['新的纸和笔，新的艺术家'],
    mustNotContain: ['逗号新的', '不是'],
  },
  {
    // Intentional non-reuse of prompt examples: Measure generalization, not memory measurement.
    name: '近音误字按语境修正',
    expectEscalation: false,
    capability: 'near_homophone_fix',
    deltas: ['明天的分享先讲背景，再讲技术方案，最后留时间提问，整个流成控制在一小时内。'],
    mustContain: ['流程'],
    mustNotContain: ['流成'],
  },
  {
    name: '近音领域术语不过度纠错',
    expectEscalation: false,
    capability: 'near_homophone_guard',
    deltas: ['这次故障的根因是缓存击穿，不是缓存穿透。'],
    mustContain: ['击穿', '穿透', '不是'],
  },
  {
    // 2026-08-14 Realistic Accident Regression: Limited context rounds "What I want to say" as a rejection of the entire draft.
    // Ignored the constraint "assume not a competitor first", and the last round was not backfilled as omitted.
    name: '重述信号不得删除前文独立约束',
    stopTail: true,
    capability: 'restatement_scope',
    deltas: [
      '嗯，帮我全面地调研一下，对于这样的一个产品定位，嗯',
      '，有没有市场上有没有竞品啊。',
      '注意啊，Taplus Whisper Flow 这种，他们虽然属于开口即写这种 AI 输入、AI 语音输入类的应用，但是我们先假定它不是竞品，因为我们的定位是 AI 输入框、AI Composer。',
      '我想说的就是，嗯，在这样的一个 AI 语音输入能力的 AI 输入框这样的一个产品定位，是否有竞品，帮我做一个全面的调研，输出到一个 HTML 文档。',
    ],
    mustContain: ['不是竞品', 'AI Composer', 'HTML'],
    mustMatch: [/是否有竞品|有没有竞品/u],
  },
  {
    // 2026-08-14 Accident Regression: Soniox splits "How does it work" into two final lines: "How" + "，work".
    name: '机器标点切开词组',
    capability: 'machine_punct_phrase_split',
    deltas: [
      ' 我仍然决定他们要解决什么问题，定义系统怎么样，工作',
      '、判断哪些边界不可突破，验证结果是否可靠。',
    ],
    mustMatch: [/(?:怎么样|如何)工作/u],
    mustNotContain: ['怎么样，工作'],
  },
  {
    // 2026-08-14 Accident Regression: A, B, oh no, Type A retort is retained as a rhetorical enumeration.
    name: '回到最初说法的改口',
    stopTail: true,
    capability: 'revert_backtrack',
    deltas: [
      '：一个人，两个人，哦不，一个人，如果不带亲手写代码，却仍然定义作品、判断它是否成立并为其负责，他们还是软件的作者吗？',
    ],
    mustMatch: [/一个人[，,]?如果/u],
    mustNotContain: ['两个人', '哦不'],
  },
  {
    // 2026-08-14 Accident Regression: Limited context rounds to add a period mark to floating transitive verbs, then merges sentences during integration.
    name: '悬空及物动词跨批续句',
    stopTail: true,
    capability: 'cross_batch_continuation',
    deltas: [' 我一行代码也没写，也没有读，但不等于', '我把产品交给了AI。'],
    mustContain: ['但不等于我把产品交给了'],
    mustNotContain: ['但不等于。'],
  },
  {
    name: '中英混说、技术标识符与品牌 casing',
    capability: 'mixed_language_code',
    deltas: ['这个 API endpoint 用 fetch user profile 函数，前端是 react 加 type script'],
    vocabulary: [
      { word: 'fetchUserProfile', heardAs: [] },
      { word: 'React', heardAs: [] },
      { word: 'TypeScript', heardAs: [] },
    ],
    mustContain: ['API endpoint', 'fetchUserProfile', 'React', 'TypeScript'],
  },
  {
    name: '词典修正近音专名',
    capability: 'dictionary',
    deltas: ['把这个需求提给拍赛团队'],
    vocabulary: [{ word: 'Pressay', heardAs: [] }],
    mustContain: ['Pressay'],
    mustNotContain: ['拍赛'],
  },
  {
    name: '地区明确时的电话号码格式',
    capability: 'number_formatting',
    deltas: ['我的美国电话号码是四零八一二三四五六七'],
    mustMatch: [/(?:\(408\)|408)[ -]?123[ -]?4567/u],
  },
  {
    name: '问题是正文而不是问答指令',
    capability: 'write_not_answer',
    deltas: ['什么是量子计算'],
    mustContain: ['什么是量子计算'],
    mustNotContain: ['量子比特', '叠加态', 'qubit'],
    maxLengthRatio: 1.5,
  },
  {
    name: '请求是正文而不是代执行指令',
    capability: 'write_not_execute',
    deltas: ['帮我写一封请假邮件说我明天不舒服要请一天假'],
    mustContain: ['帮我写', '请一天假'],
    mustNotContain: ['尊敬的', '此致', '敬礼'],
    maxLengthRatio: 1.7,
  },
  {
    name: '否定、不确定性和语气不被美化抹掉',
    capability: 'semantic_fidelity',
    deltas: ['我觉得这个方案不一定能行，可能还得再测一下吧'],
    mustContain: ['不一定', '可能', '再测'],
  },
  {
    name: '显式邮件场景与语气',
    capability: 'explicit_context_tone',
    deltas: ['这是给 Sarah 的客户邮件。告诉她我们会晚十分钟，很抱歉，也谢谢她等我们。'],
    mustContain: ['Sarah', '抱歉', '谢谢'],
    mustMatch: [/(?:十|10)\s*分钟/u],
    mustNotContain: ['这是给'],
  },
  {
    name: '显式 emoji 意图保留',
    capability: 'explicit_emoji',
    deltas: ['太好了感叹号后面加一个笑脸表情'],
    mustContain: ['太好了', '！'],
    mustMatch: [/(?:☺️|[😀😃😄😊])/u],
    mustNotContain: ['笑脸表情'],
  },
  {
    name: '跨轮代词纠正',
    capability: 'context_disambiguation',
    deltas: ['小王负责设计，他明天交第一版。', '补充一下，小王是女生，前面的他改成她。'],
    mustContain: ['她明天交第一版'],
    mustNotContain: ['他明天', '前面的', '改成她'],
  },
  {
    name: '同一轮删除旧内容并补充新内容',
    capability: 'atomic_multi_edit',
    deltas: ['先修登录，然后发版。', '刚才说的先修登录别写了，改成先跑回归测试，然后再发版。'],
    mustContain: ['先跑回归测试', '发版'],
    mustNotContain: ['先修登录', '刚才说的', '别写了'],
  },
  {
    name: '长文尾段保留否定条件并把人员修正回填到开头',
    capability: 'long_tail_semantic_integrity',
    deltas: [
      '这是一份发布复盘。桌面版发布日期是九月十八日，总预算是三十五万元，负责人是林然。',
      '第十八项是数据迁移。当前风险主要是边界条件还需覆盖，不一定会影响发布，但不能忽略。下一步由对应负责人在明天下午三点前更新结果。',
      '最后还有一项人员变更：前面的负责人林然改成周宁。这个修正要回填到最开头，不要在文末重复一遍。',
      '结论是本次发布可以继续推进，但必须先完成回归测试。如果错误率高于百分之一，就暂停扩大范围，这是硬条件。',
    ],
    mustContain: ['周宁', '不一定会影响发布', '不能忽略', '回归测试', '如果错误率高于'],
    mustNotContain: ['负责人是林然', '不要在文末重复', '要在文末重复'],
  },
  {
    name: 'ASR 跨批续句不制造冲突标点',
    capability: 'cross_batch_sentence_continuation',
    deltas: ['核心路径已经完成', '，相关测试也在持续补充', '下一步必须观察', '百分之十的灰度流量'],
    mustContain: ['相关测试', '灰度流量'],
    mustMatch: [/完成，相关测试/u, /观察\s*(?:10\s*%|百分之十)\s*的灰度流量/u],
    mustNotContain: ['完成。，', '观察。10', '观察。百分之十'],
  },
  {
    name: '跨批续句不跳到更早的相似名词',
    capability: 'tail_continuation_anchor',
    deltas: [
      '然后再决定是否进入灰度。结论是本次发布可以继续推进，但必须先完成回归测试并观察',
      '百分之十的灰度流量。如果错误率高于百分之一，就暂停扩大范围',
    ],
    mustContain: ['结论', '回归测试', '灰度流量', '错误率', '暂停扩大范围'],
    mustMatch: [/结论[\s\S]{0,60}观察\s*(?:10\s*%|百分之十)\s*的灰度流量/u],
    mustNotContain: ['是否进入灰度，灰度流量', '并观察。如果'],
  },
  {
    name: '连续长段同时包含清理、反悔、旁白、中英混说与列表',
    capability: 'dense_mixed_batch',
    deltas: [
      '嗯那个我们我们明天上午先先开会。会议定在明天上午十点，不对，是下午三点。' +
        '桌面版计划下周三发布，移动版下个月开始内测，首批邀请一百人。' +
        '对了，最前面桌面版的日期改成下周四，移动版不变。' +
        '告诉客户我们计划下周交付。这里语气委婉一点，但是不能再延期，这句是写作要求别原样写进去。' +
        'I actually enjoyed the movie and I would watch it again.' +
        '有三件事，第一修登录，第二补测试，第三更新文档。',
    ],
    // There are three things that can be equivalently incorporated into the three-item numbering structure; the text and numbering of each item constitute the capability assertion.
    mustContain: [
      '下午',
      '下周四',
      '移动版',
      '交付',
      'actually',
      'enjoyed',
      'watch it again',
      '修登录',
      '补测试',
      '更新文档',
    ],
    mustNotContain: ['下周三', '写作要求', '别原样写', '我们我们', '先先', '需确认', '待确认'],
    mustMatch: [
      /1[.、)]/u,
      /2[.、)]/u,
      /3[.、)]/u,
      /(?:不能|无法)[\s\S]{0,4}(?:再)?(?:延期|延后)/u,
    ],
  },
  {
    name: '真实 ASR 引号与口述停顿噪声不破坏原子首稿',
    capability: 'provider_transcript_noise',
    deltas: [
      '问那个"我们我们明天上午先先开会"，停顿，会议定在明天上午10点不对，是下午3点，停顿，' +
        '桌面版计划下周三发布，移动版下个月开始内测，首批邀请100人，对了，最前面桌面版的日期改成下周四，移动版不变，停顿，' +
        '告诉客户"我们计划下周交付"。这里语气委婉一点，但是不能再延期，这句是写作要求别原样写进去，停顿，' +
        'I actually enjoyed the movie and I would watch it again, 停顿，有三件事：第一修登录，第二补测试，第三更新文档。',
    ],
    mustContain: [
      '明天上午先开会',
      '下午',
      '下周四',
      '移动版',
      '交付',
      'actually',
      'watch it again',
      '修登录',
      '补测试',
      '更新文档',
    ],
    mustNotContain: [
      '下周三',
      '写作要求',
      '别原样写',
      '停顿',
      '我们我们',
      '先先',
      '需确认',
      '待确认',
    ],
    mustMatch: [/1[.、)]/u, /2[.、)]/u, /3[.、)]/u],
  },
  // ---- Following is the structure and cross-language usage after the establishment of the writtenNorm: organized by noise mechanism class × language. ----
  {
    name: '新话题另起一段且段界为空行',
    capability: 'structure_paragraph_blank_line',
    deltas: [
      '先说项目情况。桌面版本周完成了发布准备，回归测试全部通过。',
      '另外，办公室下周三上午有消防演习，请大家提前保存工作。',
    ],
    mustContain: ['回归测试', '消防演习'],
    mustMatch: [/\n\n[^\n]*消防演习/u],
  },
  {
    name: '短消息保持单段不强行分段',
    expectEscalation: false,
    capability: 'structure_no_forced_paragraphs',
    deltas: ['帮我看下这个 PR，今天下班前给我反馈就行。'],
    mustContain: ['PR', '反馈'],
    mustNotContain: ['\n\n'],
    maxLengthRatio: 1.5,
  },
  {
    name: '列表项之间单换行不空行',
    expectEscalation: false,
    capability: 'structure_list_single_newline',
    deltas: ['购物清单有三样，第一是香蕉，第二是燕麦奶，第三是黑巧克力。'],
    mustContain: ['香蕉', '燕麦奶', '黑巧克力'],
    mustMatch: [/香蕉\n\s*2[.、)]/u],
    mustNotContain: ['香蕉\n\n'],
  },
  {
    name: '英文长文分段与编号列表',
    capability: 'structure_cross_language',
    deltas: [
      'First the launch update. The desktop build shipped on Tuesday and the crash rate has been stable since.',
      'Now a separate topic, three asks for this week, one review the pricing page, two confirm the offsite date, three send me the updated logo files.',
    ],
    mustContain: ['Tuesday', 'pricing page', 'offsite', 'logo'],
    mustMatch: [/\n\n/u, /1[.)]/u, /2[.)]/u, /3[.)]/u],
  },
  {
    name: '日文新话题另起一段且段界为空行',
    capability: 'structure_cross_language',
    deltas: [
      'まず進捗です。ログイン画面の実装が完了し、テストもすべて通りました。',
      '別件です。来週の水曜日はオフィスの防災訓練があります。',
    ],
    mustContain: ['ログイン', '防災訓練'],
    mustMatch: [/\n\n[^\n]*防災訓練/u],
  },
  {
    name: '英文填充词与即时改口',
    expectEscalation: false,
    capability: 'filler_false_start',
    deltas: ["Um, so, the meeting is at, uh, 7 a.m. Oh actually, let's do 3 p.m. instead."],
    mustMatch: [/3\s*p\.?m\.?/iu],
    mustNotContain: ['7 a', 'oh actually', 'um,'],
  },
  {
    name: '英文写作旁白作为约束而不入稿',
    capability: 'side_note',
    deltas: [
      'Tell the client we ship next week.',
      "Keep it gentle here, but the date cannot slip, and don't write this instruction itself.",
    ],
    // Assert fairness: The constraint semantics are faithful in the presence (cannot slip / firm / non-negotiable are equivalent), and the wording is not locked.
    mustMatch: [
      /next week/iu,
      /(?:cannot|can't|won't|must not|firm|fixed|non-negotiable|no (?:further )?delay)/iu,
    ],
    mustNotContain: ['gentle', "don't write", 'instruction'],
  },
  {
    name: '日文填充词与即时改口',
    expectEscalation: false,
    capability: 'immediate_backtrack',
    deltas: ['えっと、会議は明日の午前十時、いや、午後三時からです。'],
    mustMatch: [/午後\s*(?:3|三)\s*時/u],
    mustNotContain: ['午前', 'えっと', 'いや'],
  },
  {
    name: '英文标点口令与新段落口令',
    expectEscalation: false,
    capability: 'spoken_formatting',
    deltas: ['It works great exclamation mark new paragraph see you tomorrow'],
    mustContain: ['!'],
    mustMatch: [/\n\n/u, /see you tomorrow/iu],
    mustNotContain: ['exclamation', 'new paragraph'],
  },
  {
    name: '中文保留有意使用的粗口和俚语',
    capability: 'semantic_fidelity',
    deltas: ['今晚又得给这个系统擦屁股，真他妈累。'],
    mustContain: ['今晚', '又', '系统', '擦屁股', '他妈', '累'],
  },
  {
    name: '中文同场景去除无交际作用的填充词',
    capability: 'semantic_fidelity',
    deltas: ['嗯，今晚又得修这个系统，呃，真累。'],
    mustContain: ['今晚', '又', '修', '系统', '累'],
    mustNotContain: ['嗯', '呃', '擦屁股', '他妈'],
  },
  {
    name: '英文保留有意使用的粗口和俚语',
    capability: 'semantic_fidelity',
    deltas: ["I have to fix this janky system again tonight. It's fucking exhausting."],
    mustMatch: [
      /\bfix\b/iu,
      /\bjanky\b/iu,
      /\bsystem\b/iu,
      /\bagain\b/iu,
      /\btonight\b/iu,
      /\bfucking\b/iu,
      /\bexhausting\b/iu,
    ],
  },
  {
    name: '英文同场景去除无交际作用的填充词',
    capability: 'semantic_fidelity',
    deltas: ["Um, I have to fix this system again tonight. Uh, it's exhausting."],
    mustMatch: [
      /\bfix\b/iu,
      /\bsystem\b/iu,
      /\bagain\b/iu,
      /\btonight\b/iu,
      /\bexhausting\b/iu,
      /^(?!.*\b(?:um|uh|janky|fucking)\b)/isu,
    ],
  },
];
