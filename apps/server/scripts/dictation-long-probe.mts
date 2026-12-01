import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import {
  formatDraftRevision,
  makeFullSystem,
  makeBoundedSystem,
} from '../src/modules/speech-runs/draft-engine.js';
import {
  getRefineRuntimeIdentity,
  getBoundedRuntime,
  isRefineProviderConfigured,
} from '../src/integrations/llm/refine-provider.js';
import { dictationOutputViolations } from './lib/dictation-output-quality.mjs';
import { buildLongDictationCorpus } from './long-dictation-corpus.mjs';

if (!isRefineProviderConfigured()) {
  console.error('长时探针已中止：当前 Realm 未配置文本模型。');
  process.exit(2);
}

const identity = getRefineRuntimeIdentity();
const sentenceIdentity = getBoundedRuntime()?.identity;
const reports: Array<Record<string, unknown>> = [];
let failed = 0;

for (const minutes of [10, 20] as const) {
  const corpus = buildLongDictationCorpus(minutes);
  const promptContext = { outputLanguage: 'auto', vocabulary: [] };
  const system = makeFullSystem(promptContext);
  const boundedSystem = makeBoundedSystem(promptContext);
  let rawHistory = '';
  let formattedSnapshot = '';
  const revisions: Array<Record<string, unknown>> = [];
  const runStartedAt = Date.now();
  console.log(
    `\n=== ${minutes} 分钟模拟：${corpus.segments.length} revisions / ${corpus.spokenText.length} raw chars ===`,
  );

  for (const [index, newRaw] of corpus.segments.entries()) {
    const startedAt = Date.now();
    const rejected: Array<{ attempt: number; code: string; output: string }> = [];
    const isStopTail = index === corpus.segments.length - 1;
    let result;
    try {
      // In the same path as production: Regular batches have a limited number of context rounds, while the last batch stops and uses the complete context round.
      result = await formatDraftRevision({
        baseRevision: index,
        rawHistory,
        formattedSnapshot,
        newRaw,
        outputLanguage: 'auto',
        vocabulary: [],
        tier: isStopTail ? 'full' : 'bounded',
        finalTail: isStopTail,
        system,
        boundedSystem,
        onPatchRejected: (event) => rejected.push(event),
      });
      if (
        isStopTail
          ? result.metrics.tier !== 'full'
          : result.metrics.tier !== 'bounded' && result.metrics.escalated !== true
      ) {
        throw new Error('模型层级与生产路由不一致，不能把旁路结果记为通过');
      }
    } catch (error) {
      console.error(`revision=${index + 1} 失败：new_raw_chars=${newRaw.length}`);
      for (const event of rejected)
        console.error(`attempt=${event.attempt} code=${event.code} output=${event.output}`);
      throw error;
    }
    const revisionMs = Date.now() - startedAt;
    rawHistory += newRaw;
    formattedSnapshot = result.formattedText;
    revisions.push({
      revision: index + 1,
      rawChars: rawHistory.length,
      formattedChars: formattedSnapshot.length,
      newRawChars: newRaw.length,
      revisionMs,
      patch: result.patch,
      metrics: result.metrics,
    });
    if ((index + 1) % 5 === 0 || index === corpus.segments.length - 1) {
      console.log(
        `revision=${index + 1} raw=${rawHistory.length} formatted=${formattedSnapshot.length} ` +
          `tier=${result.metrics.tier ?? 'full'} escalated=${result.metrics.escalated ?? false} ` +
          `model_ms=${revisionMs} cached=${result.metrics.cacheReadInputTokens ?? 0}/${(result.metrics.inputTokens ?? 0) + (result.metrics.cacheReadInputTokens ?? 0) + (result.metrics.cacheWriteInputTokens ?? 0)}`,
      );
    }
  }

  const violations: string[] = [];
  for (const expected of corpus.expectations) {
    if (!expected.test(formattedSnapshot)) violations.push(`缺少 ${expected}`);
  }
  for (const forbidden of corpus.forbidden) {
    if (formattedSnapshot.includes(forbidden)) violations.push(`不应包含「${forbidden}」`);
  }
  violations.push(...dictationOutputViolations(corpus.spokenText, formattedSnapshot));

  const metricsOf = (item: Record<string, unknown>) =>
    item.metrics as {
      inputTokens?: number;
      outputTokens?: number;
      cacheReadInputTokens?: number;
      cacheWriteInputTokens?: number;
      tier?: string;
      escalated?: boolean;
    };
  const escalatedCount = revisions.filter((item) => metricsOf(item).escalated).length;
  const sentenceRevisions = revisions.filter((item) => metricsOf(item).tier === 'bounded');
  // O(n) access control: The single-round uncached prefill for limited context rounds should not increase with the document length.
  // A significant ratio greater than 1 when the average of the first 1/3 and the last 1/3 of the finite context rounds is compared, indicates a squared regression.
  if (sentenceRevisions.length >= 6) {
    const third = Math.floor(sentenceRevisions.length / 3);
    const average = (items: typeof sentenceRevisions) =>
      items.reduce(
        (sum, item) =>
          sum +
          Number(metricsOf(item).inputTokens ?? 0) +
          Number(metricsOf(item).cacheWriteInputTokens ?? 0),
        0,
      ) / Math.max(1, items.length);
    const early = average(sentenceRevisions.slice(0, third));
    const late = average(sentenceRevisions.slice(-third));
    if (early > 0 && late / early > 2) {
      violations.push(
        `有限上下文轮 uncached prefill 随长度增长（前段均值 ${early.toFixed(0)} → 后段均值 ${late.toFixed(0)}），O(n) 失守`,
      );
    }
  }

  if (violations.length > 0) failed += 1;
  const tail = revisions.at(-1)!;
  const inputTokens = revisions.reduce(
    (sum, item) => sum + Number(metricsOf(item).inputTokens ?? 0),
    0,
  );
  const cacheReadInputTokens = revisions.reduce(
    (sum, item) => sum + Number(metricsOf(item).cacheReadInputTokens ?? 0),
    0,
  );
  const cacheWriteInputTokens = revisions.reduce(
    (sum, item) => sum + Number(metricsOf(item).cacheWriteInputTokens ?? 0),
    0,
  );
  const totalInputTokens = inputTokens + cacheReadInputTokens + cacheWriteInputTokens;
  const outputTokens = revisions.reduce(
    (sum, item) => sum + Number(metricsOf(item).outputTokens ?? 0),
    0,
  );
  console.log(
    `${violations.length === 0 ? '✓' : '✗'} ${minutes} 分钟语义验收；` +
      `升级 ${escalatedCount}/${revisions.length} 轮；停止尾 revision=${tail.revisionMs}ms`,
  );
  for (const violation of violations) console.log(`  ⚠ ${violation}`);
  reports.push({
    minutes,
    model: identity,
    sentenceModel: sentenceIdentity ?? null,
    passed: violations.length === 0,
    violations,
    rawChars: rawHistory.length,
    formattedChars: formattedSnapshot.length,
    simulatedSpeechMs: minutes * 60_000,
    probeWallMs: Date.now() - runStartedAt,
    stopTailRevisionMs: tail.revisionMs,
    escalatedRevisions: escalatedCount,
    tokenTotals: {
      inputTokens,
      cacheReadInputTokens,
      cacheWriteInputTokens,
      outputTokens,
      totalTokens: totalInputTokens + outputTokens,
    },
    cacheRatio: totalInputTokens > 0 ? cacheReadInputTokens / totalInputTokens : 0,
    formattedText: formattedSnapshot,
    revisions,
  });
}

const artifactDirectory = path.resolve(process.cwd(), '../../artifacts/qa');
mkdirSync(artifactDirectory, { recursive: true });
const outputPath = path.join(artifactDirectory, 'dictation-long-report.json');
writeFileSync(
  outputPath,
  `${JSON.stringify({ generatedAt: new Date().toISOString(), model: identity, sentenceModel: sentenceIdentity ?? null, reports }, null, 2)}\n`,
);
console.log(`\n报告：${outputPath}`);
process.exit(failed === 0 ? 0 : 1);
