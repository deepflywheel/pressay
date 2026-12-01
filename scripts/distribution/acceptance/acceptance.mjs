import fs from 'node:fs';
import path from 'node:path';
import { assertPressayReleaseSupport } from './release-inputs.mjs';

export async function release({ root, inputs, execute }) {
  const candidate = inputs.candidate.value;
  assertPressayReleaseSupport(candidate);
  await execute(
    process.execPath,
    ['scripts/distribution/acceptance/verify-release-candidate.mjs', inputs.candidate.file],
    { cwd: root },
  );
}

export async function benchmark({ root, directory, inputs, execute }) {
  const dataset = inputs.dataset.value;
  if (
    !Array.isArray(dataset.cases) ||
    !dataset.cases.length ||
    dataset.cases.some(
      (value) =>
        !value.input ||
        !Number.isInteger(value.input.baseRevision) ||
        value.input.baseRevision < 0 ||
        ['rawHistory', 'formattedSnapshot', 'newRaw', 'outputLanguage'].some(
          (key) => typeof value.input[key] !== 'string',
        ) ||
        !value.input.newRaw.trim() ||
        !Array.isArray(value.input.vocabulary) ||
        !Array.isArray(value.expectedContains) ||
        !value.expectedContains.length ||
        value.expectedContains.some((token) => typeof token !== 'string' || !token),
    )
  )
    throw new Error('评测数据集必须包含合成输入与非空预期关键词');
  const report = path.join(directory, 'measurements.json');
  await execute(
    process.execPath,
    [
      'scripts/toolchain/scripts/sops-env.mjs',
      'run',
      'pressay',
      'server',
      'dev',
      '--',
      'pnpm',
      '--dir',
      'apps/server',
      'run',
      'bench:full-race',
    ],
    {
      cwd: root,
      env: {
        DF_BENCH_DATASET: inputs.dataset.file,
        DF_BENCH_REPORT: report,
        DF_PRESSAY_BENCH_SAMPLES: String(dataset.samplesPerMode ?? dataset.cases.length),
        PRESSAY_CAPTURE: '0',
      },
    },
  );
  const result = JSON.parse(fs.readFileSync(report));
  if (!result.race?.samples || result.race.failures) throw new Error('真实模型评测存在失败样本');
  // The delay is determined by the last round of model calls. Retry attempts that are rejected are additionally verified based on end-to-end delay and the number of retry samples.
  return {
    context: {
      models: result.models,
      region: result.region,
      scenarios: result.scenarios,
      samplesPerMode: result.samplesPerMode,
      endToEnd: { p50Ms: result.race.p50Ms, p95Ms: result.race.p95Ms },
      retriedSamples: result.race.retriedSamples,
    },
    metrics: {
      finalRoundP50Ms: result.race.finalRoundP50Ms,
      finalRoundP95Ms: result.race.finalRoundP95Ms,
      meanEstimatedTokens: result.race.meanEstimatedTokens,
      reportedUsageCoverage: result.race.reportedUsageCoverage,
      qualityPassRate: result.race.qualityPassRate,
    },
  };
}
