/**
 * 供应商热词预算。
 *
 * 词典在 0.8 起会被自动学习撑大，而各供应商的热词通道能力完全不同：把热词编码进
 * 连接地址或转义载荷的供应商，词表一大就会撞上条数上限与通道总长上限——那是连接
 * 直接失败，不是识别变差。因此裁剪必须落在 Adapter 这个唯一收口处，桌面与移动端
 * 都绕不过去。
 *
 * 超长词条一律**整条丢弃而不是截断**：截断会把 "DeepFlywheel Analytics" 变成
 * "DeepFlywheel Analyt" 并让模型照着这个错拼写输出，比不注入更糟。
 */

export interface TermBudget {
  /** 最多注入多少条。 */
  readonly maxTerms: number;
  /** 单条字符上限；超过即整条丢弃。 */
  readonly maxTermLength: number;
  /** 所有词条**开销**之和的上限，单位由 `measure` 决定。 */
  readonly maxTotalChars: number;
  /**
   * 一条词条按什么计费。
   *
   * `chars` 是字符数；`url-encoded` 是它**拼进查询串之后**的长度。两者对 ASCII 几乎
   * 相等，对中文差九倍：一个汉字 percent-encode 成 `%E4%B8%AD` 是 9 个字符。按字符
   * 计费的预算因此只对英文词典成立，而预算存在的理由恰恰是别让 URL 撑爆。
   */
  readonly measure?: 'chars' | 'url-encoded';
}

/** Soniox 的 context 在握手 JSON 里，宽松得多，但仍然不该无限长。 */
export const SONIOX_TERM_BUDGET: TermBudget = {
  maxTerms: 200,
  maxTermLength: 80,
  maxTotalChars: 8_000,
};

/** 百炼的 vocabulary 是加权词表，沿用既有的 2000 条上限与词形校验。 */
export const BAILIAN_TERM_BUDGET: TermBudget = {
  maxTerms: 2_000,
  maxTermLength: 80,
  maxTotalChars: 40_000,
};

export interface TermBudgetResult {
  /** 实际下发的词条，保持调用方给定的优先级顺序。 */
  readonly terms: string[];
  /** 被丢弃的条数。只用于计数诊断，调用方不得记录词形。 */
  readonly dropped: number;
}

/**
 * 按预算裁剪词表。输入必须已经按注入优先级排好序——本函数只做截断，不做排序。
 */
export function applyTermBudget(
  terms: readonly string[],
  budget: TermBudget,
): TermBudgetResult {
  // 词条在通道里的真实开销。`+ 3` 是它在 JSON 数组里的引号与逗号编码后的长度，
  // 一百条就是 300 个字符，不算进去的预算会系统性地低估。
  const costOf = (term: string): number =>
    budget.measure === 'url-encoded' ? encodeURIComponent(term).length + 3 : term.length;

  const seen = new Set<string>();
  const kept: string[] = [];
  let totalCost = 0;
  let dropped = 0;

  for (const raw of terms) {
    const term = raw.trim();
    if (!term) continue;

    // 归一化去重：取词那一处已经按归一化词形去过一次，这里只兜住存量数据里的重复。
    const key = term.normalize('NFKC').toLowerCase();
    if (seen.has(key)) continue;

    if (term.length > budget.maxTermLength) {
      dropped += 1;
      continue;
    }
    if (kept.length >= budget.maxTerms || totalCost + costOf(term) > budget.maxTotalChars) {
      dropped += 1;
      continue;
    }

    seen.add(key);
    kept.push(term);
    totalCost += costOf(term);
  }

  return { terms: kept, dropped };
}
