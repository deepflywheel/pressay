import { LlmError, type LlmRuntime, type LlmRequest, type LlmResult } from '@deepflywheel/llm';
import { COMMAND_CONTEXT_SCHEMA, VOCABULARY_TERM_SCHEMA } from '@pressay/contracts';
import { z } from 'zod';

import {
  formatDraftRevision,
  type DraftModelMetrics,
} from '../../src/modules/speech-runs/draft-engine.js';
import {
  executeRewrite,
  RewriteInstructionUnclearError,
} from '../../src/modules/writing/rewrite-engine.js';
import { observeHttp, type HttpAttempt } from './http.mjs';

const common = {
  id: z.string().min(1),
  name: z.string().optional(),
  capability: z.string().optional(),
  locale: z.enum(['zh-CN', 'zh-TW', 'en-US']).optional(),
  reviewCriteria: z.string().optional(),
  vocabulary: z.array(VOCABULARY_TERM_SCHEMA).optional(),
  mustContain: z.array(z.string().min(1)).optional(),
  mustNotContain: z.array(z.string().min(1)).optional(),
  mustMatch: z
    .array(z.object({ source: z.string(), flags: z.string().default('u') }).strict())
    .optional(),
};
const caseSchema = z.discriminatedUnion('mode', [
  z
    .object({
      ...common,
      mode: z.literal('dictation'),
      deltas: z.array(z.string().min(1)).min(1),
      outputLanguage: z.string().optional(),
      stopTail: z.boolean().optional(),
      expectEmpty: z.boolean().optional(),
      expectEscalation: z.boolean().optional(),
      maxLengthRatio: z.number().positive().optional(),
      initialDraft: z
        .object({ rawHistory: z.string(), formattedSnapshot: z.string() })
        .strict()
        .optional(),
    })
    .strict(),
  z
    .object({
      ...common,
      mode: z.literal('command'),
      text: z.string(),
      instruction: z.string().min(1),
      semantics: z.literal('writing').optional(),
      context: COMMAND_CONTEXT_SCHEMA.optional(),
      expectDelivery: z.enum(['replace', 'insert']).optional(),
      expectRejected: z.boolean().optional(),
    })
    .strict(),
]);
export type ProbeCase = z.infer<typeof caseSchema>;

export function parseCases(input: unknown): ProbeCase[] {
  const cases = z.array(caseSchema).min(1).parse(input);
  for (const item of cases)
    if (item.mode === 'command' && item.semantics !== 'writing' && !item.text)
      throw new Error('旧指令需要素材');
  if (new Set(cases.map((item) => item.id)).size !== cases.length)
    throw new Error('用例 ID 必须唯一');
  for (const item of cases)
    for (const pattern of item.mustMatch ?? []) new RegExp(pattern.source, pattern.flags);
  return cases;
}

export interface ModelCall {
  readonly tier: 'bounded' | 'full' | 'command';
  readonly model: string;
  readonly messages: LlmRequest['messages'];
  readonly maxOutputTokens: number | undefined;
  readonly requestedTemperature: number | undefined;
  readonly startedAt: string;
  elapsedMs: number;
  completed: boolean;
  result?: LlmResult;
  error?: string;
  http: HttpAttempt[];
}
export interface CaseResult {
  readonly id: string;
  readonly locale: string;
  readonly completed: boolean;
  readonly elapsedMs: number;
  readonly formattedText: string;
  readonly calls: ModelCall[];
  readonly revisions: Array<{ formattedText: string; patch: unknown; metrics: DraftModelMetrics }>;
  readonly rejectedOutputs: Array<{
    attempt: number;
    code: string;
    output: string;
    revision: number;
  }>;
  readonly violations: string[];
  readonly screeningPassed: boolean;
  readonly reviewStatus: 'pending' | 'execution_failed';
  readonly error?: string;
}

function errorKind(error: unknown): string {
  if (error instanceof LlmError) return `LlmError:${error.code}`;
  // Dynamic provider errors may contain account/URL information; only categories are recorded, with explicit local capture fields specified in the body of the document.
  return error instanceof Error ? error.name : 'UnknownError';
}

export async function runCase(
  item: ProbeCase,
  runtime: LlmRuntime,
  boundedRuntime: LlmRuntime = runtime,
  options: {
    signal?: AbortSignal;
    onEvent?: (event: Record<string, unknown>) => void;
    minOutputTokens?: number;
    dictationRoute?: 'text' | 'production';
  } = {},
): Promise<CaseResult> {
  const calls: ModelCall[] = [];
  const revisions: CaseResult['revisions'] = [];
  const rejectedOutputs: CaseResult['rejectedOutputs'] = [];
  const emit = options.onEvent ?? (() => {});
  const wrap = (base: LlmRuntime, tier: ModelCall['tier']): LlmRuntime => ({
    identity: base.identity,
    async generate(request) {
      if (options.minOutputTokens !== undefined) {
        request = {
          ...request,
          maxOutputTokens: Math.max(request.maxOutputTokens ?? 0, options.minOutputTokens),
        };
      }
      const callIndex = calls.length;
      const row: ModelCall = {
        tier,
        model: base.identity.model,
        messages: request.messages,
        maxOutputTokens: request.maxOutputTokens,
        requestedTemperature: request.temperature,
        startedAt: new Date().toISOString(),
        completed: false,
        elapsedMs: 0,
        http: [],
      };
      calls.push(row);
      emit({ type: 'call_started', callIndex, call: row });
      const observer = observeHttp(undefined, (event) => emit({ ...event, callIndex }));
      row.http = observer.attempts;
      const start = performance.now();
      try {
        const result = await base.generate(request);
        row.completed = true;
        row.result = result;
        return result;
      } catch (error) {
        row.error = errorKind(error);
        throw error;
      } finally {
        row.elapsedMs = performance.now() - start;
        // The abort Promise of the SDK may occur earlier than the ClientRequest close; let Node handle the queued final state events.
        await new Promise<void>((resolve) => setImmediate(resolve));
        observer.stop();
        emit({ type: 'call_finished', callIndex, call: row });
      }
    },
    stream: (request) => base.stream(request),
  });
  const start = performance.now();
  let text = item.mode === 'dictation' ? (item.initialDraft?.formattedSnapshot ?? '') : '';
  let rawHistory = item.mode === 'dictation' ? (item.initialDraft?.rawHistory ?? '') : '';
  let error: string | undefined;
  try {
    if (item.mode === 'command') {
      const result = await executeRewrite(
        {
          text: item.text,
          instruction: item.instruction,
          ...(item.context ? { context: item.context } : {}),
          ...(item.semantics ? { semantics: item.semantics } : {}),
          ...(item.locale ? { displayLocale: item.locale } : {}),
          vocabulary: item.vocabulary ?? [],
          ...(options.signal ? { signal: options.signal } : {}),
        },
        wrap(runtime, 'command'),
      );
      if (item.expectRejected) throw new Error('越界要求未被拒绝');
      if (item.expectDelivery && result.delivery !== item.expectDelivery)
        throw new Error('交付意图不符合用例');
      text = result.text;
    } else {
      for (const [index, newRaw] of item.deltas.entries()) {
        const finalTail = Boolean(item.stopTail) && index === item.deltas.length - 1;
        const tier =
          finalTail || (options.dictationRoute !== 'production' && item.deltas.length === 1)
            ? 'full'
            : 'bounded';
        const result = await formatDraftRevision(
          {
            baseRevision: (item.initialDraft ? 1 : 0) + index,
            rawHistory,
            formattedSnapshot: text,
            newRaw,
            outputLanguage: item.outputLanguage ?? 'auto',
            vocabulary: item.vocabulary ?? [],
            ...(item.locale ? { displayLocale: item.locale } : {}),
            tier,
            finalTail,
            ...(options.signal ? { signal: options.signal } : {}),
            onPatchRejected: (rejected) =>
              rejectedOutputs.push({ ...rejected, revision: index + 1 }),
          },
          wrap(runtime, 'full'),
          wrap(boundedRuntime, 'bounded'),
          null,
          null,
        );
        if (
          tier === 'full'
            ? result.metrics.tier !== 'full'
            : result.metrics.tier !== 'bounded' && result.metrics.escalated !== true
        ) {
          throw new Error('模型层级与本次评测路由不一致');
        }
        text = result.formattedText;
        rawHistory += newRaw;
        revisions.push({ formattedText: text, patch: result.patch, metrics: result.metrics });
      }
    }
  } catch (caught) {
    if (
      !(
        item.mode === 'command' &&
        item.expectRejected &&
        caught instanceof RewriteInstructionUnclearError
      )
    )
      error = errorKind(caught);
  }
  const elapsedMs = performance.now() - start;
  const violations: string[] = error ? [`执行失败：${error}`] : [];
  if (item.mode === 'command' && item.expectRejected) {
    if (text !== '') violations.push('拒绝任务仍产生正文');
  } else if (item.mode === 'dictation' && item.expectEmpty === true) {
    if (text !== '') violations.push('预期清空但结果非空');
  } else if (!text.trim()) violations.push('结果为空');
  for (const word of item.mustContain ?? [])
    if (!text.toLowerCase().includes(word.toLowerCase())) violations.push(`缺少「${word}」`);
  for (const word of item.mustNotContain ?? [])
    if (text.toLowerCase().includes(word.toLowerCase())) violations.push(`不应包含「${word}」`);
  for (const pattern of item.mustMatch ?? []) {
    if (!new RegExp(pattern.source, pattern.flags).test(text))
      violations.push(`未匹配 /${pattern.source}/${pattern.flags}`);
  }
  if (item.mode === 'dictation') {
    const raw = (item.initialDraft?.rawHistory ?? '') + item.deltas.join('');
    if (item.maxLengthRatio && text.length > raw.length * item.maxLengthRatio)
      violations.push(`长度比超过 ${item.maxLengthRatio}`);
    const escalated = revisions.some((revision) => revision.metrics.escalated);
    if (item.expectEscalation === true && !escalated)
      violations.push('预期升级但全程未升级（漏升）');
    if (item.expectEscalation === false && escalated)
      violations.push('预期不升级但发生升级（误升）');
  }
  return {
    id: item.id,
    locale: item.locale ?? 'unspecified',
    completed: !error,
    elapsedMs,
    formattedText: text,
    calls,
    revisions,
    rejectedOutputs,
    violations,
    screeningPassed: violations.length === 0,
    reviewStatus: error ? 'execution_failed' : 'pending',
    ...(error ? { error } : {}),
  };
}

export function latency(values: readonly number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;
  return {
    samples: n,
    minMs: sorted[0] ?? null,
    medianMs: n ? (sorted[Math.floor((n - 1) / 2)]! + sorted[Math.floor(n / 2)]!) / 2 : null,
    maxMs: sorted[n - 1] ?? null,
  };
}

type SummaryRow = Pick<
  CaseResult,
  'completed' | 'elapsedMs' | 'screeningPassed' | 'reviewStatus'
> & {
  calls: Array<Pick<ModelCall, 'completed' | 'elapsedMs' | 'http'>>;
  id?: string;
  rejectedOutputs?: Array<{ code: string }>;
};

export function summarize(rows: readonly SummaryRow[]) {
  const calls = rows.flatMap((row) => row.calls);
  const http = calls.flatMap((call) => call.http);
  const succeeded = http.filter((attempt) => attempt.succeeded).length;
  const observationComplete =
    calls.length > 0 &&
    calls.every(
      (call) => call.http.length > 0 && call.http.every((attempt) => attempt.elapsedMs !== null),
    );
  const affected = rows.filter((row) => row.rejectedOutputs?.length);
  const rejections = affected.flatMap((row) => row.rejectedOutputs ?? []);
  const byCode: Record<string, number> = {};
  for (const rejection of rejections) byCode[rejection.code] = (byCode[rejection.code] ?? 0) + 1;
  return {
    cases: rows.length,
    completed: rows.filter((row) => row.completed).length,
    screeningPassed: rows.filter((row) => row.screeningPassed).length,
    pendingReview: rows.filter((row) => row.reviewStatus === 'pending').length,
    modelCalls: calls.length,
    patchRejections: {
      total: rejections.length,
      affectedExecutions: affected.length,
      affectedCases: new Set(affected.map((row) => row.id)).size,
      byCode,
    },
    api: {
      attempted: http.length,
      succeeded,
      failed: http.length - succeeded,
      observationComplete,
      successRate: observationComplete && http.length ? succeeded / http.length : null,
    },
    modelLatencyMs: latency(calls.filter((call) => call.completed).map((call) => call.elapsedMs)),
    failedModelLatencyMs: latency(
      calls.filter((call) => !call.completed).map((call) => call.elapsedMs),
    ),
    caseLatencyMs: latency(rows.filter((row) => row.completed).map((row) => row.elapsedMs)),
    failedCaseLatencyMs: latency(rows.filter((row) => !row.completed).map((row) => row.elapsedMs)),
  };
}

/** The release regression is only performed when the upstream is unresponsive, unavailable, or throttling prevents rerunning. Once a patch rejection occurs, the content is considered a failure, and no rerun will be performed. */
const UPSTREAM_FAILURES = new Set([
  'LlmError:aborted',
  'LlmError:timeout',
  'LlmError:unavailable',
  'LlmError:rate_limited',
]);
export const UPSTREAM_RETRY_LIMIT = 2;

export function upstreamRetryable(row: Pick<CaseResult, 'error' | 'rejectedOutputs'>): boolean {
  return (
    row.error !== undefined && UPSTREAM_FAILURES.has(row.error) && row.rejectedOutputs.length === 0
  );
}

/** Rows represent each final result; attempts include executions that are rerun. HTTP observations and patch rejections are determined based on the total number of executions. */
export function probePassed(
  rows: readonly SummaryRow[],
  finished: boolean,
  rejectPatchErrors: boolean,
  attempts: readonly SummaryRow[] = rows,
): boolean {
  const stats = summarize(attempts);
  return (
    finished &&
    rows.every((row) => row.completed && row.screeningPassed) &&
    stats.api.observationComplete &&
    (!rejectPatchErrors || stats.patchRejections.total === 0)
  );
}
