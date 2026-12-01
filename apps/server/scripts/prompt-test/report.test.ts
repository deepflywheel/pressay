import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { assessRun } from './report.mjs';

function fixture() {
  const cases = [
    { id: 'one', mode: 'command', locale: 'zh-CN', text: '你好', instruction: '翻译成英文' },
  ];
  const row = {
    id: 'one',
    executionId: 'test-model/1/one',
    model: 'test-model',
    round: 1,
    locale: 'zh-CN',
    completed: true,
    elapsedMs: 1000,
    formattedText: 'Hello',
    screeningPassed: true,
    reviewStatus: 'pending',
    violations: [],
    calls: [
      {
        completed: true,
        elapsedMs: 900,
        http: [
          { startedAt: '', status: 503, succeeded: false, elapsedMs: 100 },
          { startedAt: '', status: 200, succeeded: true, elapsedMs: 800 },
        ],
      },
    ],
  };
  const resultsText = JSON.stringify(row) + '\n';
  const hash = (text: string) => createHash('sha256').update(text).digest('hex');
  const manifest = {
    schemaVersion: 1,
    suite: 'onboarding',
    casesSha256: hash(JSON.stringify(cases)),
    plannedExecutions: 1,
    rounds: 1,
    casesPerRound: 1,
    models: [{ full: { model: 'test-model' } }],
  };
  const assessments = {
    casesSha256: manifest.casesSha256,
    resultsSha256: hash(resultsText),
    reviewer: { kind: 'agent', name: '测试评审者' },
    rows: [{ executionId: row.executionId, verdict: 'pass', reason: '你好被准确翻译为 Hello。' }],
  };
  return { manifest, cases, resultsText, assessments };
}

describe('离线语义评审报告', () => {
  it('成稿成功后的离线汇总仍保留 Patch 拒绝统计', () => {
    const input = fixture();
    const row = JSON.parse(input.resultsText) as Record<string, unknown>;
    row.rejectedOutputs = [
      { code: 'invalid_content', attempt: 1, output: 'bad patch', revision: 1 },
    ];
    input.resultsText = JSON.stringify(row) + '\n';
    input.assessments.resultsSha256 = createHash('sha256').update(input.resultsText).digest('hex');
    const report = assessRun(input);

    expect(report.total.patchRejections).toEqual({
      total: 1,
      affectedExecutions: 1,
      affectedCases: 1,
      byCode: { invalid_content: 1 },
    });
    expect(report.models[0]!.patchRejections).toEqual(report.total.patchRejections);
    expect(report.groups[0]!.patchRejections).toEqual(report.total.patchRejections);
  });
  it('成功率按 HTTP 请求计，准确率按逐例评审计，包含重试延迟', () => {
    const report = assessRun(fixture());

    expect(report.total.api.successRate).toBe(0.5);
    expect(report.total.accuracy).toEqual({
      passed: 1,
      failed: 0,
      uncertain: 0,
      total: 1,
      rate: 1,
    });
    expect(report.total.modelLatencyMs.medianMs).toBe(900);
    expect(report.groups[0]).toMatchObject({ model: 'test-model', round: 1, locale: 'zh-CN' });
    expect(report.planComplete).toBe(true);
  });

  it('存疑算入分母但不通过，不把未执行计划伪称为完整运行', () => {
    const input = fixture();
    input.assessments.rows[0]!.verdict = 'uncertain';
    input.manifest.rounds = 2;
    input.manifest.plannedExecutions = 2;
    const report = assessRun(input);

    expect(report.total.accuracy).toEqual({
      passed: 0,
      failed: 0,
      uncertain: 1,
      total: 1,
      rate: 0,
    });
    expect(report.planComplete).toBe(false);
    expect(report.unexecuted).toBe(1);
  });

  it('漏评、重复、额外评分、空理由和空评审者均拒绝生成报告', () => {
    for (const change of [
      (input: ReturnType<typeof fixture>) => {
        input.assessments.rows = [];
      },
      (input: ReturnType<typeof fixture>) => {
        input.assessments.rows.push(input.assessments.rows[0]!);
      },
      (input: ReturnType<typeof fixture>) => {
        input.assessments.rows[0]!.executionId = 'unknown';
      },
      (input: ReturnType<typeof fixture>) => {
        input.assessments.rows[0]!.reason = ' ';
      },
      (input: ReturnType<typeof fixture>) => {
        input.assessments.reviewer.name = '';
      },
    ]) {
      const input = fixture();
      change(input);
      expect(() => assessRun(input)).toThrow();
    }
  });

  it('换用例、换实际输出或越界执行 ID 不能沿用原评审', () => {
    const input = fixture();
    input.cases[0]!.text = '谢谢';

    expect(() => assessRun(input)).toThrow(/用例指纹/u);
    const changed = fixture();
    changed.resultsText = changed.resultsText.replace('Hello', 'World');

    expect(() => assessRun(changed)).toThrow(/结果指纹/u);
    const invalid = fixture();
    invalid.resultsText = invalid.resultsText.replace('test-model/1/one', 'test-model/2/one');
    invalid.assessments.resultsSha256 = createHash('sha256')
      .update(invalid.resultsText)
      .digest('hex');

    expect(() => assessRun(invalid)).toThrow(/执行 ID/u);
  });

  it('执行失败即使有残留正文也不能评分通过', () => {
    const input = fixture();
    const row = JSON.parse(input.resultsText) as Record<string, unknown>;
    row.completed = false;
    input.resultsText = JSON.stringify(row) + '\n';
    input.assessments.resultsSha256 = createHash('sha256').update(input.resultsText).digest('hex');

    expect(() => assessRun(input)).toThrow(/执行失败/u);
    input.assessments.rows[0]!.verdict = 'fail';

    expect(assessRun(input).total.accuracy.rate).toBe(0);
  });
});
