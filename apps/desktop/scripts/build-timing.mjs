import { performance } from 'node:perf_hooks';

/** Only record the time consumption and results; keep the original return value, errors, and child process output as they are. */
export function timeBuildPhase(phase, action) {
  const start = performance.now();
  let status = 'failed';
  try {
    const result = action();
    status = 'passed';
    return result;
  } finally {
    record(phase, status, start);
  }
}

export async function timeBuildPhaseAsync(phase, action) {
  const start = performance.now();
  let status = 'failed';
  try {
    const result = await action();
    status = 'passed';
    return result;
  } finally {
    record(phase, status, start);
  }
}

function record(phase, status, start) {
  process.stdout.write(
    `PRESSAY_BUILD_TIMING:${JSON.stringify({
      phase,
      status,
      durationMs: Math.round(performance.now() - start),
    })}\n`,
  );
}
