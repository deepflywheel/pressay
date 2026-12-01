import type { LlmRuntime } from '@deepflywheel/llm';

import {
  getFullBailianRuntime,
  getFullRaceRuntime,
  getRefineRuntime,
} from '../../integrations/llm/refine-provider.js';
import { selectPriorityResult } from '../speech-runs/priority-race.js';
import {
  executeRewrite,
  RewriteInstructionUnclearError,
  RewriteUnavailableError,
  type RewriteInput,
  type RewriteLlmUsage,
  type RewriteOutcome,
} from './rewrite-engine.js';

/** The timeout for command racing to wait for higher-priority results is described in the product behavior. */
export const COMMAND_PRIORITY_WAIT_MS = 1_500;

/**
 * Candidate models for command execution, sorted by priority: Terra (default text model), which is the same as the spoken segment > Sonnet (full racing mode) > Bailian Qwen.
 * Skip unconfigured branches; at least a default text model is required.
 */
export function commandRaceRuntimes(): readonly LlmRuntime[] {
  return [getRefineRuntime(), getFullRaceRuntime(), getFullBailianRuntime()].filter(
    (runtime): runtime is LlmRuntime => runtime !== null,
  );
}

/**
 * Three streams are sent simultaneously, with qualified results adopted based on priority: the highest priority result is adopted immediately; priority is given to waiting for the expiration of the current highest priority result.
 * Adopt the first qualified result that reaches the hard upper limit when there are no results. If all attempts fail, "incoherent instructions" will take precedence over service unavailability.
 */
export async function executeCommandPriorityRace(
  input: RewriteInput,
  runtimes: readonly LlmRuntime[],
  options: { readonly priorityWaitMs?: number; readonly hardTimeoutMs: number },
): Promise<RewriteOutcome> {
  if (runtimes.length === 0) return executeRewrite(input, null);
  const priorityExpired = AbortSignal.timeout(options.priorityWaitMs ?? COMMAND_PRIORITY_WAIT_MS);
  const hardTimeout = AbortSignal.timeout(options.hardTimeoutMs);
  const controllers = runtimes.map(() => new AbortController());
  const state: ('pending' | 'fulfilled' | 'rejected')[] = runtimes.map(() => 'pending');
  const outcomes: (RewriteOutcome | undefined)[] = runtimes.map(() => undefined);
  const errors: unknown[] = [];
  const work = runtimes.map((runtime, index) => {
    const signal = AbortSignal.any([
      controllers[index]!.signal,
      hardTimeout,
      ...(input.signal ? [input.signal] : []),
    ]);
    return executeRewrite({ ...input, signal }, runtime).then(
      (outcome) => {
        state[index] = 'fulfilled';
        outcomes[index] = outcome;
        return outcome;
      },
      (error: unknown) => {
        state[index] = 'rejected';
        errors.push(error);
        throw error;
      },
    );
  });
  let winner: { result: RewriteOutcome; index: number };
  try {
    winner = await selectPriorityResult(work, priorityExpired, hardTimeout, input.signal);
  } catch (error) {
    input.signal?.throwIfAborted();
    const unclear = errors.find((item) => item instanceof RewriteInstructionUnclearError);
    if (unclear) throw unclear;
    // The expiration of the execution hard limit indicates that the upstream did not provide results in time. It should be treated as a service unavailability issue, not an internal error.
    if (hardTimeout.aborted) throw new RewriteUnavailableError('指令执行超时');
    throw errors[0] ?? error;
  } finally {
    // Cancel the decision to set the pending branch as rejected only after the synchronization code is completed; branches that remain pending during the final settlement will be adopted and canceled this time.
    for (const controller of controllers) controller.abort();
  }
  const model = (index: number): string => runtimes[index]!.identity.model;
  const { model: _winnerModel, ...winnerUsage } = winner.result.llmUsage ?? {
    model: model(winner.index),
  };
  const raceUsage: RewriteLlmUsage[] = [];
  runtimes.forEach((_runtime, index) => {
    if (index === winner.index) return;
    if (state[index] === 'fulfilled')
      raceUsage.push(outcomes[index]!.llmUsage ?? { model: model(index) });
    else if (state[index] === 'rejected') raceUsage.push({ model: model(index) });
    else raceUsage.push({ model: model(index), ...winnerUsage });
  });
  return {
    ...winner.result,
    llmUsage: winner.result.llmUsage ?? { model: model(winner.index) },
    raceUsage,
  };
}
