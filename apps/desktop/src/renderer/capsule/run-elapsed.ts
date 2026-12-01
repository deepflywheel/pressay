import { useEffect, useState } from 'react';

const TICK_INTERVAL_MS = 250;

export interface RunElapsedTick {
  readonly runId: string;
  readonly elapsedMs: number;
}

/**
 * The asynchronous ticks of the old run cannot be leaked in the first frame of the new run, even if they are delayed.
 * The display value is verified by runId, which occurs earlier than waiting for the effect to clear the state: the frame when rendering a new run is 0.
 */
export function elapsedForRun(runId: string | null, tick: RunElapsedTick | null): number {
  return runId !== null && tick?.runId === runId ? tick.elapsedMs : 0;
}

/** The recording timer for each round is shared between the capsule and the guide practice pages; each runId has its own zero point. */
export function useRunElapsed(
  runId: string | null,
  options: {
    readonly maxMs: number;
  },
): number {
  const [tick, setTick] = useState<RunElapsedTick | null>(null);

  useEffect(() => {
    if (runId === null) return undefined;

    const startedAt = Date.now();

    const timer = window.setInterval(() => {
      const elapsedMs = Math.min(Date.now() - startedAt, options.maxMs);
      setTick({ runId, elapsedMs });
      // The Renderer only renders duration warnings; when the recording duration limit is reached, the hard stop is executed by the run owner of Main.
      if (elapsedMs >= options.maxMs) window.clearInterval(timer);
    }, TICK_INTERVAL_MS);

    return () => window.clearInterval(timer);
  }, [runId, options.maxMs]);

  return elapsedForRun(runId, tick);
}
