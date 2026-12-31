import { expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { tmpdir } from 'node:os';
import {
  CONTENT_REGRESSION_CASES,
  ONBOARDING_REGRESSION_CASES,
  screenedFullRegression,
  verifyContentRegression,
  verifyFullRegression,
  verifySegmentedNameRegression,
} from './prompt-regression.mjs';
import { productRoot } from './state.mjs';

it('正式发版调用批量入口，拒绝失败、旧 HEAD、少跑样本及修复掩盖的拒绝', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'pressay-full-regression-'));
  const receiptPath = path.join(directory, 'receipt.json');
  const receipt = {
    head: 'candidate',
    passed: true,
    dirty: false,
    model: 'us.openai.gpt-6.1-terra',
    reasoningEffort: 'none',
    rounds: 1,
    casesPerRound: 112,
    plannedExecutions: 112,
    completedExecutions: 112,
    patchRejections: { total: 0 },
  };
  const execute = (patch) => (command, args, options) => {
    expect(command).toBe(process.execPath);
    expect(args).toEqual([
      'scripts/runtime/run-local.mjs',
      'node apps/server/scripts/prompt-test/run.mjs',
      '--suite',
      'full-regression',
      '--rounds',
      '1',
      '--receipt',
      receiptPath,
    ]);
    expect(options).toEqual({ cwd: productRoot });
    writeFileSync(receiptPath, JSON.stringify({ ...receipt, ...patch }));
  };
  try {
    const verified = verifyFullRegression('candidate', receiptPath, execute({}));
    const reuse = (head = 'candidate', hash = verified.sha256) =>
      screenedFullRegression(head, receiptPath, hash);
    expect(reuse().sha256).toBe(verified.sha256);
    expect(() => reuse('other')).toThrow();
    expect(() => reuse('candidate', '0'.repeat(64))).toThrow();
    for (const patch of [
      { passed: false },
      { dirty: true },
      { completedExecutions: 111 },
      { patchRejections: { total: 1 } },
    ]) {
      const data = JSON.stringify({ ...receipt, ...patch });
      writeFileSync(receiptPath, data);
      expect(() => reuse('candidate', createHash('sha256').update(data).digest('hex'))).toThrow();
    }
    const evidence = verifyFullRegression('candidate', receiptPath, execute({}));

    expect(evidence.head).toBe('candidate');
    expect(evidence.sha256).toMatch(/^[a-f0-9]{64}$/u);
    for (const patch of [
      { passed: false },
      { dirty: true },
      { head: 'old' },
      { completedExecutions: 111 },
      { rounds: 3 },
      { plannedExecutions: 300 },
      { model: 'other' },
      { model: 'us.openai.gpt-6.1-sol' },
      { reasoningEffort: 'low' },
      { reasoningEffort: undefined },
      { patchRejections: { total: 1 } },
    ]) {
      expect(() => verifyFullRegression('candidate', receiptPath, execute(patch))).toThrow(
        /回归未通过/,
      );
    }

    expect(() =>
      verifyFullRegression('candidate', receiptPath, () => {
        throw new Error('调用失败');
      }),
    ).toThrow('调用失败');
    // Upstream is completely unavailable: Batch entries exit with failure, no 2xx status codes in the response, and no patch rejections. Only those with authorized sources are exempted.
    const down =
      (patch) =>
      (...invocation) => {
        execute({ passed: false, api: { attempted: 113, succeeded: 0 }, ...patch })(...invocation);
        throw new Error('评测执行失败（1）');
      };

    expect(() => verifyFullRegression('candidate', receiptPath, down({}))).toThrow('评测执行失败');
    expect(() =>
      verifyFullRegression('candidate', receiptPath, down({}), { waiver: '  ' }),
    ).toThrow('评测执行失败');
    const waived = verifyFullRegression('candidate', receiptPath, down({}), {
      waiver: '本轮授权原文',
    });

    expect(waived.passedAt).toBeUndefined();
    expect(waived.waived).toMatchObject({
      reason: 'upstream_unavailable',
      authorization: '本轮授权原文',
      apiAttempted: 113,
    });
    for (const patch of [
      { api: { attempted: 113, succeeded: 1 } },
      { api: { attempted: 0, succeeded: 0 } },
      { api: undefined },
      { patchRejections: { total: 1 } },
      { head: 'old' },
      { dirty: true },
      { completedExecutions: 40 },
      { model: 'other' },
    ]) {
      expect(() =>
        verifyFullRegression('candidate', receiptPath, down(patch), { waiver: '本轮授权原文' }),
      ).toThrow('评测执行失败');
    }

    expect(
      verifyFullRegression('candidate', receiptPath, execute({}), { waiver: '本轮授权原文' })
        .waived,
    ).toBeUndefined();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it('分段姓名门禁绑定当前候选，四个原始用例必须全部通过', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'pressay-segmented-regression-'));
  const file = path.join(directory, 'receipt.json');
  const receipt = {
    head: 'candidate',
    dirty: false,
    segmented: true,
    caseIds: [
      'zh-CN/correction/single',
      'zh-CN/correction/split',
      'zh-TW/correction/single',
      'zh-TW/correction/split',
    ],
    race: { samples: 4, failures: 0, qualityPassRate: 1 },
  };
  const execute = (patch) => (command, args) => {
    expect(command).toBe('node');
    expect(args).toContain(`DF_BENCH_REPORT=${file}`);
    expect(args.at(-1)).toBe('--name-regression');
    writeFileSync(file, JSON.stringify({ ...receipt, ...patch }));
  };
  try {
    expect(verifySegmentedNameRegression('candidate', file, execute({})).head).toBe('candidate');
    for (const patch of [
      { head: 'old' },
      { dirty: true },
      { caseIds: receipt.caseIds.slice(0, 3) },
      { race: { samples: 4, failures: 0, qualityPassRate: 0.75 } },
    ]) {
      expect(() => verifySegmentedNameRegression('candidate', file, execute(patch))).toThrow(
        /分段姓名回归未通过/,
      );
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it('发版内容回归绑定当前候选，并要求覆盖本次运行、全部通过的逐例复核；同 HEAD 的通过回执不重跑', () => {
  const planned = JSON.parse(
    readFileSync(path.join(productRoot, CONTENT_REGRESSION_CASES), 'utf8'),
  ).length;
  const directory = mkdtempSync(path.join(tmpdir(), 'pressay-content-regression-'));
  const run = path.join(directory, 'run');
  mkdirSync(run);
  writeFileSync(path.join(run, 'results.ndjson'), '{"id":"a"}\n');
  const results = createHash('sha256').update('{"id":"a"}\n').digest('hex');
  const receiptPath = path.join(directory, 'receipt.json');
  const receipt = {
    head: 'candidate',
    passed: true,
    dirty: false,
    model: 'us.openai.gpt-6.1-terra',
    reasoningEffort: 'none',
    rounds: 1,
    casesPerRound: planned,
    plannedExecutions: planned,
    completedExecutions: planned,
    casesSha256: 'cases',
    reportDirectory: run,
  };
  const summary = {
    resultsSha256: results,
    manifest: { casesSha256: 'cases' },
    planComplete: true,
    executed: planned,
    reviewer: { kind: 'agent', name: 'reviewer' },
    total: { accuracy: { passed: planned, failed: 0, uncertain: 0, total: planned } },
  };
  let calls = 0;
  const execute = (patch) => (command, args, options) => {
    calls += 1;
    expect(args).toContain('release-content');
    expect(args.at(-1)).toBe(receiptPath);
    expect(options).toEqual({ cwd: productRoot });
    writeFileSync(receiptPath, JSON.stringify({ ...receipt, ...patch }));
  };
  const review = (patch) =>
    writeFileSync(
      path.join(run, 'assessment-summary.json'),
      JSON.stringify({ ...summary, ...patch }),
    );
  try {
    expect(() => verifyContentRegression('candidate', receiptPath, execute({}))).toThrow(
      /待逐例复核/,
    );
    expect(calls).toBe(1);
    review({});
    const evidence = verifyContentRegression('candidate', receiptPath, execute({}));
    expect(calls).toBe(1);
    expect(evidence.review.reviewer).toEqual(summary.reviewer);
    for (const patch of [
      { resultsSha256: 'other' },
      { manifest: { casesSha256: 'other' } },
      { planComplete: false },
      { total: { accuracy: { passed: planned - 1, failed: 0, uncertain: 1, total: planned } } },
    ]) {
      review(patch);
      expect(() => verifyContentRegression('candidate', receiptPath, execute({}))).toThrow(
        /逐例复核未覆盖本次运行/,
      );
    }
    for (const patch of [
      { passed: false },
      { head: 'old' },
      { dirty: true },
      { completedExecutions: 1 },
    ]) {
      rmSync(receiptPath, { force: true });
      expect(() => verifyContentRegression('candidate', receiptPath, execute(patch))).toThrow(
        /发版内容回归未通过/,
      );
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it('引导质量回归跑三语引导集一轮并绑定当前候选，样本数取引导集', () => {
  const planned = JSON.parse(
    readFileSync(path.join(productRoot, ONBOARDING_REGRESSION_CASES), 'utf8'),
  ).length;
  const directory = mkdtempSync(path.join(tmpdir(), 'pressay-onboarding-regression-'));
  const receiptPath = path.join(directory, 'receipt.json');
  const execute = (patch) => (command, args) => {
    expect(args).toEqual([
      'scripts/runtime/run-local.mjs',
      'node apps/server/scripts/prompt-test/run.mjs',
      '--suite',
      'onboarding',
      '--rounds',
      '1',
      '--receipt',
      receiptPath,
    ]);
    writeFileSync(
      receiptPath,
      JSON.stringify({
        head: 'candidate',
        passed: true,
        dirty: false,
        model: 'us.openai.gpt-6.1-terra',
        reasoningEffort: 'none',
        rounds: 1,
        casesPerRound: planned,
        plannedExecutions: planned,
        completedExecutions: planned,
        reportDirectory: directory,
        ...patch,
      }),
    );
  };
  try {
    expect(planned).toBeGreaterThan(0);
    expect(() =>
      verifyContentRegression('candidate', receiptPath, execute({}), { suite: 'onboarding' }),
    ).toThrow(/引导质量回归已跑完，待逐例复核/);
    rmSync(receiptPath, { force: true });
    expect(() =>
      verifyContentRegression('candidate', receiptPath, execute({ completedExecutions: 1 }), {
        suite: 'onboarding',
      }),
    ).toThrow(/引导质量回归未通过/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
