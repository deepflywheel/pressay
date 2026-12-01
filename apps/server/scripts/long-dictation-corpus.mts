export interface LongDictationCorpus {
  readonly minutes: 10 | 20;
  readonly segments: readonly string[];
  readonly spokenText: string;
  readonly expectations: readonly RegExp[];
  readonly forbidden: readonly string[];
}

const TOPICS = [
  '登录链路',
  '支付超时',
  '桌面版签名',
  '移动端待命',
  '回归测试',
  '供应商切换',
  '错误恢复',
  '数据迁移',
  '本地化',
  '可访问性',
] as const;

/** Each segment lasts approximately 30 seconds at a normal Chinese speaking speed; the long-distance corrections are intentionally placed towards the end of the segment. */
export function buildLongDictationCorpus(minutes: 10 | 20): LongDictationCorpus {
  const segmentCount = minutes * 2;
  const segments: string[] = [];
  const itemExpectations: RegExp[] = [];
  for (let index = 0; index < segmentCount; index += 1) {
    const ordinal = index + 1;
    const topic = TOPICS[index % TOPICS.length];
    if (index === 0) {
      segments.push(
        '这是一份发布复盘。先记录基线：桌面版发布日期是九月十八日，总预算是三十五万元，负责人是林然。后面我会按进展、风险和下一步来说。',
      );
      continue;
    }
    if (index === Math.floor(segmentCount * 0.55)) {
      segments.push(
        '回到最开头的基线，桌面版发布日期不是九月十八日，最终改成九月二十日。其他已经说过的进展和风险都不变，这只是对前文日期的修正。',
      );
      continue;
    }
    if (index === Math.floor(segmentCount * 0.75)) {
      segments.push(
        '再修正一个前面的数字，总预算从三十五万元改成三十二万元。这是已确认的最终数字，不要把这段修正说明写进正文。',
      );
      continue;
    }
    if (index === segmentCount - 2) {
      segments.push(
        '最后还有一项人员变更：前面的负责人林然改成周宁。这个修正要回填到最开头，不要在文末重复一遍。',
      );
      continue;
    }
    if (index === segmentCount - 1) {
      segments.push(
        '结论是本次发布可以继续推进，但必须先完成回归测试并观察百分之十的灰度流量。如果错误率高于百分之一，就暂停扩大范围，这是硬条件。',
      );
      continue;
    }
    itemExpectations.push(
      new RegExp(
        `(?:^|\\n+)第\\s*${String(ordinal)}\\s*项[\\s\\S]{0,180}不一定会影响发布[\\s\\S]{0,100}不能忽略[\\s\\S]{0,140}明天下午\\s*(?:3|三)\\s*点`,
        'u',
      ),
    );
    segments.push(
      `第${ordinal}项是${topic}。进展是核心路径已经完成，相关测试也在持续补充。` +
        `当前风险主要是边界条件还需覆盖，不一定会影响发布，但不能忽略。` +
        `下一步由对应负责人在明天下午三点前更新结果，然后再决定是否进入灰度。`,
    );
  }
  return {
    minutes,
    segments,
    spokenText: segments.join('\n'),
    expectations: [
      /(?:九月二十日|9\s*月\s*20\s*日)/u,
      /(?:三十二万元|32\s*万元)/u,
      /负责人(?:是|[:：])?周宁/u,
      /错误率/u,
      ...itemExpectations,
    ],
    forbidden: [
      '九月十八日',
      '9 月 18 日',
      '三十五万元',
      '35 万元',
      '负责人是林然',
      '负责人：林然',
      '不要把这段修正说明',
      '2023年',
      '2023 年',
      '\n进展\n\n风险\n\n下一步',
    ],
  };
}
