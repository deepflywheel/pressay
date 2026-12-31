import { existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileDigest, productRoot, readJSON } from './state.mjs';
import { run } from './io.mjs';

const bound = (receipt, head) =>
  !receipt.dirty &&
  receipt.head === head &&
  receipt.model === 'us.openai.gpt-6.1-terra' &&
  receipt.reasoningEffort === 'none' &&
  receipt.rounds === 1 &&
  receipt.casesPerRound === 112 &&
  receipt.plannedExecutions === 112 &&
  receipt.completedExecutions === 112 &&
  receipt.patchRejections?.total === 0;

/**
 * The real model is called from the official release transaction only; the tool itself is tested and injects execute to use the synthesized receipt.
 * Waiver is an authorization for this round of exemption. It only takes effect when the upstream is completely unavailable (without any 2xx responses, and no content evidence has been generated from the access control).
 * Remaining failures will be blocked as usual.
 */
export function verifyFullRegression(head, receiptPath, execute = run, { waiver = null } = {}) {
  let failure = null;
  try {
    execute(
      process.execPath,
      [
        'scripts/runtime/run-local.mjs',
        'node apps/server/scripts/prompt-test/run.mjs',
        '--suite',
        'full-regression',
        '--rounds',
        '1',
        '--receipt',
        receiptPath,
      ],
      { cwd: productRoot },
    );
  } catch (error) {
    if (!waiver?.trim()) throw error;
    failure = error;
  }
  const receipt = readJSON(receiptPath);
  const evidence = { head, path: receiptPath, sha256: fileDigest(receiptPath) };
  if (!failure && receipt.passed && bound(receipt, head))
    return { ...evidence, passedAt: new Date().toISOString() };
  if (
    waiver?.trim() &&
    !receipt.passed &&
    bound(receipt, head) &&
    receipt.api?.attempted > 0 &&
    receipt.api.succeeded === 0
  ) {
    return {
      ...evidence,
      waived: {
        reason: 'upstream_unavailable',
        authorization: waiver.trim(),
        apiAttempted: receipt.api.attempted,
        upstreamRetries: receipt.upstreamRetries ?? null,
        waivedAt: new Date().toISOString(),
      },
    };
  }
  if (failure) throw failure;
  throw new Error('完整上下文回归未通过，或回执未绑定当前干净 HEAD 的完整 112 次执行');
}

// Only the current transaction's successful, unwaived run can be carried forward.
export function screenedFullRegression(head, receiptPath, expected) {
  const receipt = readJSON(receiptPath);
  if (
    !/^[a-f0-9]{64}$/.test(expected) ||
    fileDigest(receiptPath) !== expected ||
    receipt.dirty !== false ||
    receipt.passed !== true ||
    !bound(receipt, head)
  )
    throw new Error('前置完整回归回执已变化或未通过');
  return { head, path: receiptPath, sha256: expected, passedAt: new Date().toISOString() };
}

export class PendingPromptReview extends Error {}

export const CONTENT_REGRESSION_CASES = 'apps/server/scripts/prompt-test/release-content.json';
export const ONBOARDING_REGRESSION_CASES = 'apps/server/scripts/prompt-test/onboarding.json';
const SUITES = {
  'release-content': { cases: CONTENT_REGRESSION_CASES, label: '发版内容回归' },
  onboarding: { cases: ONBOARDING_REGRESSION_CASES, label: '引导质量回归' },
};
const REVIEW_GUIDE = 'apps/server/scripts/prompt-test/docs/agent-prompt.md';

/**
 * Release content regression: translation, commands, glyphs and long segmented text, which acceptance cases no
 * longer judge on every client. A clean mechanical run is not enough; the release also needs a complete
 * per-case semantic review of that exact run in which every execution passed.
 * A passing receipt for the same HEAD is reused, so recording the review does not pay for another run.
 */
export function verifyContentRegression(
  head,
  receiptPath,
  execute = run,
  { suite = 'release-content' } = {},
) {
  const { cases, label } = SUITES[suite];
  const planned = readJSON(path.join(productRoot, cases)).length;
  const bound = (receipt) =>
    receipt.passed === true &&
    !receipt.dirty &&
    receipt.head === head &&
    receipt.model === 'us.openai.gpt-6.1-terra' &&
    receipt.reasoningEffort === 'none' &&
    receipt.rounds === 1 &&
    receipt.casesPerRound === planned &&
    receipt.plannedExecutions === planned &&
    receipt.completedExecutions === planned;
  let receipt = existsSync(receiptPath) ? readJSON(receiptPath) : null;
  if (!receipt || !bound(receipt)) {
    execute(
      process.execPath,
      [
        'scripts/runtime/run-local.mjs',
        'node apps/server/scripts/prompt-test/run.mjs',
        '--suite',
        suite,
        '--rounds',
        '1',
        '--receipt',
        receiptPath,
      ],
      { cwd: productRoot },
    );
    receipt = readJSON(receiptPath);
    if (!bound(receipt))
      throw new Error(`${label}未通过，或回执未绑定当前干净 HEAD 的完整 ${planned} 次执行`);
  }
  const directory = receipt.reportDirectory;
  const summaryPath = path.join(directory, 'assessment-summary.json');
  if (!existsSync(summaryPath)) {
    throw new PendingPromptReview(
      `${label}已跑完，待逐例复核：按 ${REVIEW_GUIDE} 复核 ${path.join(directory, 'review.md')}，` +
        `写入 assessments.json 并运行 pnpm run eval:prompts -- --report ${directory} --assessments ${path.join(directory, 'assessments.json')}，再重跑 prepare`,
    );
  }
  const summary = readJSON(summaryPath);
  const results = createHash('sha256')
    .update(readFileSync(path.join(directory, 'results.ndjson')))
    .digest('hex');
  const accuracy = summary.total?.accuracy;
  if (
    summary.resultsSha256 !== results ||
    summary.manifest?.casesSha256 !== receipt.casesSha256 ||
    summary.planComplete !== true ||
    summary.executed !== planned ||
    accuracy?.total !== planned ||
    accuracy.passed !== planned
  ) {
    throw new Error(`${label}的逐例复核未覆盖本次运行，或有未通过、存疑的用例`);
  }
  return {
    head,
    path: receiptPath,
    sha256: fileDigest(receiptPath),
    review: { path: summaryPath, sha256: fileDigest(summaryPath), reviewer: summary.reviewer },
    passedAt: new Date().toISOString(),
  };
}

const segmentedNameCases = [
  'zh-CN/correction/single',
  'zh-CN/correction/split',
  'zh-TW/correction/single',
  'zh-TW/correction/split',
];

export function verifySegmentedNameRegression(head, receiptPath, execute = run) {
  execute('node', [
    path.join(productRoot, 'scripts/toolchain/scripts/sops-env.mjs'),
    'run',
    'pressay',
    'server',
    'dev',
    '--',
    'env',
    'DF_PRESSAY_BENCH_SAMPLES=4',
    `DF_BENCH_REPORT=${receiptPath}`,
    'pnpm',
    '--dir',
    path.join(productRoot, 'apps/server'),
    'run',
    'bench:full-race',
    '--name-regression',
  ]);
  const report = readJSON(receiptPath);
  if (
    report.head !== head ||
    report.dirty !== false ||
    report.segmented !== true ||
    JSON.stringify(report.caseIds) !== JSON.stringify(segmentedNameCases) ||
    report.race?.samples !== 4 ||
    report.race?.failures !== 0 ||
    report.race?.qualityPassRate !== 1
  ) {
    throw new Error('分段姓名回归未通过，或回执未绑定当前干净 HEAD 与全部四个用例');
  }
  return {
    head,
    path: receiptPath,
    sha256: fileDigest(receiptPath),
    passedAt: new Date().toISOString(),
  };
}
