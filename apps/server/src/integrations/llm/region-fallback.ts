// Bedrock regional failure recovery retry.
// Shared package with zero implicit retries, no automatic switching (@deepflywheel/llm). Retries in the backup zone are explicitly initiated by this product.
// Therefore, it is placed in the product integration layer: the behavior of LlmRuntime in other products remains unchanged.

import {
  getLlmFromEnv,
  LlmError,
  type LlmErrorCode,
  type LlmRequest,
  type LlmResult,
  type LlmRuntime,
  type LlmStreamEvent,
} from '@deepflywheel/llm';

import { recordAlarmMetric } from '../../platform/alarm-metrics.js';
import { logServerEvent } from '../../platform/logger.js';

type EnvSource = Record<string, string | undefined>;

/**
 * Task-defined injection by region. Pre-check for production release requires that the surface injection key is non-empty, so no surface injection for the device region is provided (over taken by East America).
 * Explicitly write `none`; turns off if Dev does not configure it.
 */
export const LLM_FALLBACK_REGION_ENV = 'PRESSAY_LLM_FALLBACK_REGION';
const FALLBACK_DISABLED = 'none';

/** Only when the provider side is temporarily unavailable may there be an improvement in the zone switch; the same failures occur for parameter, identity, content, and abort zone switches. */
const REGIONAL_FAILURE_CODES: ReadonlySet<LlmErrorCode> = new Set([
  'rate_limited',
  'timeout',
  'unavailable',
]);

/** The backup area must obtain at least half of the time limit before initiating: Otherwise, it will basically be unable to complete a normal call, and only additional costs will be incurred. */
const MIN_FALLBACK_BUDGET_RATIO = 0.5;

/** All keys read from the shared package according to the profile; the backup profile copies the resolution values of the main area key by key, only modifying the REGION. */
const LLM_ENV_KEYS = [
  'PROVIDER',
  'MODEL',
  'TIMEOUT_MS',
  'REASONING_EFFORT',
  'REGION',
  'API_KEY',
  'BASE_URL',
] as const;

export class LlmFallbackConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LlmFallbackConfigError';
  }
}

function readLlmEnv(env: EnvSource, key: string, profile?: string): string | undefined {
  if (profile) {
    const override = env[`DF_LLM_${profile.toUpperCase()}_${key}`]?.trim();
    if (override) return override;
  }
  return env[`DF_LLM_${key}`]?.trim() || undefined;
}

export interface FallbackPlan {
  readonly primaryRegion: string;
  readonly fallbackRegion: string;
  readonly budgetMs: number;
  readonly profile: string;
  readonly fallback: LlmRuntime;
}

/**
 * The backup runtime is obtained using a separate profile name: different configurations of the profile will cause the shared package to be recreated for each client.
 * Configuration errors will always throw an exception, not be disguised as not enabled.
 */
function planFallback(env: EnvSource, profile: string | undefined): FallbackPlan | null {
  const fallbackRegion = env[LLM_FALLBACK_REGION_ENV]?.trim();
  if (!fallbackRegion || fallbackRegion === FALLBACK_DISABLED) return null;
  if (readLlmEnv(env, 'PROVIDER', profile)?.toLowerCase() !== 'bedrock') {
    throw new LlmFallbackConfigError(`${LLM_FALLBACK_REGION_ENV} 只适用于 Bedrock`);
  }
  if (!fallbackRegion.toLowerCase().startsWith('us-')) {
    throw new LlmFallbackConfigError(
      `Bedrock 备区只允许美国地理推理配置，当前为 ${fallbackRegion}`,
    );
  }
  const primaryRegion = readLlmEnv(env, 'REGION', profile);
  if (!primaryRegion) return null;
  if (primaryRegion === fallbackRegion) {
    throw new LlmFallbackConfigError(`${LLM_FALLBACK_REGION_ENV} 不得与主区 ${primaryRegion} 相同`);
  }
  const budgetMs = Number(readLlmEnv(env, 'TIMEOUT_MS', profile));
  if (!Number.isInteger(budgetMs) || budgetMs <= 0) {
    throw new LlmFallbackConfigError(
      `${LLM_FALLBACK_REGION_ENV} 需要显式 DF_LLM_TIMEOUT_MS 约束两区总时限`,
    );
  }

  const fallbackProfile = profile ? `${profile}_region_fallback` : 'region_fallback';
  const prefix = `DF_LLM_${fallbackProfile.toUpperCase()}_`;
  const fallbackEnv: EnvSource = {};
  for (const key of LLM_ENV_KEYS) {
    const value = readLlmEnv(env, key, profile);
    if (value) fallbackEnv[`${prefix}${key}`] = value;
  }
  fallbackEnv[`${prefix}REGION`] = fallbackRegion;
  return {
    primaryRegion,
    fallbackRegion,
    budgetMs,
    profile: profile ?? 'default',
    fallback: getLlmFromEnv({ env: fallbackEnv, profile: fallbackProfile }),
  };
}

function isRegionalFailure(error: unknown, request: LlmRequest): error is LlmError {
  return (
    error instanceof LlmError &&
    error.retryable &&
    REGIONAL_FAILURE_CODES.has(error.code) &&
    !request.signal?.aborted
  );
}

type FallbackOutcome = 'fallback_succeeded' | 'fallback_failed' | 'fallback_skipped_budget';

function reportFallback(
  plan: FallbackPlan,
  mode: 'generate' | 'stream',
  outcome: FallbackOutcome,
  primaryError: LlmError,
  durationMs: number,
  fallbackError?: unknown,
): void {
  // Insufficient budget and no backup area, resulting in the same failure for both primary and backup systems, counted as a failed attempt.
  recordAlarmMetric('LlmRegionFallback', {
    Outcome: outcome === 'fallback_succeeded' ? 'succeeded' : 'failed',
  });
  logServerEvent(outcome === 'fallback_succeeded' ? 'warn' : 'error', {
    eventName: 'llm.region.fallback',
    decision: outcome,
    decisionReason: primaryError.code,
    durationMs,
    retryable: primaryError.retryable,
    attrs: {
      'llm.profile': plan.profile,
      'llm.mode': mode,
      'llm.primary.endpoint': plan.primaryRegion,
      'llm.fallback.endpoint': plan.fallbackRegion,
      'llm.served.endpoint': outcome === 'fallback_succeeded' ? plan.fallbackRegion : 'none',
      'llm.outcome': outcome,
      'llm.primary.code': primaryError.code,
      ...(fallbackError instanceof LlmError ? { 'llm.fallback.code': fallbackError.code } : {}),
    },
  });
}

/** Abandon if the remaining time is less than half; only provide the remaining time if sufficient, with the total for both regions not exceeding DF_LLM_TIMEOUT_MS. */
function fallbackDeadline(
  plan: FallbackPlan,
  startedAt: number,
): { controller: AbortController; timer: ReturnType<typeof setTimeout> } | null {
  const remainingMs = plan.budgetMs - (performance.now() - startedAt);
  if (remainingMs < plan.budgetMs * MIN_FALLBACK_BUDGET_RATIO) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), remainingMs);
  timer.unref?.();
  return { controller, timer };
}

function scopedRequest(request: LlmRequest, deadline: AbortSignal): LlmRequest {
  return {
    ...request,
    signal: request.signal ? AbortSignal.any([request.signal, deadline]) : deadline,
  };
}

/** Packaging ontology; testing direct injection of primary/secondary proxies, production only assembled by env through applyRegionFallback. */
export function withRegionFallback(primary: LlmRuntime, plan: FallbackPlan): LlmRuntime {
  return {
    identity: primary.identity,
    ...(primary.ground ? { ground: primary.ground.bind(primary) } : {}),

    // The main area call is exactly the same as today; only switch to another area when there is a quick failure and the remaining time is sufficient.
    async generate(request: LlmRequest): Promise<LlmResult> {
      const startedAt = performance.now();
      let primaryError: LlmError;
      try {
        return await primary.generate(request);
      } catch (error) {
        if (!isRegionalFailure(error, request)) throw error;
        primaryError = error;
      }
      const deadline = fallbackDeadline(plan, startedAt);
      if (!deadline) {
        reportFallback(
          plan,
          'generate',
          'fallback_skipped_budget',
          primaryError,
          performance.now() - startedAt,
        );
        throw primaryError;
      }
      try {
        const result = await plan.fallback.generate(
          scopedRequest(request, deadline.controller.signal),
        );
        reportFallback(
          plan,
          'generate',
          'fallback_succeeded',
          primaryError,
          performance.now() - startedAt,
        );
        return result;
      } catch (error) {
        reportFallback(
          plan,
          'generate',
          'fallback_failed',
          primaryError,
          performance.now() - startedAt,
          error,
        );
        // The caller terminates with the same semantics as a suspension; all others (including exhaustion of backup timeouts) revert to a failure in the main zone.
        if (request.signal?.aborted) throw error;
        throw primaryError;
      } finally {
        clearTimeout(deadline.timer);
      }
    },

    // Any events have been handed over to the caller and will not be rezone: Rezoning would result in duplicate or concatenated outputs.
    async *stream(request: LlmRequest): AsyncIterable<LlmStreamEvent> {
      const startedAt = performance.now();
      let started = false;
      let primaryError: LlmError;
      try {
        for await (const event of primary.stream(request)) {
          started = true;
          yield event;
        }
        return;
      } catch (error) {
        if (started || !isRegionalFailure(error, request)) throw error;
        primaryError = error;
      }
      const deadline = fallbackDeadline(plan, startedAt);
      if (!deadline) {
        reportFallback(
          plan,
          'stream',
          'fallback_skipped_budget',
          primaryError,
          performance.now() - startedAt,
        );
        throw primaryError;
      }
      started = false;
      try {
        // The time limit only applies to the first event in the backup area; thereafter, it returns to the silent upper limit of adjacent events in the shared package.
        for await (const event of plan.fallback.stream(
          scopedRequest(request, deadline.controller.signal),
        )) {
          if (!started) {
            started = true;
            clearTimeout(deadline.timer);
            reportFallback(
              plan,
              'stream',
              'fallback_succeeded',
              primaryError,
              performance.now() - startedAt,
            );
          }
          yield event;
        }
      } catch (error) {
        if (started) throw error;
        reportFallback(
          plan,
          'stream',
          'fallback_failed',
          primaryError,
          performance.now() - startedAt,
          error,
        );
        if (request.signal?.aborted) throw error;
        throw primaryError;
      } finally {
        clearTimeout(deadline.timer);
      }
    },
  };
}

const wrapped = new WeakMap<
  LlmRuntime,
  { readonly fallback: LlmRuntime; readonly runtime: LlmRuntime }
>();

/** When the backup zone is not configured, the primary zone runtime is returned as is; the same packaging is reused for the primary and backup runtimes. */
export function applyRegionFallback(
  primary: LlmRuntime,
  env: EnvSource,
  profile?: string,
): LlmRuntime {
  const plan = planFallback(env, profile);
  if (!plan) return primary;
  const cached = wrapped.get(primary);
  if (cached?.fallback === plan.fallback) return cached.runtime;
  const runtime = withRegionFallback(primary, plan);
  wrapped.set(primary, { fallback: plan.fallback, runtime });
  return runtime;
}
