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
