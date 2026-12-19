import type { LlmRuntime } from '@deepflywheel/llm';

import { getFullRefineRuntimes } from '../../integrations/llm/refine-provider.js';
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

export const commandRaceRuntimes = getFullRefineRuntimes;

/**
 * Send the configured requests simultaneously and adopt qualified results by priority within the wait window.
 * Adopt the first qualified result that reaches the hard upper limit when there are no results. If every branch fails, an unclear
 * instruction takes precedence over service unavailability; reaching the hard limit is always service unavailability.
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
    // Reaching the execution hard limit means some branch never answered in time, so not every branch
    // failed: report service unavailability even if another branch already judged the instruction unclear.
    if (hardTimeout.aborted) throw new RewriteUnavailableError('指令执行超时');
    const unclear = errors.find((item) => item instanceof RewriteInstructionUnclearError);
    if (unclear) throw unclear;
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
    else raceUsage.push({ model: model(index), ...winnerUsage, estimatedCallCount: 1 });
  });
  return {
    ...winner.result,
    llmUsage: winner.result.llmUsage ?? { model: model(winner.index) },
    raceUsage,
  };
}
