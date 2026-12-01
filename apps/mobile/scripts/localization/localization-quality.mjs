function hasText(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function sameTranslation(left, right) {
  return left.en === right.en && left.zhHant === right.zhHant;
}

export const LEGACY_MIGRATION_BASELINE_COUNT = 306;

/**
 * Released available catalog = Pre-planned three-language source + Machine-curated candidates reviewed item by item.
 *
 * "Curated" does not mean "approved key list": Each item includes zh-CN/en-US/zh-TW and source attributes.
 * The original source of this text is myself. Machine-generated candidates need to be confirmed as valid through the “reviewed” attribute associated with each entry.
 */
export function inspectLocalizationQuality(requiredSources, machineCandidates, curatedSources) {
  const problems = [];
  const shippable = {};

  if (Object.keys(machineCandidates).length > LEGACY_MIGRATION_BASELINE_COUNT) {
    problems.push(
      `简中 key 迁移表从基线 ${LEGACY_MIGRATION_BASELINE_COUNT} 增至 ${Object.keys(machineCandidates).length} 条；` +
        '新增文案必须使用 mobile.* 语义 key',
    );
  }

  for (const [source, row] of Object.entries(machineCandidates)) {
    if (source.startsWith('mobile.')) {
      problems.push(`语义 key 不得进入机器迁移表：${JSON.stringify(source)}`);
      continue;
    }
    if (row.reviewed !== true) continue;
    if (!hasText(row.en) || !hasText(row.zhHant)) {
      problems.push(`已复核候选缺少完整译文：${JSON.stringify(source)}`);
      continue;
    }
    shippable[source] = row;
  }

  for (const [source, row] of Object.entries(curatedSources)) {
    const semantic = source.startsWith('mobile.');
    if (row.provenance !== 'curated') {
      problems.push(`策划条目 provenance 非 curated：${JSON.stringify(source)}`);
      continue;
    }
    if (
      !hasText(row.zhCN) ||
      !hasText(row.en) ||
      !hasText(row.zhHant) ||
      (!semantic && row.zhCN !== source)
    ) {
      problems.push(`策划条目三语不完整或 legacy zhCN 与 key 不一致：${JSON.stringify(source)}`);
      continue;
    }
    if (semantic && machineCandidates[source]) {
      problems.push(`语义策划条目不得同时进入机器迁移表：${JSON.stringify(source)}`);
      continue;
    }
    if (!semantic && !machineCandidates[source]) {
      problems.push(
        `策划目录只能接管既有 legacy key，新增文案必须使用 mobile.*：${JSON.stringify(source)}`,
      );
      continue;
    }
    const reviewedCandidate =
      machineCandidates[source]?.reviewed === true ? machineCandidates[source] : null;
    if (reviewedCandidate && !sameTranslation(reviewedCandidate, row)) {
      problems.push(`策划条目与已复核候选冲突：${JSON.stringify(source)}`);
      continue;
    }
    shippable[source] = row;
  }

  const staleCurated = Object.keys(curatedSources).filter((source) => !requiredSources.has(source));
  if (staleCurated.length > 0) {
    problems.push(`策划目录残留已删除源码文案：${staleCurated.map(JSON.stringify).join('、')}`);
  }

  const pending = [...requiredSources].filter((source) => !shippable[source]);
  return { problems, shippable, pending };
}

export function assertLocalizationReleaseReady(report) {
  if (report.problems.length > 0) {
    throw new Error(
      `本地化发行目录无效：\n${report.problems.map((value) => `- ${value}`).join('\n')}`,
    );
  }
  if (report.pending.length > 0) {
    const examples = report.pending
      .slice(0, 20)
      .map((value) => `- ${JSON.stringify(value)}`)
      .join('\n');
    const omitted = report.pending.length > 20 ? `\n- 另有 ${report.pending.length - 20} 条` : '';
    throw new Error(
      `本地化发行门禁：${report.pending.length} 条活动文案仍只有未经复核的机器候选；` +
        `这些候选不会上屏，也不得进入正式发行。\n${examples}${omitted}`,
    );
  }
}
