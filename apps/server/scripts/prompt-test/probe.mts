import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
  readdirSync,
  renameSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  canonicalServerEnvironmentName,
  readServerEnvironment,
} from '../../src/config/environment-names.js';

import type { CaseResult } from './engine.mjs';

const serverRoot = fileURLToPath(new URL('../../', import.meta.url));
const repoRoot = path.resolve(serverRoot, '../..');

/**
 * The key that configures the primary text model. With the numbered configuration the primary
 * model is the lowest-numbered `DF_LLM_<n>_*` branch, which the server also serves first;
 * otherwise it is the unnumbered `DF_LLM_*` key.
 */
export function primaryLlmKey(environment: NodeJS.ProcessEnv, field: string): string {
  const numbers = Object.keys(environment).flatMap(
    (name) => /^DF_LLM_(\d+)_/u.exec(name)?.[1] ?? [],
  );
  const first = numbers.sort((a, b) => a.length - b.length || a.localeCompare(b))[0];
  return first ? `DF_LLM_${first}_${field}` : `DF_LLM_${field}`;
}

export async function main(
  args = process.argv.slice(2),
  defaultSuite = 'onboarding',
): Promise<void> {
  args = args[0] === '--' ? args.slice(1) : args;
  if (!args.includes('--help') && (args.includes('--report') || args.includes('--assessments'))) {
    const { main: report } = await import('./report.mjs');
    report(args);
    return;
  }
  const { values } = parseArgs({
    args: args[0] === '--' ? args.slice(1) : args,
    options: {
      help: { type: 'boolean' },
      'dry-run': { type: 'boolean' },
      suite: { type: 'string', default: defaultSuite },
      cases: { type: 'string' },
      models: { type: 'string' },
      rounds: { type: 'string' },
      filter: { type: 'string' },
      'allow-global': { type: 'boolean' },
      'reasoning-effort': { type: 'string' },
      'min-output-tokens': { type: 'string' },
      receipt: { type: 'string' },
    },
  });
  if (values.help) {
    console.log(`Pressay Prompt 文本测试（真实 API，默认 Dev 模型；不含录音/ASR/界面）
用法：pnpm run eval:prompts -- [参数]
  --suite onboarding|quality|full-regression|release-content  三语 27 例 / 听写回归 / 发版中英文 112 例 / 发版内容回归
  --cases /绝对路径/cases.json 自定义用例数组（取代 suite）
  --models <模型ID,...>         本进程模型对比；不指定时读取 Dev 模型
  --allow-global               仅内置合成 onboarding 集允许 Global 推理配置
  --reasoning-effort none|low   显式覆盖本进程推理档位；不支持的组合拒绝，不回退默认
  --min-output-tokens <整数>   本次输出预算下限（1–32768 token），默认沿用引擎
  --rounds <整数>              重复轮数（1–1000）；两个发版集默认 1，其他集默认 3；串行无预热
  --filter <文本>              按 ID、名称、能力过滤
  --dry-run                    校验用例并列出计划，不调用 API
  --receipt <绝对路径>         发版回归无正文回执（HEAD、统计与本机报告路径）；onboarding 带回执即按发版回归跑
  --report <运行目录> --assessments <评分JSON>  离线汇总 Agent 或人工逐例评分
报告保存在 artifacts/captures/prompt-probe/，含逐次请求、成稿和复核页。
机械筛查不代表语义准确率。`);
    return;
  }
  const dictationRoute = values.suite === 'quality' ? 'production' : 'text';
  const rounds = Number(
    values.rounds ??
      (values.suite === 'full-regression' || values.suite === 'release-content' ? '1' : '3'),
  );
  const reasoningEffort = values['reasoning-effort'];
  const minOutputTokens =
    values['min-output-tokens'] === undefined ? undefined : Number(values['min-output-tokens']);
  if (
    minOutputTokens !== undefined &&
    (!Number.isInteger(minOutputTokens) || minOutputTokens < 1 || minOutputTokens > 32768)
  ) {
    throw new Error('min-output-tokens 必须是 1–32768 的整数');
  }
  if (reasoningEffort !== undefined && reasoningEffort !== 'none' && reasoningEffort !== 'low') {
    throw new Error('reasoning-effort 必须是 none 或 low');
  }
  if (!Number.isInteger(rounds) || rounds < 1 || rounds > 1000)
    throw new Error('rounds 必须是 1–1000 的整数');
  if (!['onboarding', 'quality', 'full-regression', 'release-content'].includes(values.suite!))
    throw new Error('suite 必须是 onboarding、quality、full-regression 或 release-content');
  const fullRegression = values.suite === 'full-regression';
  // Release suites run the full built-in set on the fixed release model and write a receipt; the onboarding
  // set becomes one when a receipt is asked for, which is how the release checks onboarding quality.
  const releaseSuite =
    fullRegression ||
    values.suite === 'release-content' ||
    (values.suite === 'onboarding' && Boolean(values.receipt));
  if (values.receipt && !releaseSuite) throw new Error('receipt 只用于发版回归');
  if (
    releaseSuite &&
    (values.cases || values.filter || values['min-output-tokens'] || values['reasoning-effort'])
  ) {
    throw new Error('发版回归必须使用完整内置集合与实际引擎预算、推理配置');
  }
  if (values['allow-global'] && (values.cases || values.suite !== 'onboarding')) {
    throw new Error('Global 例外只允许内置合成 onboarding 集');
  }
  const models =
    values.models?.split(',').map((model) => model.trim()) ??
    (releaseSuite ? ['us.openai.gpt-6.1-terra'] : undefined);
  if (releaseSuite && (models?.length !== 1 || models[0] !== 'us.openai.gpt-6.1-terra')) {
    throw new Error('发版回归固定使用 us.openai.gpt-6.1-terra / none');
  }
  if (!values['allow-global'] && models?.some((model) => model.startsWith('global.'))) {
    throw new Error('Global 推理配置必须显式 --allow-global；仅允许内置合成 onboarding 集');
  }
  const modelPattern = values['allow-global']
    ? /^(?:us|global)\.[a-z0-9.-]+$/u
    : /^us\.[a-z0-9.-]+$/u;
  if (
    models &&
    (new Set(models).size !== models.length || models.some((model) => !modelPattern.test(model)))
  ) {
    throw new Error(
      `models 必须是互不重复的 Bedrock 模型 ID（${values['allow-global'] ? 'us. 或 global.' : 'us.'} 前缀）`,
    );
  }
  // This process only writes explicit local reports, without leveraging the product's canonical logs or global capture files.
  process.env.DEV_LOG_ENABLED = '0';
  process.env.PRESSAY_CAPTURE = '0';
  const { parseCases, runCase, summarize, probePassed, upstreamRetryable, UPSTREAM_RETRY_LIMIT } =
    await import('./engine.mjs');
  let input: unknown;
  if (values.cases) input = JSON.parse(readFileSync(path.resolve(values.cases), 'utf8'));
  else if (values.suite === 'quality') {
    const { DICTATION_QUALITY_CASES } = await import('./quality-cases.mjs');
    input = DICTATION_QUALITY_CASES.map(({ displayLocale, mustMatch, ...item }, index) => ({
      ...item,
      id: `quality/${index + 1}`,
      mode: 'dictation',
      ...(displayLocale ? { locale: displayLocale } : {}),
      ...(mustMatch
        ? {
            mustMatch: mustMatch.map((pattern) => ({
              source: pattern.source,
              flags: pattern.flags,
            })),
          }
        : {}),
    }));
  } else
    input = JSON.parse(
      readFileSync(
        new URL(
          fullRegression
            ? './full-regression.json'
            : values.suite === 'release-content'
              ? './release-content.json'
              : './onboarding.json',
          import.meta.url,
        ),
        'utf8',
      ),
    );
  const filter = (
    releaseSuite ? '' : (values.filter ?? process.env.DF_DICTATION_QUALITY_FILTER ?? '')
  )
    .trim()
    .toLowerCase();
  const cases = parseCases(input).filter((item) =>
    `${item.id}\n${item.name ?? ''}\n${item.capability ?? ''}`.toLowerCase().includes(filter),
  );
  if (!cases.length) throw new Error('没有匹配的用例；未调用 API');
  if (
    fullRegression &&
    (cases.length !== 112 ||
      cases.some((item) => item.mode !== 'dictation' || item.deltas.length !== 1 || !item.stopTail))
  ) {
    throw new Error('发版回归要求 112 条单批完整上下文尾轮口述');
  }
  console.log(
    `计划：${cases.length} 例 × ${rounds} 轮 × ${models?.length ?? 1} 模型，串行执行；升级和重试会增加 API 调用。`,
  );
  console.log(
    `听写路由：${dictationRoute === 'text' ? '单批直接完整上下文，分批沿用生产路由' : '沿用生产分批路由'}`,
  );
  console.log(
    `推理：${releaseSuite ? 'none（发版固定配置）' : (reasoningEffort ?? '沿用 Dev env；未配置时由共享包显式选择 none 或 low')}`,
  );
  console.log(`输出预算下限：${minOutputTokens ?? '沿用引擎'} token`);
  if (values['dry-run']) {
    console.log(
      `模型：${models?.join(', ') ?? '执行时读取 Dev 主文本模型'}\n${cases.map((item) => item.id).join('\n')}`,
    );
    return;
  }
  const serverEnvironment = readServerEnvironment();
  if (serverEnvironment.NODE_ENV === 'production') throw new Error('只允许开发机本机测试');
  const reasoningKey = primaryLlmKey(serverEnvironment, 'REASONING_EFFORT');
  const modelKey = primaryLlmKey(serverEnvironment, 'MODEL');
  if (releaseSuite && serverEnvironment[reasoningKey] !== 'none') {
    throw new Error(
      `发版回归要求 Dev ${canonicalServerEnvironmentName(reasoningKey) ?? reasoningKey}=none，不能以其他推理档位生成回执`,
    );
  }
  const { getRefineRuntime, getBoundedRuntime } =
    await import('../../src/integrations/llm/refine-provider.js');
  const selectedModels = models ?? [serverEnvironment[modelKey]?.trim() ?? ''];
  if (selectedModels.some((model) => !model))
    throw new Error(
      `缺少 Dev ${canonicalServerEnvironmentName(modelKey) ?? modelKey}；请从产品 eval:prompts 入口运行`,
    );
  const legacyTiers = defaultSuite === 'quality' && !models;
  // All runtimes are parsed in advance, so incorrect configurations will not be exposed until the entire set of runs is completed. Credentials are only stored within the environment and SDK.
  const runtimes = selectedModels.map((model) => {
    const env = {
      ...serverEnvironment,
      [modelKey]: model,
      ...(reasoningEffort
        ? {
            [reasoningKey]: reasoningEffort,
            DF_LLM_BOUNDED_REASONING_EFFORT: reasoningEffort,
          }
        : {}),
    };
    const runtime = getRefineRuntime(env);
    const bounded = legacyTiers ? getBoundedRuntime(env) : runtime;
    if (!runtime || !bounded) throw new Error('当前 Dev 文本模型配置不完整');
    if (runtime.identity.provider !== 'bedrock' || bounded.identity.provider !== 'bedrock') {
      throw new Error(
        'HTTP 请求计数目前支持 Bedrock；不能把其他供应商的 runtime 次数冒充 API 次数',
      );
    }
    return { model, runtime, bounded };
  });
  const captureRoot = path.join(repoRoot, 'artifacts/captures/prompt-probe');
  mkdirSync(captureRoot, { recursive: true });
  const directory = mkdtempSync(
    path.join(captureRoot, `${new Date().toISOString().replace(/[:.]/gu, '-')}-`),
  );
  const save = (file: string, value: unknown) => {
    const temporary = path.join(directory, `${file}.tmp`);
    writeFileSync(temporary, JSON.stringify(value, null, 2) + '\n');
    renameSync(temporary, path.join(directory, file));
  };
  const hash = (content: string | Buffer) => createHash('sha256').update(content).digest('hex');
  const sourceDirectories = ['apps/server/src/integrations/llm', 'apps/server/scripts/prompt-test'];
  const files = sourceDirectories.flatMap((relative) =>
    readdirSync(path.join(repoRoot, relative), { recursive: true })
      .map((file) => `${relative}/${String(file).replaceAll(path.sep, '/')}`)
      .filter((file) => /\.(?:ts|mts)$/u.test(file)),
  );
  const sources = Object.fromEntries(
    files.sort().map((file) => [file, hash(readFileSync(path.join(repoRoot, file)))]),
  );
  const librarySpecifier = JSON.parse(readFileSync(path.join(serverRoot, 'package.json'), 'utf8'))
    .dependencies['@deepflywheel/llm'];
  const libraryArchive = path.resolve(serverRoot, librarySpecifier.slice('file:'.length));
  sources[path.relative(repoRoot, libraryArchive)] = hash(readFileSync(libraryArchive));
  const manifest = {
    schemaVersion: 1,
    startedAt: new Date().toISOString(),
    suite: values.cases ? 'custom' : values.suite,
    commit: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' }).trim(),
    dirty: Boolean(
      execFileSync('git', ['status', '--porcelain'], { cwd: repoRoot, encoding: 'utf8' }).trim(),
    ),
    node: process.version,
    sourceSha256: sources,
    casesSha256: hash(JSON.stringify(cases)),
    models: runtimes.map(({ runtime, bounded }) => ({
      full: runtime.identity,
      bounded: bounded.identity,
    })),
    dictationRoute,
    rounds,
    casesPerRound: cases.length,
    plannedExecutions: rounds * cases.length * runtimes.length,
    concurrency: 1,
    warmup: 0,
    region:
      serverEnvironment[primaryLlmKey(serverEnvironment, 'REGION')] ??
      serverEnvironment.DF_LLM_REGION,
    allowGlobal: Boolean(values['allow-global']),
    providerTimeoutMs: Number(
      serverEnvironment[primaryLlmKey(serverEnvironment, 'TIMEOUT_MS')] ||
        serverEnvironment.DF_LLM_TIMEOUT_MS ||
        30000,
    ),
    reasoningEffort: reasoningEffort ?? serverEnvironment[reasoningKey] ?? 'package-default',
    minOutputTokens: minOutputTokens ?? null,
    providerParameters:
      `推理：${reasoningEffort ?? serverEnvironment[reasoningKey] ?? 'package-default'}；` +
      `经共享 runtime 映射供应商字段；采样与 SDK 重试沿用源码；输出预算下限 ${minOutputTokens ?? '沿用引擎'} token`,
    scope: '文本成稿引擎；不含录音、ASR、服务端调度或界面交付；机械筛查后须逐条复核语义',
  };
  save('manifest.json', manifest);
  save('cases.json', cases);
  writeFileSync(path.join(directory, 'results.ndjson'), '');
  writeFileSync(path.join(directory, 'requests.ndjson'), '');
  writeFileSync(path.join(directory, 'retried.ndjson'), '');
  const records: Array<CaseResult & { model: string; round: number; executionId: string }> = [];
  // Executions rerunned due to upstream failures; results.ndjson only contains the final results for each case, with the format of review and report remaining unchanged.
  const retried: Array<
    CaseResult & { model: string; round: number; executionId: string; attempt: number }
  > = [];
  const countBy = (rows: readonly { error?: string }[]) =>
    rows.reduce<Record<string, number>>((counts, row) => {
      counts[row.error ?? 'unknown'] = (counts[row.error ?? 'unknown'] ?? 0) + 1;
      return counts;
    }, {});
  const abort = new AbortController();
  const stop = () => abort.abort();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  const report = (status: string) => {
    const groups = [
      ...new Set(records.map((row) => `${row.model}|${row.round}|${row.locale}`)),
    ].map((key) => {
      const rows = records.filter((row) => `${row.model}|${row.round}|${row.locale}` === key);
      const extra = retried.filter((row) => `${row.model}|${row.round}|${row.locale}` === key);
      return {
        model: rows[0]!.model,
        round: rows[0]!.round,
        locale: rows[0]!.locale,
        ...summarize(rows),
        api: summarize([...rows, ...extra]).api,
        upstreamRetries: extra.length,
      };
    });
    save('summary.json', {
      status,
      plannedExecutions: manifest.plannedExecutions,
      completedExecutions: records.length,
      groups,
      upstreamRetries: { total: retried.length, byError: countBy(retried) },
      models: runtimes.map(({ model }) => ({
        model,
        ...summarize(records.filter((row) => row.model === model)),
        api: summarize([...records, ...retried].filter((row) => row.model === model)).api,
      })),
    });
  };
  console.log(`报告：${directory}`);
  let finished = false;
  try {
    for (let round = 1; round <= rounds && !abort.signal.aborted; round += 1) {
      for (const { model, runtime, bounded } of runtimes) {
        if (abort.signal.aborted) break;
        for (const item of cases) {
          if (abort.signal.aborted) break;
          const executionId = `${model}/${round}/${item.id}`;
          const execute = (attempt: number) => {
            const emit = (event: Record<string, unknown>) =>
              appendFileSync(
                path.join(directory, 'requests.ndjson'),
                JSON.stringify({ executionId, attempt, ...event }) + '\n',
              );
            emit({ type: 'case_started' });
            return runCase(item, runtime, bounded, {
              signal: abort.signal,
              onEvent: emit,
              dictationRoute,
              ...(minOutputTokens !== undefined ? { minOutputTokens } : {}),
            });
          };
          let attempt = 1;
          let result = await execute(attempt);
          while (
            releaseSuite &&
            !abort.signal.aborted &&
            attempt <= UPSTREAM_RETRY_LIMIT &&
            upstreamRetryable(result)
          ) {
            const failed = { ...result, model, round, executionId, attempt };
            retried.push(failed);
            appendFileSync(path.join(directory, 'retried.ndjson'), JSON.stringify(failed) + '\n');
            console.log(
              `[重跑 ${attempt}/${UPSTREAM_RETRY_LIMIT}] ${model} 第${round}轮 ${item.id}：上游 ${result.error}，${(result.elapsedMs / 1000).toFixed(3)} 秒`,
            );
            attempt += 1;
            result = await execute(attempt);
          }
          const row = { ...result, model, round, executionId };
          records.push(row);
          appendFileSync(path.join(directory, 'results.ndjson'), JSON.stringify(row) + '\n');
          report('running');
          console.log(
            `[${records.length}/${manifest.plannedExecutions}] ${model} 第${round}轮 ${item.id}：${result.completed ? '成稿完成' : '执行失败'}，机械筛查${result.screeningPassed ? '通过' : '失败'}，${(result.elapsedMs / 1000).toFixed(3)} 秒`,
          );
        }
        const stats = summarize(
          records.filter((row) => row.model === model && row.round === round),
        );
        const show = (timing: ReturnType<typeof summarize>['caseLatencyMs']) =>
          [timing.minMs, timing.medianMs, timing.maxMs]
            .map((ms) => (ms === null ? '—' : (ms / 1000).toFixed(3)))
            .join(' / ');
        console.log(
          `${model} 第${round}轮｜成稿最短/中位/最长 ${show(stats.caseLatencyMs)} 秒（${stats.caseLatencyMs.samples} 次）`,
        );
        console.log(
          `模型调用最短/中位/最长 ${show(stats.modelLatencyMs)} 秒；API 成功 ${stats.api.succeeded}/${stats.api.attempted}${stats.api.observationComplete ? '' : '（观测不完整）'}；机械筛查 ${stats.screeningPassed}/${stats.cases}，语义待复核`,
        );
        console.log(
          `Patch 拒绝 ${stats.patchRejections.total} 次，影响 ${stats.patchRejections.affectedExecutions} 次执行；拒绝码 ${JSON.stringify(stats.patchRejections.byCode)}`,
        );
      }
    }
    finished = records.length === manifest.plannedExecutions && !abort.signal.aborted;
  } finally {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
    report(finished ? 'completed' : 'interrupted');
    save('assessments.template.json', {
      casesSha256: manifest.casesSha256,
      resultsSha256: hash(readFileSync(path.join(directory, 'results.ndjson'))),
      reviewer: { kind: null, name: '' },
      rows: records.map((row) => ({ executionId: row.executionId, verdict: null, reason: '' })),
    });
    const sections = records.map((row) => {
      const item = cases.find((candidate) => candidate.id === row.id)!;
      const quote = (text: string) =>
        text
          .split('\n')
          .map((line) => `> ${line}`)
          .join('\n');
      return `## ${row.executionId}\n\n输入：\n\n${quote(item.mode === 'dictation' ? (item.initialDraft?.rawHistory ?? '') + item.deltas.join('') : `${item.text}\n指令：${item.instruction}`)}\n\n实际输出：\n\n${quote(row.formattedText)}\n\nPatch 拒绝：${row.rejectedOutputs.map((event) => `${event.code}（修订 ${event.revision}，尝试 ${event.attempt}）`).join('；') || '无'}\n\n复核条件：${item.reviewCriteria ?? '忠实保留输入含义，完成要求；结合 cases.json 中的机械判据复核。'}\n\n机械筛查：${row.violations.join('；') || '通过'}。\n语义评分：待复核。\n`;
    });
    writeFileSync(
      path.join(directory, 'review.md'),
      '# Prompt 输出复核\n\n机械筛查不代替语义质量判断。\n\n' + sections.join('\n'),
    );
    console.log(
      `完整报告：${path.join(directory, 'summary.json')}\n逐例效果：${path.join(directory, 'review.md')}`,
    );
  }
  const passed = probePassed(records, finished, fullRegression, [...records, ...retried]);
  if (values.receipt) {
    const receipt = path.resolve(values.receipt);
    mkdirSync(path.dirname(receipt), { recursive: true });
    writeFileSync(
      `${receipt}.tmp`,
      JSON.stringify(
        {
          head: manifest.commit,
          passed,
          dirty: manifest.dirty,
          model: selectedModels[0],
          reasoningEffort: manifest.reasoningEffort,
          rounds,
          casesPerRound: cases.length,
          plannedExecutions: manifest.plannedExecutions,
          completedExecutions: records.length,
          casesSha256: manifest.casesSha256,
          sourcesSha256: hash(JSON.stringify(manifest.sourceSha256)),
          reportDirectory: directory,
          patchRejections: summarize([...records, ...retried]).patchRejections,
          api: (({ attempted, succeeded }) => ({ attempted, succeeded }))(
            summarize([...records, ...retried]).api,
          ),
          upstreamRetries: { total: retried.length, byError: countBy(retried) },
        },
        null,
        2,
      ) + '\n',
    );
    renameSync(`${receipt}.tmp`, receipt);
  }
  if (!passed) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : '测试启动失败');
    process.exitCode = 2;
  });
}
