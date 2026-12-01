// For learning limited context and vocabulary in older versions, use these two approaches. Refer to the product behavior and dictionary for details.
// The three-way racing with built-in repair budget and alarm count is still arranged by draft-engine itself, without going through this document.

import type { LlmRuntime } from '@deepflywheel/llm';

import { getFullBailianRuntime } from './refine-provider.js';

export interface RaceBranch {
  readonly runtime: LlmRuntime;
  readonly side: 'primary' | 'bailian';
}

export interface RaceSettled<T> {
  readonly value: T;
  /** Winner branch subscript. */
  readonly winner: number;
  /** Branch that is still in progress when the winner is determined and is subsequently canceled; branches that fail on their own are not included. */
  readonly cancelled: readonly number[];
  /** Branch that has failed on its own before winning. */
  readonly failed: readonly number[];
}

/** There is only the original path "Yi Yilu Jia Bai Lian Yi" without the third path "Bai Lian San Lu" configured. */
export function boundedRaceBranches(
  primary: LlmRuntime,
  bailian: LlmRuntime | null = getFullBailianRuntime(),
): readonly RaceBranch[] {
  return [
    { runtime: primary, side: 'primary' },
    ...(bailian ? [{ runtime: bailian, side: 'bailian' as const }] : []),
  ];
}

/**
 * All branches are launched simultaneously. The first one to succeed will win and the others will be canceled. If none succeed, pickError will select the reported error (by default, the first branch).
 * The caller terminates with a return value, without wrapping it as a branch failure.
 */
export async function raceRuntimes<T>(
  branches: readonly RaceBranch[],
  run: (runtime: LlmRuntime, signal: AbortSignal, index: number) => Promise<T>,
  options: {
    readonly signal?: AbortSignal | undefined;
    readonly pickError?: (errors: readonly unknown[]) => unknown;
    /** A Promise for the completion of each activated branch, for the caller to include the failed party in the settlement wait. */
    readonly onWork?: (pending: Promise<unknown>) => void;
  } = {},
): Promise<RaceSettled<T>> {
  if (branches.length === 0) throw new Error('竞速至少需要一个分支');
  options.signal?.throwIfAborted();
  const controllers = branches.map(() => new AbortController());
  const state: ('pending' | 'fulfilled' | 'rejected')[] = branches.map(() => 'pending');
  const work = branches.map(({ runtime }, index) => {
    const signal = options.signal
      ? AbortSignal.any([options.signal, controllers[index]!.signal])
      : controllers[index]!.signal;
    const pending = run(runtime, signal, index).then(
      (value) => {
        state[index] = 'fulfilled';
        return { value, index };
      },
      (error: unknown) => {
        state[index] = 'rejected';
        throw error;
      },
    );
    options.onWork?.(pending.catch(() => undefined));
    return pending;
  });
  try {
    const winner = await Promise.any(work);
    const snapshot = [...state];
    return {
      value: winner.value,
      winner: winner.index,
      cancelled: snapshot.flatMap((value, index) => (value === 'pending' ? [index] : [])),
      failed: snapshot.flatMap((value, index) => (value === 'rejected' ? [index] : [])),
    };
  } catch (error) {
    options.signal?.throwIfAborted();
    if (error instanceof AggregateError)
      throw (options.pickError ?? ((errors) => errors[0]))(error.errors);
    throw error;
  } finally {
    for (const controller of controllers) controller.abort();
  }
}
