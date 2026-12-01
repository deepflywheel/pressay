const NUMBERED_ITEM_PATTERN =
  /(?<![\p{L}\p{N}])第\s*(\d{1,3}|[零〇一二三四五六七八九十百两]{1,5})\s*项(?:\s*(?:是|为|[:：]))?\s*([^\s。；，,：:\n]{1,32})/gu;

/** Final surface quality access control shared by real-person/model probes; errors should be readable, and the main text remains in the local report. */
export function dictationOutputViolations(source: string, result: string): string[] {
  const violations: string[] = [];
  if (/\n\s*[，,；;：:。！？!?]/u.test(result)) violations.push('存在行首孤立标点');
  if (/[。！？.!?]\s*[，,；;]/u.test(result)) violations.push('存在冲突的句间标点');

  const repeated = /([\p{Script=Han}]{3,16})\1/u.exec(result);
  if (repeated && !source.includes(repeated[0])) {
    violations.push(`存在模型新增的机械重复「${repeated[0]}」`);
  }

  const leakedMetaTails = [
    '进展、风险和下一步',
    '是对前文日期的修正',
    '对前文日期的修正',
    '进正文',
    '风险都不变',
    '重复一遍',
  ];
  for (const fragment of leakedMetaTails) {
    if (result.includes(fragment)) violations.push(`存在写作旁白尾片段「${fragment}」`);
  }

  const sourceItems = [...source.matchAll(NUMBERED_ITEM_PATTERN)];
  for (const [index, match] of sourceItems.entries()) {
    const ordinal = parseOrdinal(match[1]!);
    const topic = match[2]!;
    const sourceStart = match.index ?? 0;
    const sourceEnd = sourceItems[index + 1]?.index ?? source.length;
    const sourceContent = source.slice(sourceStart + match[0].length, sourceEnd);
    const marker = numberedItemRegExp(ordinal, topic).exec(result);
    if (!marker || marker.index === undefined) {
      violations.push(`缺少第 ${String(ordinal)} 项「${topic}」`);
      continue;
    }
    const structuralLabels = ['进展', '风险', '下一步'] as const;
    const requiredLabels = structuralLabels.filter((label) => sourceContent.includes(label));
    if (requiredLabels.length >= 2 && marker.index > 0 && result[marker.index - 1] !== '\n') {
      violations.push(`第 ${String(ordinal)} 项没有另起一行`);
    }
    const tail = result.slice(marker.index + marker[0].length);
    const nextMarker =
      /(?<![\p{L}\p{N}])第\s*(?:\d{1,3}|[零〇一二三四五六七八九十百两]+)\s*项/gu.exec(tail);
    const resultContent = tail.slice(0, nextMarker?.index ?? tail.length);
    for (const label of requiredLabels) {
      const sourceCount = occurrences(sourceContent, label);
      const resultCount = occurrences(resultContent, label);
      if (resultCount === 0) violations.push(`第 ${String(ordinal)} 项缺少${label}`);
      else if (resultCount > sourceCount) violations.push(`第 ${String(ordinal)} 项重复${label}`);
    }
    const sourceOrder = requiredLabels
      .slice()
      .sort((left, right) => sourceContent.indexOf(left) - sourceContent.indexOf(right));
    const resultOrder = requiredLabels
      .filter((label) => resultContent.includes(label))
      .sort((left, right) => resultContent.indexOf(left) - resultContent.indexOf(right));
    if (sourceOrder.length >= 2 && sourceOrder.join('|') !== resultOrder.join('|')) {
      violations.push(`第 ${String(ordinal)} 项的结构标签顺序错误`);
    }
  }
  return [...new Set(violations)];
}

function numberedItemRegExp(ordinal: number, topic: string): RegExp {
  const alternatives = [String(ordinal), chineseInteger(ordinal)]
    .filter((value, index, all) => all.indexOf(value) === index)
    .map(escapeRegExp)
    .join('|');
  return new RegExp(
    `(?<![\\p{L}\\p{N}])第\\s*(?:${alternatives})\\s*项(?:\\s*(?:是|为|[:：]))?\\s*${escapeRegExp(topic)}`,
    'u',
  );
}

function parseOrdinal(value: string): number {
  if (/^\d+$/u.test(value)) return Number(value);
  const digits: Readonly<Record<string, number>> = {
    零: 0,
    〇: 0,
    一: 1,
    二: 2,
    两: 2,
    三: 3,
    四: 4,
    五: 5,
    六: 6,
    七: 7,
    八: 8,
    九: 9,
  };
  if (value === '十') return 10;
  if (value === '百') return 100;
  const hundredIndex = value.indexOf('百');
  const hundreds = hundredIndex >= 0 ? (digits[value[hundredIndex - 1]!] ?? 1) * 100 : 0;
  const belowHundred = hundredIndex >= 0 ? value.slice(hundredIndex + 1) : value;
  const tenIndex = belowHundred.indexOf('十');
  const tens =
    tenIndex >= 0 ? (tenIndex === 0 ? 1 : (digits[belowHundred[tenIndex - 1]!] ?? 0)) * 10 : 0;
  const onesText = tenIndex >= 0 ? belowHundred.slice(tenIndex + 1) : belowHundred;
  const ones =
    [...onesText]
      .reverse()
      .map((character) => digits[character])
      .find((number) => number !== undefined) ?? 0;
  return hundreds + tens + ones;
}

function chineseInteger(value: number): string {
  const digits = '零一二三四五六七八九';
  if (value < 10) return digits[value]!;
  if (value < 20) return `十${value === 10 ? '' : digits[value - 10]}`;
  if (value < 100) {
    const tens = Math.floor(value / 10);
    const ones = value % 10;
    return `${digits[tens]}十${ones === 0 ? '' : digits[ones]}`;
  }
  return String(value);
}

function occurrences(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
