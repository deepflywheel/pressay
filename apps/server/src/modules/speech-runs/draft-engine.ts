import type {
  DictationContext,
  DisplayLocale,
  PunctuationStyle,
  VocabularyTerm,
} from '@pressay/contracts';
import {
  LlmError,
  type LlmCallDiagnostics,
  type LlmRuntime,
  type LlmUsage,
} from '@deepflywheel/llm';

import type { SpeechRunCallTiming } from '../../data-access/speech-run-timing.repository.js';
import { buildDictationPrompt } from '../../prompts/index.js';
import { parseSegment } from './segmented-output.js';
import { selectPriorityResult } from './priority-race.js';
import { recordAlarmMetric } from '../../platform/alarm-metrics.js';
import { boundedRaceBranches, raceRuntimes } from '../../integrations/llm/race.js';
import { captureDictationExchange } from '../../platform/capture.js';
import { logServerEvent } from '../../platform/logger.js';

import {
  buildFullRepairPrompt,
  buildFullRevisionPrompt,
  buildFullSystem,
  relevantUniqueAnchors,
  type FullCheckpoint,
  type FullEscalation,
} from '../../prompts-legacy/dictation/full.js';
import {
  buildBoundedRevisionPrompt,
  buildBoundedSystem,
  BOUNDED_TAIL_WINDOW_CHARS,
} from '../../prompts-legacy/dictation/bounded.js';
import {
  applyExactTextPatch,
  parseExactTextPatch,
  parseBoundedPatchOutput,
  PATCH_BOF,
  PATCH_EOF,
  PatchRejectedError,
  type ExactTextPatch,
  type BoundedAnchorContext,
} from './exact-text-patch.js';
import {
  getRefineRuntime,
  getNumberedRefineRuntimes,
  getBoundedRuntime,
  getFullRaceRuntime,
  getFullBailianRuntime,
  RefineNotConfiguredError,
} from '../../integrations/llm/refine-provider.js';

const MAX_DRAFT_CHARS = 100_000;
const MAX_PATCH_OUTPUT_TOKENS = 4_096;
const BOUNDED_PATCH_OUTPUT_TOKENS = 1_024;
const PATCH_REPAIR_ATTEMPTS = 1;
const DRAFT_REVISION_TIMEOUT_MS = 15_000;
const SEGMENT_TIMEOUT_MS = 5_000;
const FULL_RACE_PRIORITY_WAIT_MS = 1_500;
const FIRST_RACE_WINNERS = ['primary', 'secondary', 'tertiary'] as const;
const FIRST_RACE_METRIC_SIDES = ['primary', 'race', 'bailian'] as const;
export type FullRaceWinner = (typeof FIRST_RACE_WINNERS)[number] | number;

export type DraftRevisionTier = 'bounded' | 'full';

export interface DraftCallTiming extends Omit<SpeechRunCallTiming, 'phase'> {
  inputChars: number;
  outputChars: number | null;
}

interface DraftLanguageOptions {
  readonly outputLanguage: string;
  readonly punctuationStyle?: PunctuationStyle | undefined;
  readonly displayLocale?: DisplayLocale | undefined;
  readonly vocabulary: readonly VocabularyTerm[];
}

export interface DraftRevisionInput extends FullCheckpoint, DraftLanguageOptions {
  readonly onEscalation?: (reason: NonNullable<DraftCallTiming['escalation']>) => void;
  readonly onModelCall?: (call: DraftCallTiming) => void;
  /** The terminated branch has been included in the run cost settlement; the result does not need to wait for the opponent. */
  readonly onModelWork?: (pending: Promise<unknown>) => void;
  /** Only fill in the missing usage of the losing competitor; independent of the actual call sequence. */
  readonly onModelUsageEstimate?: (model: string, usage: LlmUsage) => void;
  /** QA calculates the success rate of independent requests; the same model must also be able to distinguish between requests. */
  readonly onFullRaceWinner?: (branch: FullRaceWinner) => void;
  readonly context?: DictationContext;
  readonly baseRevision: number;
  readonly newRaw: string;
  /** Default full; bounded indicates limited context round priority, upgrade when necessary. */
  readonly tier?: DraftRevisionTier;
  /** stop Tailwheel: Prompt forces reconciliation routing, see full-prompt. */
  readonly finalTail?: boolean;
  readonly system?: string;
  readonly boundedSystem?: string;
  readonly signal?: AbortSignal;
  readonly operationId?: string;
  readonly segmented?: {
    readonly priorityExpired: AbortSignal;
    readonly tailStartedAt?: number | undefined;
  };
  /** QA can inspect the output; production diagnostics only use stable code, and the main text should not be persisted. */
  readonly onPatchRejected?: (event: {
    readonly attempt: number;
    readonly code: string;
    readonly model?: string;
    readonly callStartMs?: number;
    readonly output: string;
  }) => void;
}

export interface DraftModelMetrics {
  readonly modelMs: number;
  readonly attempts: number;
  /** Final level of this patch. */
  readonly tier?: DraftRevisionTier;
  /** After a limited context round of explicit upgrade or mechanical rejection, it transitions to a full context round. */
  readonly escalated?: boolean;
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly cacheReadInputTokens?: number;
  readonly cacheWriteInputTokens?: number;
}

export interface DraftRevisionResult {
  readonly formattedText: string;
  readonly rest?: string;
  /** The original number of characters for a full response that meets the final criteria; the return value for the competition is naturally based on the outcome of the winning team, not provided for the bounded case. */
  readonly fullOutputChars?: number;
  readonly patch: ExactTextPatch;
  readonly metrics: DraftModelMetrics;
  readonly system: string;
}

/**
 * Solve the minimum Patch for this round.
 *
 * When tier=bounded, the finite context round is executed first: small models only see the tail window and candidate segments; explicitly need_full_context
 * Or, if there is a mechanical rejection, it will be upgraded to the full context tier. When the default or full tier is used, the complete Raw/Formatted context will be directly used.
 * Each model mechanical verification failure can be fixed once within the complete context round; no fuzzy application or partial submission is allowed.
 */
export async function formatDraftRevision(
  input: DraftRevisionInput,
  runtime: LlmRuntime | readonly LlmRuntime[] | null = getNumberedRefineRuntimes() ??
    getRefineRuntime(),
  boundedRuntime: LlmRuntime | null = getBoundedRuntime(),
  fullRaceRuntime: LlmRuntime | null = getFullRaceRuntime(),
  fullBailianRuntime: LlmRuntime | null = getFullBailianRuntime(),
): Promise<DraftRevisionResult> {
  const numbered = runtime && !('identity' in runtime) ? runtime : null;
  const primary = runtime && 'identity' in runtime ? runtime : numbered?.[0];
  if (!primary) throw new RefineNotConfiguredError();
  const system = input.system ?? buildFullSystem(promptContext(input));
  if (
    input.segmented?.tailStartedAt !== undefined &&
    Date.now() - input.segmented.tailStartedAt >= SEGMENT_TIMEOUT_MS
  ) {
    throw new DOMException('模型调用段已超时', 'TimeoutError');
  }
  const timeoutSignal = AbortSignal.timeout(
    input.segmented
      ? Math.max(
          0,
          SEGMENT_TIMEOUT_MS -
            (input.segmented.tailStartedAt === undefined
              ? 0
              : Math.max(0, Date.now() - input.segmented.tailStartedAt)),
        )
      : DRAFT_REVISION_TIMEOUT_MS,
  );
  const signal = input.signal ? AbortSignal.any([input.signal, timeoutSignal]) : timeoutSignal;
  const scoped = { ...input, signal };

  let escalation: FullEscalation | undefined;
  let carriedUsage: LlmUsage = {};
  let carriedAttempts = 0;
  if (input.tier === 'bounded') {
    const attempt = await raceBoundedRevision(
      scoped,
      system,
      boundedRuntime ?? primary,
      numbered
        ? (numbered.slice(1).find((model) => model.identity.provider === 'bailian') ?? null)
        : fullBailianRuntime,
    );
    if (attempt.result) return attempt.result;
    escalation = { reason: attempt.escalationReason };
    carriedUsage = attempt.usage;
    carriedAttempts = attempt.attempts;
  }

  const original = input.segmented ? null : buildFullRevisionPrompt(system, scoped, escalation);
  const options: FullTierOptions = {
    escalated: Boolean(escalation),
    initialUsage: carriedUsage,
    initialAttempts: carriedAttempts,
  };
  const branches = numbered ?? [
    primary,
    ...(fullRaceRuntime ? [fullRaceRuntime] : []),
    ...(fullBailianRuntime ? [fullBailianRuntime] : []),
  ];
  if (branches.length === 1 && original)
    return executeDraftPatch(scoped, system, original, primary, options);
  const controllers = branches.map(() => new AbortController());
  const branchCalls: DraftCallTiming[][] = branches.map(() => []);
  let winnerIndex: number | undefined;
  const work = branches.map((model, index) => {
    const side = numbered
      ? (FIRST_RACE_METRIC_SIDES[index] ?? 'additional')
      : index === 0
        ? 'primary'
        : index === 1 && fullRaceRuntime
          ? 'race'
          : 'bailian';
    let callStartMs: number | undefined;
    const branch = {
      ...scoped,
      signal: AbortSignal.any([signal, controllers[index]!.signal]),
      onModelCall: (call: DraftCallTiming) => {
        branchCalls[index]!.push(call);
        callStartMs = call.startMs;
        // Continuous failures by the racing side will be masked by the other side, only appearing as a slowdown; calls canceled by the opponent are not considered failures.
        if (call.outcome !== 'cancelled') {
          recordAlarmMetric('LlmRaceCall', {
            Side: side,
            Outcome: call.outcome === 'completed' ? 'completed' : 'failed',
          });
        }
        input.onModelCall?.(call);
      },
      onPatchRejected: (
        event: Parameters<NonNullable<DraftRevisionInput['onPatchRejected']>>[0],
      ) => {
        input.onPatchRejected?.({
          ...event,
          ...(callStartMs === undefined ? {} : { callStartMs }),
        });
      },
    };
    const pending = original
      ? executeDraftPatch(branch, system, original, model, options)
      : executeSegment(branch, model);
    input.onModelWork?.(pending);
    return pending;
  });
  try {
    const priorityExpired =
      input.segmented?.priorityExpired ??
      (numbered && branches.length > 1 ? AbortSignal.timeout(FULL_RACE_PRIORITY_WAIT_MS) : null);
    const winner = priorityExpired
      ? await selectPriorityResult(
          work,
          priorityExpired,
          timeoutSignal,
          input.signal,
          (result, candidates) => faithfulFinal(input, result, candidates),
        )
      : await Promise.any(
          work.map((pending, index) => pending.then((result) => ({ result, index }))),
        );
    winnerIndex = winner.index;
    input.onFullRaceWinner?.(
      !numbered && winner.index === 1 && !fullRaceRuntime
        ? 'tertiary'
        : (FIRST_RACE_WINNERS[winner.index] ?? winner.index + 1),
    );
    return winner.result;
  } catch (error) {
    signal.throwIfAborted();
    // Retain the existing higher-level error types, rather than changing the recovery path using AggregateError.
    if (error instanceof AggregateError) throw error.errors[0];
    throw error;
  } finally {
    for (const controller of controllers) controller.abort();
    const estimates = Promise.allSettled(work).then(() => {
      if (winnerIndex === undefined) return;
      // Only the last call that produces a qualified patch is copied; the cumulative usage before the fix and bounded is not copied.
      const winner = branchCalls[winnerIndex]!.at(-1);
      if (!winner || !hasReportedUsage(winner)) return;
      for (const call of branchCalls.flatMap((calls, index) =>
        index === winnerIndex ? [] : calls,
      )) {
        if (hasReportedUsage(call)) continue;
        input.onModelUsageEstimate?.(call.model, {
          ...(winner.inputTokens === null ? {} : { inputTokens: winner.inputTokens }),
          ...(winner.outputTokens === null ? {} : { outputTokens: winner.outputTokens }),
          ...(winner.cacheReadInputTokens === null
            ? {}
            : { cacheReadInputTokens: winner.cacheReadInputTokens }),
          ...(winner.cacheWriteInputTokens === null
            ? {}
            : { cacheWriteInputTokens: winner.cacheWriteInputTokens }),
        });
      }
    });
    input.onModelWork?.(estimates);
  }
}

function hasReportedUsage(call: DraftCallTiming): boolean {
  return (
    call.inputTokens !== null ||
    call.outputTokens !== null ||
    call.cacheReadInputTokens !== null ||
    call.cacheWriteInputTokens !== null
  );
}

interface BoundedAttemptOutcome {
  readonly result?: DraftRevisionResult;
  readonly escalationReason: string;
  readonly usage: LlmUsage;
  readonly attempts: number;
}

/**
 * For older versions, the first qualified patch or upgrade result is selected based on limited context. For more information, see the product behavior.
 * The cancelled route has no provider reports, estimated based on the winning party's usage; without the BaLian configuration, there is only the original route.
 */
async function raceBoundedRevision(
  input: DraftRevisionInput & { readonly signal: AbortSignal },
  system: string,
  runtime: LlmRuntime,
  bailianRuntime: LlmRuntime | null,
): Promise<BoundedAttemptOutcome> {
  if (!bailianRuntime) return attemptBoundedRevision(input, system, runtime);
  const branches = boundedRaceBranches(runtime, bailianRuntime);
  const settled = await raceRuntimes(
    branches,
    (model, signal) => attemptBoundedRevision({ ...input, signal }, system, model),
    { signal: input.signal, ...(input.onModelWork ? { onWork: input.onModelWork } : {}) },
  );
  // Since the winning party does not have actual provider reports, it is impossible to estimate. Therefore, no empty usage is recorded for the losing party.
  const reported = Object.values(settled.value.usage).some((value) => value !== undefined);
  for (const index of reported ? settled.cancelled : []) {
    input.onModelUsageEstimate?.(branches[index]!.runtime.identity.model, settled.value.usage);
  }
  return settled.value;
}

/**
 * Limited Context Loop: Small model calls with each sentence. Any parsing, anchor, or mechanical verification failures are not repaired at this level.
 * Instead of explicit upgrades, the full context naturally resolves most of the reasons for failure in limited contexts.
 */
async function attemptBoundedRevision(
  input: DraftRevisionInput & { readonly signal: AbortSignal },
  system: string,
  runtime: LlmRuntime,
): Promise<BoundedAttemptOutcome> {
  const startedAt = Date.now();
  const boundedSystem = input.boundedSystem ?? buildBoundedSystem(promptContext(input));
  const snapshot = input.formattedSnapshot;
  const tailStart = Math.max(0, snapshot.length - BOUNDED_TAIL_WINDOW_CHARS);
  const tailWindow = snapshot.slice(tailStart);
  const candidates =
    tailStart > 0
      ? relevantUniqueAnchors(snapshot, `${input.rawHistory.slice(-240)}\n${input.newRaw}`).filter(
          (anchor) => snapshot.indexOf(anchor) < tailStart,
        )
      : [];
  const prompt = buildBoundedRevisionPrompt(boundedSystem, {
    tailWindow,
    truncated: tailStart > 0,
    candidates,
    newRaw: input.newRaw,
    ...(input.context ? { context: input.context } : {}),
  });
  const result = await measuredGenerate(input, runtime, 'bounded', 1, {
    messages: prompt.messages,
    temperature: 0,
    maxOutputTokens: Math.min(
      BOUNDED_PATCH_OUTPUT_TOKENS,
      Math.max(256, Math.ceil(input.newRaw.length * 1.8) + 128),
    ),
    signal: input.signal,
  });
  const output = result.text.trim();
  const capture = (details: Record<string, unknown>): void => {
    if (!input.context)
      captureDictationExchange({
        event: 'draft.model_call',
        tier: 'bounded',
        operation_id: input.operationId,
        base_revision: input.baseRevision,
        attempt: 1,
        base: input.formattedSnapshot,
        raw_history: input.rawHistory,
        new_raw: input.newRaw,
        prompt: prompt.messages,
        completion: output,
        finish_reason: result.finishReason,
        ...details,
      });
  };
  const escalate = (reason: string, code?: string): BoundedAttemptOutcome => {
    capture({
      outcome: 'escalated',
      escalation_reason: reason,
      ...(code ? { rejection: code } : {}),
    });
    logServerEvent('info', {
      eventName: 'voice.draft.bounded_escalated',
      ...(input.operationId ? { operationId: input.operationId } : {}),
      attrs: {
        base_revision: input.baseRevision,
        revision_kind: 'bounded',
        ...(code ? { rejection: code } : {}),
        section_lengths: prompt.sectionLengths,
        output_chars: output.length,
      },
    });
    return { escalationReason: reason, usage: result.usage, attempts: 1 };
  };
  try {
    if (result.finishReason === 'length') {
      throw new PatchRejectedError('invalid_shape', '有限上下文轮输出被模型长度上限截断');
    }
    const decision = parseBoundedPatchOutput(output);
    if (decision.kind === 'escalate') {
      input.onEscalation?.('model_requested');
      return escalate(decision.reason || '有限上下文模型请求完整上下文');
    }
    if (hasRiskyBoundedRewrite(decision.patch)) {
      input.onEscalation?.('unsafe_patch');
      return escalate(
        '有限上下文 Patch 试图大范围删除或低重合重写旧稿，转完整上下文确认',
        'destructive_change',
      );
    }
    if (decision.patch.some(([, target]) => target === PATCH_BOF)) {
      input.onEscalation?.('invisible_prefix');
      return escalate('有限上下文模型试图修改不可见的文首');
    }
    const anchorContext: BoundedAnchorContext = { tailStart, candidates };
    const applied = validateAndApplyPatch(input, decision.patch, 0, anchorContext);
    capture({ outcome: 'applied', patch: decision.patch, applied_text: applied });
    return {
      result: {
        formattedText: applied,
        patch: decision.patch,
        system,
        metrics: {
          ...metrics(startedAt, 1, result.usage),
          tier: 'bounded',
          escalated: false,
        },
      },
      escalationReason: '',
      usage: result.usage,
      attempts: 1,
    };
  } catch (error) {
    if (!(error instanceof PatchRejectedError)) throw error;
    input.onPatchRejected?.({ attempt: 1, code: error.code, output });
    input.onEscalation?.('patch_rejected');
    return escalate(error.message, error.code);
  }
}

/** Limited context iteration only performs local modifications; there is an unconditional risk of significant information loss, without the need for any language-specific keywords. */
function hasRiskyBoundedRewrite(patch: ExactTextPatch): boolean {
  const longTargetChars = 32;
  for (const [operation, target, content] of patch) {
    if (target === PATCH_BOF || target === PATCH_EOF || target.length < longTargetChars) continue;
    if (operation === 'delete') return true;
    if (operation !== 'replace') continue;
    const sharedPrefix = commonPrefixLength(target, content);
    if (sharedPrefix * 2 < target.length) return true;
  }
  return false;
}

function commonPrefixLength(left: string, right: string): number {
  const maximum = Math.min(left.length, right.length);
  let index = 0;
  while (index < maximum && left[index] === right[index]) index += 1;
  return index;
}

interface FullTierOptions {
  readonly escalated: boolean;
  readonly initialUsage: LlmUsage;
  readonly initialAttempts: number;
}

async function executeDraftPatch(
  input: DraftRevisionInput,
  system: string,
  original: ReturnType<typeof buildFullRevisionPrompt>,
  runtime: LlmRuntime,
  options: FullTierOptions = { escalated: false, initialUsage: {}, initialAttempts: 0 },
): Promise<DraftRevisionResult> {
  const startedAt = Date.now();
  let prompt = original;
  let aggregateUsage: LlmUsage = options.initialUsage;
  let rejectedOutput = '';
  let rejection: PatchRejectedError | null = null;
  for (let attempt = 0; attempt <= PATCH_REPAIR_ATTEMPTS; attempt += 1) {
    if (attempt > 0 && rejection) {
      prompt = buildFullRepairPrompt(original, rejectedOutput, rejection.code, input);
    }
    const result = await measuredGenerate(input, runtime, 'full', attempt + 1, {
      messages: prompt.messages,
      temperature: 0,
      maxOutputTokens: MAX_PATCH_OUTPUT_TOKENS,
      ...(input.signal ? { signal: input.signal } : {}),
    });
    aggregateUsage = addUsage(aggregateUsage, result.usage);
    rejectedOutput = result.text.trim();
    try {
      if (result.finishReason === 'length') {
        throw new PatchRejectedError('invalid_shape', 'Patch 输出被模型长度上限截断');
      }
      if (result.finishReason !== 'stop' || result.toolCalls.length > 0) {
        throw new PatchRejectedError('invalid_shape', 'Patch 未正常完整结束');
      }
      const patch = parseExactTextPatch(rejectedOutput);
      const applied = validateAndApplyPatch(input, patch, attempt);
      if (!input.context)
        captureDictationExchange({
          event: 'draft.model_call',
          tier: 'full',
          operation_id: input.operationId,
          base_revision: input.baseRevision,
          attempt: attempt + 1,
          escalated: options.escalated,
          base: input.formattedSnapshot,
          raw_history: input.rawHistory,
          new_raw: input.newRaw,
          prompt: prompt.messages,
          completion: rejectedOutput,
          finish_reason: result.finishReason,
          outcome: 'applied',
          patch,
          applied_text: applied,
        });
      return {
        formattedText: applied,
        fullOutputChars: result.text.length,
        patch,
        system,
        metrics: {
          ...metrics(startedAt, options.initialAttempts + attempt + 1, aggregateUsage),
          tier: 'full',
          escalated: options.escalated,
        },
      };
    } catch (error) {
      if (!(error instanceof PatchRejectedError)) throw error;
      rejection = error;
      if (!input.context)
        captureDictationExchange({
          event: 'draft.model_call',
          tier: 'full',
          operation_id: input.operationId,
          base_revision: input.baseRevision,
          attempt: attempt + 1,
          escalated: options.escalated,
          base: input.formattedSnapshot,
          raw_history: input.rawHistory,
          new_raw: input.newRaw,
          prompt: prompt.messages,
          completion: rejectedOutput,
          finish_reason: result.finishReason,
          outcome: 'rejected',
          rejection: error.code,
          rejection_message: error.message,
        });
      input.onPatchRejected?.({
        attempt: attempt + 1,
        code: error.code,
        model: runtime.identity.model,
        output: rejectedOutput,
      });
      logServerEvent('warn', {
        eventName: 'voice.draft.patch_rejected',
        ...(input.operationId ? { operationId: input.operationId } : {}),
        attrs: {
          base_revision: input.baseRevision,
          revision_kind: 'full',
          attempt: attempt + 1,
          rejection: error.code,
          section_lengths: prompt.sectionLengths,
          output_chars: rejectedOutput.length,
        },
      });
    }
  }

  throw rejection ?? new PatchRejectedError('invalid_shape', 'Patch 未通过机械校验');
}

async function executeSegment(
  input: DraftRevisionInput,
  runtime: LlmRuntime,
): Promise<DraftRevisionResult> {
  const startedAt = Date.now();
  const messages = buildDictationPrompt({
    punctuationStyle: input.punctuationStyle,
    outputLanguage: input.outputLanguage,
    displayLocale: input.displayLocale,
    vocabulary: input.vocabulary,
    previous: input.formattedSnapshot,
    raw: input.newRaw,
    finalTail: Boolean(input.finalTail),
    dictationContext: input.context,
  });
  let usage: LlmUsage = {};
  let rejection: PatchRejectedError | undefined;
  const attempts = input.finalTail ? 1 : 2;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const result = await measuredGenerate(input, runtime, 'full', attempt, {
      messages: rejection
        ? [
            ...messages,
            {
              role: 'user',
              content: `上次结果未通过校验（${rejection.code}）。重新给出完整 JSON。`,
            },
          ]
        : messages,
      temperature: 0,
      maxOutputTokens: MAX_PATCH_OUTPUT_TOKENS,
      ...(input.signal ? { signal: input.signal } : {}),
    });
    usage = addUsage(usage, result.usage);
    try {
      if (result.finishReason !== 'stop' || result.toolCalls.length > 0) {
        throw new PatchRejectedError('invalid_shape', '段输出未完整结束');
      }
      const segment = parseSegment(
        result.text,
        input.formattedSnapshot,
        input.newRaw,
        Boolean(input.finalTail),
      );
      assertTailPreserved(input, segment.formattedText, segment.rest);
      return {
        ...segment,
        fullOutputChars: result.text.length,
        system: '',
        metrics: { ...metrics(startedAt, attempt, usage), tier: 'full' },
      };
    } catch (error) {
      if (!(error instanceof PatchRejectedError)) throw error;
      rejection = error;
      input.onPatchRejected?.({
        attempt,
        code: error.code,
        model: runtime.identity.model,
        output: result.text,
      });
    }
  }
  throw rejection;
}

/** Two-level shared mechanical verification and atomic application; any failure is reported as PatchRejectedError. */
function validateAndApplyPatch(
  input: DraftRevisionInput,
  patch: ExactTextPatch,
  attempt: number,
  anchorContext?: BoundedAnchorContext,
): string {
  assertNewRawConsumed(input.newRaw, patch, attempt);
  const applied = applyExactTextPatch(
    input.formattedSnapshot,
    patch,
    MAX_DRAFT_CHARS,
    anchorContext,
  );
  assertNoBoundaryPunctuationConflict(input.formattedSnapshot, patch);
  assertDependentQuantityMerged(input.rawHistory, input.formattedSnapshot, input.newRaw, patch);
  assertNoInventedCalendarYear(
    `${input.rawHistory}${input.newRaw}`,
    input.formattedSnapshot,
    applied.text,
    input.outputLanguage !== 'auto' && attempt > 0,
  );
  assertStructureMarkers(input.newRaw, applied.text, structureScript(input));
  assertNumberedSectionIntegrity(`${input.rawHistory}${input.newRaw}`, applied.text);
  assertCleanDraftSurface(
    input.formattedSnapshot,
    input.newRaw,
    applied.text,
    input.outputLanguage !== 'auto' && attempt > 0,
  );
  assertTailPreserved(input, applied.text);
  assertSubstantiveConsumption(input.formattedSnapshot, input.newRaw, applied.text);
  assertBoundedGrowth(input.formattedSnapshot, input.newRaw, applied.text, input.outputLanguage);
  assertCatastrophicShrinkConfirmed(input.formattedSnapshot, applied.text, attempt);
  return applied.text;
}

/** Non-empty inputs cannot be silently ignored by a single empty Patch; no-op functions in any language require a second confirmation. */
function assertNewRawConsumed(newRaw: string, patch: ExactTextPatch, attempt: number): void {
  if (patch.length > 0 || !newRaw.trim() || isPureSpeechNoise(newRaw)) return;
  // The operation of finalizing the manuscript in any language may indeed not require changes; the server does not guess semantic roles based on keywords.
  // However, the model must be confirmed through a single fix in the same context to prevent the regular text from being accidentally overwritten by empty patches.
  if (attempt > 0) return;
  throw new PatchRejectedError('unconsumed_raw', '非空 NEW_RAW 正文没有被 Patch 接受');
}

function isPureSpeechNoise(raw: string): boolean {
  const compact = raw.toLocaleLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
  // ASR may treat the period automatically added by the provider as a separate stable final; punctuation itself does not have any significance.
  // New semantics: If the model determines that the snapshot already has a correct boundary, [] represents a valid consumption result.
  if (!compact) return true;
  return /^(?:(?:嗯|呃|额|啊|唔|诶|欸|那个|就是|然后|停顿|um|uh|erm|hmm))+$/u.test(compact);
}

const NUMBERED_ITEM_PATTERN =
  /(?<![\p{L}\p{N}])第\s*(\d{1,3}|[零〇一二三四五六七八九十百两]{1,5})\s*项(?:\s*(?:是|为|[:：]))?\s*([^\s。；，,：:\n]{1,32})/gu;

/**
 * Script the numbered-item skeleton is expected in. Translation into a non-Chinese language carries no Chinese
 * marker to check; Traditional output writes 項 and converts the topic, so only the ordinal can be matched.
 */
function structureScript(input: DraftRevisionInput): 'simplified' | 'traditional' | null {
  const target = input.outputLanguage === 'auto' ? null : input.outputLanguage;
  if (target && !target.startsWith('zh')) return null;
  const locale = target ?? input.displayLocale ?? 'zh-CN';
  return locale === 'zh-TW' || locale === 'zh-HK' ? 'traditional' : 'simplified';
}

/** Clearly numbered entries are mechanically identifiable semantic skeletons, allowing for variations in numerical glyphs without the entire entry disappearing. */
function assertStructureMarkers(
  newRaw: string,
  result: string,
  script: 'simplified' | 'traditional' | null,
): void {
  if (!script) return;
  for (const match of newRaw.matchAll(NUMBERED_ITEM_PATTERN)) {
    const ordinal = parseOrdinal(match[1]!);
    const topic = match[2]!;
    const alternatives = [String(ordinal), chineseInteger(ordinal)]
      .filter((value, index, all) => all.indexOf(value) === index)
      .map(escapeRegExp)
      .join('|');
    const required = new RegExp(
      script === 'simplified'
        ? `第\\s*(?:${alternatives})\\s*项(?:\\s*(?:是|为|[:：]))?\\s*${escapeRegExp(topic)}`
        : `第\\s*(?:${alternatives})\\s*[项項]`,
      'u',
    );
    if (!required.test(result)) {
      throw new PatchRejectedError(
        'missing_structure_marker',
        `Patch 丢失了第 ${String(ordinal)} 项及其主题`,
      );
    }
  }
}

/** Progress/risks/next steps for items numbered sequentially; avoid crossing the next numbered item to prevent duplicate templates from being grouped incorrectly. */
function assertNumberedSectionIntegrity(source: string, result: string): void {
  const sourceItems = [...source.matchAll(NUMBERED_ITEM_PATTERN)];
  for (const [index, match] of sourceItems.entries()) {
    const ordinal = parseOrdinal(match[1]!);
    const topic = match[2]!;
    const sourceStart = match.index ?? 0;
    const sourceEnd = sourceItems[index + 1]?.index ?? source.length;
    const sourceContent = source.slice(sourceStart + match[0].length, sourceEnd);
    const resultMarker = numberedItemRegExp(ordinal, topic).exec(result);
    if (!resultMarker || resultMarker.index === undefined) continue;
    if (resultMarker.index > 0 && result[resultMarker.index - 1] !== '\n') {
      throw new PatchRejectedError(
        'misordered_structure',
        `第 ${String(ordinal)} 项与上一项粘在同一行`,
      );
    }
    const resultTail = result.slice(resultMarker.index + resultMarker[0].length);
    const nextMarker =
      /(?<![\p{L}\p{N}])第\s*(?:\d{1,3}|[零〇一二三四五六七八九十百两]+)\s*项/gu.exec(resultTail);
    const resultBlock = resultTail.slice(0, nextMarker?.index ?? resultTail.length);
    const requiredLabels = [
      ['进展', /进展/u],
      ['风险', /风险/u],
      ['下一步', /下一步/u],
    ] as const;
    for (const [label, pattern] of requiredLabels) {
      if (!pattern.test(sourceContent) || pattern.test(resultBlock)) continue;
      throw new PatchRejectedError(
        'misordered_structure',
        `第 ${String(ordinal)} 项的${label}被遗漏或移动到下一编号之后`,
      );
    }
    for (const [label, pattern] of requiredLabels) {
      const sourceCount = occurrencesByPattern(sourceContent, pattern);
      const resultCount = occurrencesByPattern(resultBlock, pattern);
      if (sourceCount === 0 || resultCount <= sourceCount) continue;
      throw new PatchRejectedError(
        'misordered_structure',
        `第 ${String(ordinal)} 项的${label}被重复生成`,
      );
    }
    const sourceOrder = requiredLabels
      .filter(([, pattern]) => pattern.test(sourceContent))
      .sort((left, right) => sourceContent.search(left[1]) - sourceContent.search(right[1]));
    const resultOrder = requiredLabels
      .filter(([, pattern]) => pattern.test(resultBlock))
      .sort((left, right) => resultBlock.search(left[1]) - resultBlock.search(right[1]));
    if (
      sourceOrder.length >= 2 &&
      sourceOrder.map(([label]) => label).join('|') !==
        resultOrder.map(([label]) => label).join('|')
    ) {
      throw new PatchRejectedError(
        'misordered_structure',
        `第 ${String(ordinal)} 项的结构标签顺序被改变`,
      );
    }
  }
}

function occurrencesByPattern(text: string, pattern: RegExp): number {
  return [...text.matchAll(new RegExp(pattern.source, 'gu'))].length;
}

function numberedItemRegExp(ordinal: number, topic: string): RegExp {
  const alternatives = [String(ordinal), chineseInteger(ordinal)]
    .filter((value, index, all) => all.indexOf(value) === index)
    .map(escapeRegExp)
    .join('|');
  return new RegExp(
    `(?<![\\p{L}\\p{N}])第\\s*(?:${alternatives})\\s*项(?:\\s*(?:是|为|[:：]))?\\s*${escapeRegExp(topic)}`,
    'u',
  );
}

function assertNoBoundaryPunctuationConflict(base: string, patch: ExactTextPatch): void {
  if (!/[。！？.!?；;]\s*$/u.test(base)) return;
  for (const [operation, target, content] of patch) {
    if (
      operation === 'insert_after' &&
      target === PATCH_EOF &&
      /^\s*[。！？.!?；;]/u.test(content)
    ) {
      throw new PatchRejectedError(
        'conflicting_boundary_punctuation',
        '文末和新增 content 同时携带句末标点',
      );
    }
  }
}

/**
 * Estimation of the amount of comparable information across different text systems, to be shared by the consumption lower limit and the growth upper limit.
 *
 * The number of characters is not a language-independent quantity: The same sentence written in English is approximately 3 to 4 times as many characters as in Chinese. Comparing based on the number of characters would
 * The correct translation would be “crafted long texts” (for foreign readers) or “almost no output at all” (for Chinese readers). Here is the translation according to the text system:
 * Character Information Density Conversion: Chinese characters and decimal numbers = 1, Japanese kana and Hiragana syllables = 0.6, other letters, numbers, and combined symbols = 0.3;
 * Punctuation and spaces are not counted. Numbers are counted individually as 1 because the spoken numerals are written as Arabic numerals after being transcribed, with each digit corresponding to one entry.
 * Numerical values; combined symbols are included because vowels in scripts such as Devanagari and Thai are written with attached marks. The real model translates twelve categories of content into...
 * All output languages, with the converted ratio falling within the range of 0.5 to 2.0 (character ratio of 0.25 to 6.9).
 */
function informationUnits(text: string): number {
  const count = (pattern: RegExp): number => text.match(pattern)?.length ?? 0;
  const han = count(/\p{Script=Han}/gu);
  const digits = count(/\p{Nd}/gu);
  const syllabic = count(/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu);
  const other = Math.max(0, count(/[\p{L}\p{M}\p{N}]/gu) - han - digits - syllabic);
  return han + digits + syllabic * 0.6 + other * 0.3;
}

// Only skip priority waiting for a simple, complete final. Never promote a
// partial, a rewrite, a translation or an edit of a previous revision.
function faithfulFinal(
  input: DraftRevisionInput,
  result: DraftRevisionResult,
  candidates: ReadonlyMap<number, DraftRevisionResult>,
): boolean {
  if (
    !input.finalTail ||
    input.outputLanguage !== 'auto' ||
    input.formattedSnapshot ||
    input.rawHistory ||
    result.rest
  )
    return false;
  const raw = input.newRaw.trim();
  if (
    !raw ||
    raw.length > 96 ||
    /改成|更正|说错|取消|不对|我是说|换行|分段|删除|撤回|scratch that|i mean|new (line|paragraph)/iu.test(
      raw,
    )
  )
    return false;
  const text = result.formattedText.trim();
  if (text !== raw && !(text.slice(0, -1) === raw && /[。.]$/u.test(text))) return false;
  // Context or vocabulary can require a spelling correction. Require
  // agreement from a second validated branch before waiving the wait.
  if (!input.context && !input.vocabulary.length) return true;
  return [...candidates.values()].some(
    (other) => other !== result && !other.rest && other.formattedText === result.formattedText,
  );
}

// A single contiguous deletion has exact anchors on either side. Avoid
// applying word-count ratios to paraphrases, translations or self-corrections.
function omittedSpan(raw: string, kept: string): string {
  if (!kept || kept.length >= raw.length) return '';
  let left = 0;
  while (left < kept.length && raw[left] === kept[left]) left++;
  const end = left + raw.length - kept.length;
  if (raw.slice(end) !== kept.slice(left)) return '';
  return raw.slice(left, end);
}

// Compare the dictated body after accounting for instructions demonstrably
// applied in the output. Keep all surrounding content in the omission check.
function dictatedBody(consumed: string, delta: string): string {
  let body = consumed;
  if ((delta.match(/^[ \t]*[-*•][ \t]+\S/gmu)?.length ?? 0) >= 2) {
    body = body.replace(
      /(?:[，,。.]\s*)(?:[呃嗯]|uh|um)?[，,\s]*(?:(?:每[项样条个]单独一行[，,\s]*)?用项目符号|each on its own bullet|use bullets)[。.!！\s]*$/iu,
      '',
    );
  }
  // Resolve an explicitly removed final letter only if both forms agree.
  body = body.replace(
    /([a-z]+)[，,\s]+(?:[呃嗯][，,\s]*)?不是\s*([a-z]+)[，,\s]+没有(?:最后|末尾)(?:那个|的)?\s*([a-z])\b/iu,
    (phrase: string, word: string, rejected: string, letter: string) =>
      (word + letter).toLowerCase() === rejected.toLowerCase() ? word : phrase,
  );
  // A repeated preposition marks the same slot on both sides of a repair.
  // Limit the retracted value to one token and preserve the entire replacement.
  body = body.replace(
    /\b(at|on|in|to|from|by|for)\s+[\p{L}\p{N}-]+[,\s]+sorry[,\s]+\1\s+(?=[\p{L}\p{N}])/iu,
    '$1 ',
  );
  // Resolve an explicit reversal only within the same percentage statement.
  // A separate subject, a negation or a sequence of events is not a repair.
  body = body.replace(
    /\b(rose|fell) by ((?:\d+|[a-z-]+) percent|\d+%),\s*(?:oh no|sorry),\s*it (rose|fell) by ((?:\d+|[a-z-]+) percent|\d+%)(?=[.,;!?]|\s|$)/iu,
    (phrase: string, before: string, oldAmount: string, after: string, amount: string) => {
      if (before.toLowerCase() === after.toLowerCase()) return phrase;
      if (oldAmount.toLowerCase() !== amount.toLowerCase()) {
        const stale = body.replace(phrase, after + ' by ' + oldAmount);
        if (stale.toLowerCase() === delta.toLowerCase())
          throw new PatchRejectedError('unconsumed_raw', 'The revised percentage was omitted');
        return phrase;
      }
      const corrected = after + ' by ' + amount;
      return delta.toLowerCase().includes(corrected.toLowerCase()) ? corrected : phrase;
    },
  );
  // Require the added letter and the entire spoken spelling to agree.
  return body.replace(
    /\b([a-z]+)[,\s]+sorry[,\s]+([a-z]+)\s+with\s+an?\s+([a-z])[,\s]+((?:[a-z][\s.-]+)+[a-z])\b/iu,
    (phrase: string, old: string, word: string, letter: string, spelling: string) => {
      const corrected = word.toLowerCase();
      if (spelling.replace(/[^a-z]/giu, '').toLowerCase() !== corrected) return phrase;
      return [...corrected].some(
        (c, i) =>
          c === letter.toLowerCase() &&
          corrected.slice(0, i) + corrected.slice(i + 1) === old.toLowerCase(),
      )
        ? word
        : phrase;
    },
  );
}

function assertTailPreserved(input: DraftRevisionInput, result: string, rest = ''): void {
  // Clearing an existing draft retains no prefix. Large deletions still require confirmation.
  if (input.formattedSnapshot && result === '') return;
  if (input.outputLanguage !== 'auto') return;
  const consumed = input.newRaw.slice(0, input.newRaw.length - rest.length);
  if (!consumed.trim()) return;
  const delta = result.startsWith(input.formattedSnapshot)
    ? result.slice(input.formattedSnapshot.length)
    : result;
  const normalize = (value: string) =>
    value
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]/gu, '')
      .replace(/^(?:嗯|呃|就是|那个|然后)+/u, '');
  const raw = normalize(consumed);
  const kept = normalize(delta);
  if (kept === raw) return;
  const body = normalize(dictatedBody(consumed, delta));
  if (body === kept) return;
  if (body !== raw && kept && body.startsWith(kept)) {
    throw new PatchRejectedError(
      'unconsumed_raw',
      'The draft stops before the end of the corrected text',
    );
  }
  const missing = omittedSpan(raw, kept);
  if (
    missing &&
    !/不要写进|不要保留|无需保留|不写入|旁白/u.test(missing) &&
    !(missing.includes('百分比') && /[%％]/u.test(delta)) &&
    !kept.includes(missing) &&
    !normalize(input.formattedSnapshot).includes(raw) &&
    !/改成|更正|说错|算了|取消|不对|我是说|撤回|删掉|删除|换行|分段|加粗|scratch that|i mean|new (line|paragraph)/iu.test(
      consumed,
    ) &&
    !/^(?:嗯|呃|啊|就是|那个|然后|这个|um|uh)+$/iu.test(missing) &&
    (/^(?:不|没|无|未|不要|不能|不得|禁止|必须|never|not|no|donot)$/iu.test(missing) ||
      (kept.length >= 4 &&
        (/[\p{Script=Han}]/u.test(missing) ? missing.length >= 4 : missing.length >= 10)))
  ) {
    throw new PatchRejectedError(
      'unconsumed_raw',
      'A distinct span of the dictated text was omitted',
    );
  }
  if (!raw.startsWith(kept)) return;
  const tail = raw.slice(kept.length);
  if (
    tail.length < 4 ||
    kept.includes(tail) ||
    /改成|更正|说错|算了|取消|不对|我是说|scratch that|i mean/iu.test(consumed)
  )
    return;
  const question =
    /[?？]\s*$/u.test(consumed) ||
    /(?:吗|么|呢|如何|什么|哪[里个些]|是否|能否|怎么|多少)/u.test(tail);
  const lastQualifier = Array.from(
    consumed.matchAll(
      /\b(?:must|never|do not|don't|also|at least|no more than)\b|\d{1,12}(?:[.,]\d{1,6})?\s*[%％]/giu,
    ),
  ).at(-1);
  const constraint =
    (lastQualifier && normalize(consumed.slice(0, lastQualifier.index)).length >= kept.length) ||
    /(?:不要|不能|禁止|不得|务必|至少|最多|必须|另外|还要|同时|\d{1,12}(?:天|次|元|秒|小时|分钟|个))/u.test(
      tail,
    );
  if (!question && !constraint) return;
  // A fully retained earlier question can be repeated or restated by the speaker.
  if (normalize(input.formattedSnapshot).includes(raw)) return;
  throw new PatchRejectedError(
    'unconsumed_raw',
    'A question or constraint after the retained prefix was omitted',
  );
}

/** Reject false success of "Patch is non-empty but only processed a small portion of the long input start." */
function assertSubstantiveConsumption(base: string, newRaw: string, result: string): void {
  const rawChars = newRaw.trim().length;
  if (rawChars < 24 || isPureSpeechNoise(newRaw)) return;
  // Disaster domain: Only prevents certain failures like "long Raw first round with almost no output". Daily incremental consumption sufficiency.
  // It is a semantic judgment, belonging to the Prompt and evaluation loop. The mechanical layer no longer uses the growth lower limit to judge the correctness of corrections.
  if (!base && rawChars >= 60 && informationUnits(result) < informationUnits(newRaw) * 0.2) {
    throw new PatchRejectedError('unconsumed_raw', '首轮 Patch 只消费了长 NEW_RAW 的极小部分');
  }
}

/** The net increase in development should be constrained by the amount of New Raw information; it is prohibited to reuse the entire old manuscript through legal patches. */
function assertBoundedGrowth(
  base: string,
  newRaw: string,
  result: string,
  outputLanguage: string,
): void {
  if (isPureSpeechNoise(newRaw)) return;
  // Short input with minimum character limit: The layout, punctuation, and structural adjustments triggered by short sentences are not proportionally judged.
  if (result.length - base.length <= 96) return;
  const growth = informationUnits(result) - informationUnits(base);
  // Specify the output language, which will be translated into the manuscript: The faithful translation of high-density original words can reach 2 times the level of classical language and poetry, and 2.8 times the level of consecutive idioms.
  // The upper limit is relaxed to 4 times.
  const ceiling = outputLanguage === 'auto' ? 2.2 : 4;
  if (growth <= informationUnits(newRaw) * ceiling) return;
  throw new PatchRejectedError(
    'excessive_growth',
    'Patch 的净增长远超 NEW_RAW，疑似复述旧稿或臆造内容',
  );
}

/**
 * Significantly reduce the frequency of language-independent re-verification, without guessing the deletion terms used by users.
 * Fixed the re-judge on the complete Raw; if the same change is still returned, the server accepts the semantic conclusion of the model.
 */
function assertCatastrophicShrinkConfirmed(base: string, result: string, attempt: number): void {
  const shrink = base.length - result.length;
  const catastrophicShrink = Math.max(96, Math.floor(base.length * 0.4));
  if (shrink <= catastrophicShrink || attempt > 0) return;
  throw new PatchRejectedError(
    'destructive_change',
    'Patch 大幅缩短既有草稿，需要基于完整 Raw 再确认一次语义角色和删除范围',
  );
}

function chineseInteger(value: number): string {
  const digits = '零一二三四五六七八九';
  if (value < 10) return digits[value]!;
  if (value < 20) return `十${value === 10 ? '' : digits[value - 10]}`;
  if (value < 100) {
    const tens = Math.floor(value / 10);
    const ones = value % 10;
    return `${digits[tens]}十${ones === 0 ? '' : digits[ones]}`;
  }
  return String(value);
}

function parseOrdinal(value: string): number {
  if (/^\d+$/u.test(value)) return Number(value);
  const digits: Readonly<Record<string, number>> = {
    零: 0,
    〇: 0,
    一: 1,
    二: 2,
    两: 2,
    三: 3,
    四: 4,
    五: 5,
    六: 6,
    七: 7,
    八: 8,
    九: 9,
  };
  if (value === '十') return 10;
  if (value === '百') return 100;
  const hundredIndex = value.indexOf('百');
  const hundreds = hundredIndex >= 0 ? (digits[value[hundredIndex - 1]!] ?? 1) * 100 : 0;
  const belowHundred = hundredIndex >= 0 ? value.slice(hundredIndex + 1) : value;
  const tenIndex = belowHundred.indexOf('十');
  const tens =
    tenIndex >= 0 ? (tenIndex === 0 ? 1 : (digits[belowHundred[tenIndex - 1]!] ?? 0)) * 10 : 0;
  const onesText = tenIndex >= 0 ? belowHundred.slice(tenIndex + 1) : belowHundred;
  const ones =
    [...onesText]
      .reverse()
      .map((character) => digits[character])
      .find((number) => number !== undefined) ?? 0;
  return hundreds + tens + ones;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Reject mechanical replication of isolated punctuation marks at the line start or long phrases artificially created by the model in cross-batch tail merging. */
function assertCleanDraftSurface(
  base: string,
  newRaw: string,
  result: string,
  repeatConfirmed: boolean,
): void {
  if (/\n\s*[，,；;：:。！？!?]/u.test(result) && !/\n\s*[，,；;：:。！？!?]/u.test(base)) {
    throw new PatchRejectedError('malformed_surface', 'Patch 产生了行首孤立标点');
  }
  // "Reliable. , and" such sentences ending with a conjunction punctuation mark are definite signals of failed cross-batch merging.
  // No liability is assumed for the original material itself (including quotes) in this round.
  const conflictingPair = /[。．！？!?][，、,；;]/u;
  if (
    conflictingPair.test(result) &&
    !conflictingPair.test(base) &&
    !conflictingPair.test(newRaw)
  ) {
    throw new PatchRejectedError('malformed_surface', 'Patch 产生了相邻冲突标点');
  }
  // The original text in another language cannot be word-for-word compared to the original text to determine whether it comes from the original words (such as the chemical name "sourea-sourea");
  // Just one reconfirmation is required; the repair cycle will still retain the same stack if accepted.
  if (repeatConfirmed) return;
  const repeated = /([\p{Script=Han}]{3,16})\1/u.exec(result);
  if (repeated && !base.includes(repeated[0]) && !newRaw.includes(repeated[0])) {
    throw new PatchRejectedError('malformed_surface', 'Patch 机械重复了新增短语');
  }
}

/**
 * The date format can be standardized, but years that were not spoken by the user cannot be automatically filled in by the model: The "YYYY year" in the results must have a source. If the same four-digit number appears in the raw or old drafts, it is considered to have a source: The original words in foreign languages
 * Year without the word "year" should be translated into Chinese and Japanese. When pronouncing the original words with foreign numerical terms for years, the machine cannot recognize them, so the translation is provided.
 * The final draft only requires one reconfirmation, and the repair rounds will still be accepted if they are from the same year.
 */
function assertNoInventedCalendarYear(
  source: string,
  base: string,
  result: string,
  confirmed: boolean,
): void {
  if (confirmed) return;
  const sourceYears = calendarYears(source);
  const baseYears = calendarYears(base);
  const spoken = `${source}\n${base}`;
  for (const year of calendarYears(result)) {
    if (sourceYears.has(year) || baseYears.has(year)) continue;
    if (new RegExp(`(?<!\\d)${String(year)}(?!\\d)`, 'u').test(spoken)) continue;
    throw new PatchRejectedError('invented_fact', `Patch 擅自补入未口述的年份 ${String(year)}`);
  }
}

function calendarYears(text: string): ReadonlySet<number> {
  const years = new Set<number>();
  for (const match of text.matchAll(/(?<!\d)(\d{4})\s*年/gu)) years.add(Number(match[1]));
  const digits: Readonly<Record<string, string>> = {
    〇: '0',
    零: '0',
    一: '1',
    二: '2',
    三: '3',
    四: '4',
    五: '5',
    六: '6',
    七: '7',
    八: '8',
    九: '9',
  };
  for (const match of text.matchAll(/([〇零一二三四五六七八九]{4})\s*年/gu)) {
    years.add(Number([...match[1]!].map((value) => digits[value]).join('')));
  }
  return years;
}

/**
 * ASR often splits "observing 10% of grayscale traffic" into two batches. If there is no end sentence at the end of the Raw data, and the model
 * Added a period to the snapshot. The next batch starting with a percentage must be reconnected to the ending sentence; it cannot be mechanically added as a broken new sentence.
 */
function assertDependentQuantityMerged(
  rawHistory: string,
  base: string,
  newRaw: string,
  patch: ExactTextPatch,
): void {
  if (!base || /[。！？.!?]\s*$/u.test(rawHistory)) return;
  const startsWithPercentage =
    /^\s*(?:(?:\d+(?:\.\d+)?)\s*%|百分之[零〇一二三四五六七八九十百点两]+)\s*(?:的\b|的)/u.test(
      newRaw,
    );
  if (!startsWithPercentage || !/[。！？.!?]\s*$/u.test(base)) return;
  if (!patch.some(([operation, target]) => operation === 'insert_after' && target === PATCH_EOF))
    return;
  throw new PatchRejectedError(
    'unmerged_continuation',
    '百分比开头的 NEW_RAW 延续未完 Raw 尾部，不能在模型补出的句号后直接追加',
  );
}

export function makeFullSystem(input: DraftLanguageOptions): string {
  return buildFullSystem(promptContext(input));
}

export function makeBoundedSystem(input: DraftLanguageOptions): string {
  return buildBoundedSystem(promptContext(input));
}

function promptContext(input: DraftLanguageOptions): DraftLanguageOptions {
  return {
    outputLanguage: input.outputLanguage,
    displayLocale: input.displayLocale,
    vocabulary: input.vocabulary,
  };
}

function metrics(startedAt: number, attempts: number, usage: LlmUsage): DraftModelMetrics {
  const inputTokens = usage.inputTokens;
  const cacheReadInputTokens = usage.cacheReadInputTokens;
  return {
    modelMs: Date.now() - startedAt,
    attempts,
    ...(typeof inputTokens === 'number' ? { inputTokens } : {}),
    ...(typeof usage.outputTokens === 'number' ? { outputTokens: usage.outputTokens } : {}),
    ...(typeof cacheReadInputTokens === 'number' ? { cacheReadInputTokens } : {}),
    ...(typeof usage.cacheWriteInputTokens === 'number'
      ? { cacheWriteInputTokens: usage.cacheWriteInputTokens }
      : {}),
  };
}

function addUsage(left: LlmUsage, right: LlmUsage): LlmUsage {
  return {
    ...addOptional(left.inputTokens, right.inputTokens, 'inputTokens'),
    ...addOptional(left.outputTokens, right.outputTokens, 'outputTokens'),
    ...addOptional(left.cacheReadInputTokens, right.cacheReadInputTokens, 'cacheReadInputTokens'),
    ...addOptional(
      left.cacheWriteInputTokens,
      right.cacheWriteInputTokens,
      'cacheWriteInputTokens',
    ),
    ...addOptional(left.totalTokens, right.totalTokens, 'totalTokens'),
  };
}

function addOptional<K extends keyof LlmUsage>(
  left: number | undefined,
  right: number | undefined,
  key: K,
): Pick<LlmUsage, K> | Record<string, never> {
  if (left === undefined && right === undefined) return {};
  return { [key]: (left ?? 0) + (right ?? 0) } as Pick<LlmUsage, K>;
}

/** Model call boundary; evidence of failure and missing quantities is also retained, no text is passed to the observer. */
async function measuredGenerate(
  input: DraftRevisionInput,
  runtime: LlmRuntime,
  tier: DraftRevisionTier,
  attempt: number,
  request: Parameters<LlmRuntime['generate']>[0],
): ReturnType<LlmRuntime['generate']> {
  input.signal?.throwIfAborted();
  const startMs = performance.now();
  let usage: LlmUsage | undefined;
  let diagnostics: LlmCallDiagnostics | undefined;
  let outputChars: number | null = null;
  const inputChars = request.messages.reduce(
    (sum, message) =>
      sum +
      (typeof message.content === 'string'
        ? message.content.length
        : message.content.reduce(
            (length, part) => length + (part.type === 'text' ? part.text.length : 0),
            0,
          )),
    0,
  );
  let outcome: DraftCallTiming['outcome'] = 'failed';
  try {
    const result = await runtime.generate(request);
    diagnostics = result.diagnostics;
    usage = result.usage;
    outputChars = result.text.length;
    input.signal?.throwIfAborted();
    outcome = 'completed';
    return result;
  } catch (error) {
    if (input.signal?.aborted) {
      outcome = input.signal.reason?.name === 'TimeoutError' ? 'timeout' : 'cancelled';
    } else if (error instanceof LlmError && error.code === 'timeout') {
      outcome = 'timeout';
    }
    if (error instanceof LlmError) diagnostics = error.diagnostics;
    throw error;
  } finally {
    input.onModelCall?.({
      revision: input.baseRevision,
      tier,
      attempt,
      model: runtime.identity.model,
      startMs,
      endMs: performance.now(),
      inputChars,
      outputChars,
      inputTokens: usage?.inputTokens ?? null,
      outputTokens: usage?.outputTokens ?? null,
      cacheReadInputTokens: usage?.cacheReadInputTokens ?? null,
      cacheWriteInputTokens: usage?.cacheWriteInputTokens ?? null,
      outcome,
      ...(diagnostics ? { diagnostics } : {}),
    });
  }
}
