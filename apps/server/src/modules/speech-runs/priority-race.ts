/** Candidates are arranged in priority order, soft deadlines only end the priority waiting, hard deadlines always release the caller. */
export function selectPriorityResult<T>(
  work: readonly Promise<T>[],
  priorityExpired: AbortSignal,
  hardTimeout: AbortSignal,
  cancelled?: AbortSignal,
  ready?: (result: T, candidates: ReadonlyMap<number, T>) => boolean,
): Promise<{ result: T; index: number }> {
  return new Promise((resolve, reject) => {
    const candidates = new Map<number, T>();
    const pending = new Set(work.keys());
    const failures: unknown[] = [];
    let finished = false;
    const cleanup = () => {
      finished = true;
      priorityExpired.removeEventListener('abort', check);
      hardTimeout.removeEventListener('abort', check);
      cancelled?.removeEventListener('abort', check);
    };
    function check() {
      if (finished) return;
      if (cancelled?.aborted) {
        cleanup();
        reject(cancelled.reason);
        return;
      }
      const immediate = ready
        ? work.findIndex(
            (_, index) => candidates.has(index) && ready(candidates.get(index)!, candidates),
          )
        : -1;
      const best =
        immediate === -1 ? work.findIndex((_, index) => candidates.has(index)) : immediate;
      if (
        best !== -1 &&
        (immediate !== -1 ||
          priorityExpired.aborted ||
          hardTimeout.aborted ||
          ![...pending].some((index) => index < best))
      ) {
        const result = candidates.get(best)!;
        cleanup();
        resolve({ result, index: best });
      } else if (hardTimeout.aborted || pending.size === 0) {
        cleanup();
        reject(hardTimeout.reason ?? new AggregateError(failures, '所有整理模型均未返回合格结果'));
      }
    }
    priorityExpired.addEventListener('abort', check);
    hardTimeout.addEventListener('abort', check);
    cancelled?.addEventListener('abort', check);
    work.forEach((promise, index) => {
      void promise.then(
        (result) => {
          if (finished) return;
          candidates.set(index, result);
          pending.delete(index);
          check();
        },
        (error: unknown) => {
          if (finished) return;
          failures[index] = error;
          pending.delete(index);
          check();
        },
      );
    });
    check();
  });
}
