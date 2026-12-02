import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { benchmarkUsage, retryOverheadMs } from './full-race-metrics.mjs';
import { parseCases } from './prompt-test/engine.mjs';
import { getLlmFromEnv } from '@deepflywheel/llm';
import { readServerEnvironment } from '../src/config/environment-names.js';
import {
  getFullRaceRuntime,
  getFullBailianRuntime,
} from '../src/integrations/llm/refine-provider.js';
import {
  formatDraftRevision,
  type DraftRevisionInput,
  type DraftCallTiming,
} from '../src/modules/speech-runs/draft-engine.js';

// True single model / three model comparison for the same input; only save time, model, and usage, do not save Prompt or text.
const count = Number(process.env['DF_PRESSAY_BENCH_SAMPLES'] ?? 100);
const nameRegression = process.argv.includes('--name-regression');
const segmented = nameRegression || process.argv.includes('--segmented');
if (!Number.isInteger(count) || count < 1 || count > 1000)
  throw new Error('samples 必须在 1..1000');
const primary = getLlmFromEnv({ env: readServerEnvironment() });
const secondary = getFullRaceRuntime();
const tertiary = getFullBailianRuntime();
if (!tertiary) throw new Error('必须配置百炼第三路');
if (!secondary) throw new Error('必须配置第二条 full 请求');
if (
  primary.identity.model !== 'us.openai.gpt-6.1-terra' ||
  secondary.identity.model !== 'us.anthropic.claude-sonnet-5-5'
) {
  throw new Error('本轮评测要求 GPT-6.1 Terra 与 Sonnet 5.5 竞速');
}
const defaultCases: DraftRevisionInput[] = [
  {
    baseRevision: 0,
    rawHistory: '',
    formattedSnapshot: '',
    newRaw: '嗯我们周四下午三点发布桌面版，先邀请现有用户试用，然后收集反馈。',
    outputLanguage: 'auto',
    vocabulary: [],
  },
  {
    baseRevision: 1,
    rawHistory: '我们周三发布桌面版',
    formattedSnapshot: '我们周三发布桌面版。',
    newRaw: '不对，把周三改成周四，其他保持不变。',
    outputLanguage: 'auto',
    vocabulary: [],
  },
  {
    baseRevision: 0,
    rawHistory: '',
    formattedSnapshot: '',
    newRaw:
      'Well, we will release the desktop version on Thursday at three in the afternoon. Please invite existing users first, then collect their feedback.',
    outputLanguage: 'auto',
    vocabulary: [],
  },
  {
    baseRevision: 0,
    rawHistory: '',
    formattedSnapshot: '',
    newRaw:
      '今天讨论三个事项。第一项是桌面版发布，进展是功能开发完成，风险是兼容性还没有验证，下一步周四做测试。第二项是官网更新，进展是文案已完成，风险是翻译待确认，下一步请同事审核。第三项是用户反馈，进展是已经收集二十条，风险是样本偏少，下一步邀请更多用户试用。',
    outputLanguage: 'auto',
    vocabulary: [],
    finalTail: true,
  },
];
const dataset = process.env['DF_BENCH_DATASET']
  ? JSON.parse(readFileSync(process.env['DF_BENCH_DATASET'], 'utf8'))
  : null;
const nameCases = nameRegression
  ? parseCases(
      JSON.parse(readFileSync(new URL('./prompt-test/onboarding.json', import.meta.url), 'utf8')),
    ).flatMap((item) =>
      item.mode === 'dictation' && /^(zh-CN|zh-TW)\/correction\/(single|split)$/.test(item.id)
        ? [item]
        : [],
    )
  : null;
if (nameCases && (nameCases.length !== 4 || count !== nameCases.length || dataset)) {
  throw new Error('姓名回归必须用四个内置用例，DF_PRESSAY_BENCH_SAMPLES=4');
}
const cases: DraftRevisionInput[] =
  nameCases?.map((item) => ({
    baseRevision: 0,
    rawHistory: '',
    formattedSnapshot: '',
    newRaw: item.deltas[0]!,
    outputLanguage: 'auto',
    displayLocale: item.locale,
    vocabulary: item.vocabulary ?? [],
    finalTail: item.deltas.length === 1,
  })) ??
  (dataset ? dataset.cases.map((item: { input: DraftRevisionInput }) => item.input) : defaultCases);
if (!cases.length) throw new Error('评测数据集不能为空');
// finalRoundMs: The time taken for the final round of model calls to produce results, after deducting the time spent on the previous rounds where the calls were rejected.
type Sample = {
  index: number;
  caseIndex: number;
  mode: 'single' | 'race';
  elapsedMs: number;
  finalRoundMs: number;
  retried: boolean;
  ok: boolean;
  qualityPassed: boolean | null;
  estimatedTokens: number | null;
  reportedCalls: number;
  totalCalls: number;
  winner: 'primary' | 'secondary' | 'tertiary' | null;
  error?: string;
  calls: DraftCallTiming[];
};
const rows: Sample[] = [];
async function run(index: number, mode: Sample['mode']): Promise<Sample> {
  const calls: DraftCallTiming[] = [];
  const work: Promise<unknown>[] = [];
  const estimates: { inputTokens?: number; outputTokens?: number }[] = [];
  const start = performance.now();
  let ok = true,
    qualityPassed: boolean | null = dataset || nameCases ? false : null;
  let winner: Sample['winner'] = null;
  let error: string | undefined;
  let retryMs = 0;
  try {
    const scenario = index % cases.length;
    const firstInput = cases[scenario]!;
    const format = async (input: DraftRevisionInput) => {
      const startedAt = performance.now(),
        firstCall = calls.length;
      const result = await formatOnce(input);
      retryMs += retryOverheadMs(calls.slice(firstCall), startedAt);
      return result;
    };
    const formatOnce = (input: DraftRevisionInput) =>
      formatDraftRevision(
        {
          ...input,
          // Supplementary evidence closes the local text capture, does not participate in semantic judgment.
          context: { pageTitle: 'Synthetic benchmark' },
          ...(segmented && mode === 'race'
            ? {
                segmented: {
                  priorityExpired: input.finalTail
                    ? AbortSignal.timeout(1_500)
                    : new AbortController().signal,
                },
              }
            : {}),
          onFullRaceWinner: (branch) => {
            winner = branch;
          },
          onModelCall: (call) => {
            calls.push(call);
          },
          onModelUsageEstimate: (_model, usage) => {
            estimates.push(usage);
          },
          onModelWork: (pending) => {
            work.push(pending);
          },
        },
        primary,
        null,
        mode === 'race' ? secondary : null,
        mode === 'race' ? tertiary : null,
      );
    let result = await format(firstInput);
    const nameCase = nameCases?.[scenario];
    if (nameCase && nameCase.deltas.length > 1) {
      result = await format({
        ...firstInput,
        baseRevision: 1,
        formattedSnapshot: result.formattedText,
        rawHistory: firstInput.newRaw.slice(
          0,
          firstInput.newRaw.length - (result.rest?.length ?? 0),
        ),
        newRaw: (result.rest ?? '') + nameCase.deltas[1]!,
        finalTail: true,
      });
    }
    const final = result.formattedText;
    if (nameCase) {
      qualityPassed =
        (nameCase.mustContain ?? []).every((word) => final.includes(word)) &&
        (nameCase.mustNotContain ?? []).every((word) => !final.includes(word)) &&
        (nameCase.mustMatch ?? []).every((pattern) =>
          new RegExp(pattern.source, pattern.flags).test(final),
        );
    } else if (dataset) {
      qualityPassed = dataset.cases[scenario].expectedContains.every((token: string) =>
        final.includes(token),
      );
    }
  } catch (cause) {
    ok = false;
    error = cause instanceof Error ? cause.name : 'UnknownError';
  }
  const elapsedMs = Math.round(performance.now() - start);
  await Promise.allSettled(work);
  return {
    index,
    caseIndex: index % cases.length,
    mode,
    elapsedMs,
    finalRoundMs: Math.round(elapsedMs - retryMs),
    retried: retryMs > 0,
    ok,
    qualityPassed,
    ...benchmarkUsage(calls, estimates),
    winner: ok ? winner : null,
    ...(error ? { error } : {}),
    calls,
  };
}
function summary(mode: Sample['mode']) {
  const selected = rows.filter((row) => row.mode === mode);
  const latencies = selected
    .filter((row) => row.ok)
    .map((row) => row.elapsedMs)
    .sort((a, b) => a - b);
  const finalRounds = selected
    .filter((row) => row.ok)
    .map((row) => row.finalRoundMs)
    .sort((a, b) => a - b);
  const percentileOf = (values: number[], p: number) =>
    values[Math.max(0, Math.ceil(values.length * p) - 1)] ?? null;
  const percentile = (p: number) => percentileOf(latencies, p);
  return {
    samples: selected.length,
    meanEstimatedTokens: selected.every((row) => row.estimatedTokens !== null)
      ? selected.reduce((total, row) => total + (row.estimatedTokens ?? 0), 0) / selected.length
      : null,
    reportedUsageCoverage:
      selected.reduce((total, row) => total + row.reportedCalls, 0) /
      Math.max(
        1,
        selected.reduce((total, row) => total + row.totalCalls, 0),
      ),
    qualityPassRate:
      dataset || nameCases
        ? selected.filter((row) => row.ok && row.qualityPassed).length / selected.length
        : null,
    failures: selected.filter((row) => !row.ok).length,
    p50Ms: percentile(0.5),
    p95Ms: percentile(0.95),
    p99Ms: percentile(0.99),
    finalRoundP50Ms: percentileOf(finalRounds, 0.5),
    finalRoundP95Ms: percentileOf(finalRounds, 0.95),
    finalRoundP99Ms: percentileOf(finalRounds, 0.99),
    retriedSamples: selected.filter((row) => row.ok && row.retried).length,
    over6000Ms: selected.filter((row) => row.elapsedMs >= 6000).length,
    maxMs: latencies.at(-1) ?? null,
    primaryWins: selected.filter((row) => row.winner === 'primary').length,
    tertiaryWins: selected.filter((row) => row.winner === 'tertiary').length,
    secondaryWins: selected.filter((row) => row.winner === 'secondary').length,
  };
}
// Alternate sequence of operations, single thread to avoid competition between the base and racing threads for connections.
for (let index = 0; index < count; index += 1) {
  for (const mode of index % 2 === 0
    ? (['single', 'race'] as const)
    : (['race', 'single'] as const)) {
    rows.push(await run(index, mode));
  }
  if ((index + 1) % 10 === 0 || count <= 2)
    console.log(
      JSON.stringify({
        completedPairs: index + 1,
        single: summary('single'),
        race: summary('race'),
      }),
    );
}
const report = {
  timestamp: new Date().toISOString(),
  models: [primary.identity.model, secondary.identity.model, tertiary.identity.model],
  region: 'us-west-2',
  samplesPerMode: count,
  scenarios: cases.length,
  segmented,
  ...(nameCases
    ? {
        caseIds: nameCases.map((item) => item.id),
        head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
        dirty:
          execFileSync('git', ['status', '--porcelain', '--untracked-files=normal'], {
            encoding: 'utf8',
          }).trim() !== '',
      }
    : {}),
  single: summary('single'),
  race: summary('race'),
  rows,
};
const directory = fileURLToPath(new URL('../../../artifacts/server/benchmarks/', import.meta.url));
mkdirSync(directory, { recursive: true });
const path = process.env['DF_BENCH_REPORT'] ?? `${directory}full-race-${Date.now()}.json`;
writeFileSync(path, JSON.stringify(report, null, 2));
console.log(JSON.stringify({ report: path, single: report.single, race: report.race }));
if (report.race.failures === count || (nameRegression && report.race.qualityPassRate !== 1))
  process.exitCode = 1;
