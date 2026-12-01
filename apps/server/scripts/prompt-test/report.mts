import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { parseCases, summarize } from './engine.mjs';

const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const nonempty = z.string().trim().min(1);
const sha256 = z.string().regex(/^[a-f0-9]{64}$/u);
const milliseconds = z.number().finite().nonnegative();
const manifestSchema = z
  .object({
    schemaVersion: z.literal(1),
    suite: nonempty,
    casesSha256: sha256,
    rounds: z.number().int().positive(),
    casesPerRound: z.number().int().positive(),
    plannedExecutions: z.number().int().positive(),
    models: z
      .array(z.object({ full: z.object({ model: nonempty }).passthrough() }).passthrough())
      .min(1),
  })
  .passthrough();
const resultSchema = z.object({
  id: nonempty,
  executionId: nonempty,
  model: nonempty,
  round: z.number().int().positive(),
  locale: nonempty,
  completed: z.boolean(),
  elapsedMs: milliseconds,
  formattedText: z.string(),
  screeningPassed: z.boolean(),
  reviewStatus: z.enum(['pending', 'execution_failed']),
  violations: z.array(z.string()),
  rejectedOutputs: z.array(z.object({ code: nonempty })).default([]),
  calls: z.array(
    z.object({
      completed: z.boolean(),
      elapsedMs: milliseconds,
      http: z.array(
        z.object({
          startedAt: z.string(),
          status: z.number().int().nullable(),
          succeeded: z.boolean(),
          elapsedMs: milliseconds.nullable(),
        }),
      ),
    }),
  ),
});
const assessmentsSchema = z
  .object({
    casesSha256: sha256,
    resultsSha256: sha256,
    reviewer: z.object({ kind: z.enum(['agent', 'human']), name: nonempty }).strict(),
    rows: z.array(
      z
        .object({
          executionId: nonempty,
          verdict: z.enum(['pass', 'fail', 'uncertain']),
          reason: nonempty,
        })
        .strict(),
    ),
  })
  .strict();

/** Read-only execution evidence, exhaustively checking all cases; this process does not involve model calls and does not read private environments. */
export function assessRun(input: {
  manifest: unknown;
  cases: unknown;
  resultsText: string;
  assessments: unknown;
}) {
  const manifest = manifestSchema.parse(input.manifest);
  const cases = parseCases(input.cases);
  const assessments = assessmentsSchema.parse(input.assessments);
  if (
    digest(JSON.stringify(input.cases)) !== manifest.casesSha256 ||
    assessments.casesSha256 !== manifest.casesSha256
  ) {
    throw new Error('用例指纹不一致，不能复用其他运行的评分');
  }
  if (digest(input.resultsText) !== assessments.resultsSha256)
    throw new Error('结果指纹不一致，须重新逐例评审实际输出');
  const results = input.resultsText
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => resultSchema.parse(JSON.parse(line)));
  if (!results.length) throw new Error('没有执行结果，不能生成准确率');
  const models = manifest.models.map((model) => model.full.model);
  if (
    new Set(models).size !== models.length ||
    manifest.casesPerRound !== cases.length ||
    manifest.plannedExecutions !== models.length * manifest.rounds * cases.length
  )
    throw new Error('运行计划不一致');
  const caseMap = new Map(cases.map((item) => [item.id, item]));
  const ids = new Set<string>();
  for (const row of results) {
    const item = caseMap.get(row.id);
    if (
      !item ||
      !models.includes(row.model) ||
      row.round > manifest.rounds ||
      row.locale !== (item.locale ?? 'unspecified') ||
      row.executionId !== `${row.model}/${row.round}/${row.id}` ||
      ids.has(row.executionId)
    ) {
      throw new Error(`执行 ID 重复或不属于运行计划：${row.executionId}`);
    }
    for (const call of row.calls)
      for (const attempt of call.http) {
        if (
          attempt.succeeded !==
          (attempt.status !== null && attempt.status >= 200 && attempt.status < 300)
        ) {
          throw new Error(`HTTP 状态与成功标记矛盾：${row.executionId}`);
        }
      }
    ids.add(row.executionId);
  }
  const reviews = new Map(assessments.rows.map((row) => [row.executionId, row]));
  if (
    reviews.size !== assessments.rows.length ||
    reviews.size !== ids.size ||
    [...reviews.keys()].some((id) => !ids.has(id))
  ) {
    throw new Error('评分必须覆盖每条执行，不能重复、漏评或包含其他执行 ID');
  }
  const rows = results.map((row) => {
    const review = reviews.get(row.executionId)!;
    if (!row.completed && review.verdict !== 'fail')
      throw new Error(`执行失败必须记失败：${row.executionId}`);
    return { ...row, assessment: review };
  });
  const statistics = (subset: typeof rows) => {
    const count = (verdict: string) =>
      subset.filter((row) => row.assessment.verdict === verdict).length;
    const { pendingReview: _pendingReview, ...stats } = summarize(subset);
    return {
      ...stats,
      accuracy: {
        passed: count('pass'),
        failed: count('fail'),
        uncertain: count('uncertain'),
        total: subset.length,
        rate: subset.length ? count('pass') / subset.length : null,
      },
    };
  };
  const groups = [
    ...new Set(rows.map((row) => JSON.stringify([row.model, row.round, row.locale]))),
  ].map((key) => {
    const subset = rows.filter((row) => JSON.stringify([row.model, row.round, row.locale]) === key);
    return {
      model: subset[0]!.model,
      round: subset[0]!.round,
      locale: subset[0]!.locale,
      ...statistics(subset),
    };
  });
  return {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    manifest,
    resultsSha256: assessments.resultsSha256,
    reviewer: assessments.reviewer,
    metric: manifest.suite === 'onboarding' ? 'Onboarding 文本准确率' : '文本语义通过率',
    scope: '仅文本；不含麦克风、ASR、WebSocket 调度与界面写入；重复轮次不代表新增独立场景。',
    plannedExecutions: manifest.plannedExecutions,
    executed: rows.length,
    planComplete: rows.length === manifest.plannedExecutions,
    unexecuted: manifest.plannedExecutions - rows.length,
    total: statistics(rows),
    models: models.map((model) => ({
      model,
      ...statistics(rows.filter((row) => row.model === model)),
    })),
    groups,
    rows: rows.map((row) => ({
      input: caseMap.get(row.id)!,
      formattedText: row.formattedText,
      completed: row.completed,
      violations: row.violations,
      ...row.assessment,
    })),
  };
}

function renderReport(report: ReturnType<typeof assessRun>): string {
  const reviewer = report.reviewer.kind === 'agent' ? 'Agent 评审' : '人工评审';
  const rate = (value: number | null) =>
    value === null ? '不可计算' : `${(100 * value).toFixed(2)}%`;
  const timing = (value: typeof report.total.caseLatencyMs) =>
    `${[value.minMs, value.medianMs, value.maxMs].map((ms) => (ms === null ? '—' : (ms / 1000).toFixed(3))).join(' / ')} 秒（${value.samples} 个样本）`;
  const statistics = (label: string, stats: typeof report.total) =>
    [
      `## ${label}`,
      '',
      `- ${report.metric}（${reviewer}）：${stats.accuracy.passed}/${stats.accuracy.total}，${rate(stats.accuracy.rate)}。`,
      `- 失败 ${stats.accuracy.failed} 例，存疑 ${stats.accuracy.uncertain} 例；两者均不算通过。`,
      `- API 调用 ${stats.api.attempted} 次，成功 ${stats.api.succeeded} 次，成功率 ${rate(stats.api.successRate)}。`,
      `- HTTP 观测${stats.api.observationComplete ? '完整' : '不完整，已观测子集不能代表全部 API'}。`,
      `- 模型调用最短 / 中位 / 最长：${timing(stats.modelLatencyMs)}。`,
      `- 整例成稿最短 / 中位 / 最长：${timing(stats.caseLatencyMs)}。`,
      `- 失败模型调用最短 / 中位 / 最长：${timing(stats.failedModelLatencyMs)}。`,
      `- 失败整例最短 / 中位 / 最长：${timing(stats.failedCaseLatencyMs)}。`,
      `- 正常成稿 ${stats.completed}/${stats.cases}；机械筛查 ${stats.screeningPassed}/${stats.cases}。`,
      '',
    ].join('\n');
  const quote = (text: string) =>
    text
      .split('\n')
      .map((line) => `> ${line}`)
      .join('\n');
  return [
    '# Prompt 测试结果',
    '',
    `评审者：${report.reviewer.name}（${reviewer}）。`,
    `已执行 ${report.executed}/${report.plannedExecutions} 例；${report.planComplete ? '计划执行完整' : `计划未完成，剩余 ${report.unexecuted} 例`}。`,
    report.scope,
    '',
    statistics('全部结果', report.total),
    ...report.models.map((model) => statistics(model.model, model)),
    ...report.groups.map((group) =>
      statistics(`${group.model} / 第 ${group.round} 轮 / ${group.locale}`, group),
    ),
    '## 逐例评审',
    '',
    ...report.rows.map((row) =>
      [
        `### ${row.executionId}`,
        '',
        `判定：${row.verdict}。`,
        '',
        quote(row.reason),
        '',
        '输入与标准：',
        '',
        quote(JSON.stringify(row.input, null, 2)),
        '',
        '实际输出：',
        '',
        quote(row.formattedText),
        '',
        `机械筛查：${row.violations.join('；') || '通过'}。`,
        '',
      ].join('\n'),
    ),
  ].join('\n');
}

export function main(args = process.argv.slice(2)): void {
  const { values } = parseArgs({
    args,
    options: { report: { type: 'string' }, assessments: { type: 'string' } },
  });
  if (!values.report || !values.assessments)
    throw new Error('必须同时提供 --report <运行目录> 和 --assessments <评分 JSON>');
  const directory = realpathSync(values.report);
  const captureRoot = realpathSync(
    fileURLToPath(new URL('../../../../artifacts/captures/prompt-probe', import.meta.url)),
  );
  const relative = path.relative(captureRoot, directory);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative))
    throw new Error('报告必须位于本仓库 prompt-probe 产物目录内');
  const readJson = (name: string): unknown =>
    JSON.parse(readFileSync(path.join(directory, name), 'utf8'));
  const report = assessRun({
    manifest: readJson('manifest.json'),
    cases: readJson('cases.json'),
    resultsText: readFileSync(path.join(directory, 'results.ndjson'), 'utf8'),
    assessments: JSON.parse(readFileSync(values.assessments, 'utf8')),
  });
  writeFileSync(
    path.join(directory, 'assessment-summary.json'),
    JSON.stringify(report, null, 2) + '\n',
  );
  writeFileSync(path.join(directory, 'report.md'), renderReport(report));
  console.log(`已生成逐例评审与统计报告：${path.join(directory, 'report.md')}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : '评审报告生成失败');
    process.exitCode = 2;
  }
}
