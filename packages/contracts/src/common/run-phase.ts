/**
 * Visible run phase.
 *
 * The actual owner is `the product behavior`. The enumeration and migration tables are managed by
 * `scripts/generate-run-phase.mjs` Generate three copies of the software: TypeScript, Swift, and Kotlin.
 *
 * This is the **presentation** dimension, answering "What should be displayed on the interface at this moment". The other two dimensions are not included here:
 *
 * Decision window (`EngineState`: `arming` / `suppressed` / `holding` during key binding)
 *   Return to `arbitration`; pre-record is not run, so `arming` is not a phase.
 * The time sequence from `T_press` to `T_result` is grouped into `speech session recovery`; the phase is between these moments.
 *   Intervals, without repeatedly defining the moment itself.
 *
 * The platform main process can have more detailed internal states (the desktop should distinguish between `T_confirm` before and after). However, it is necessary to
 * Map completely to these six values, and prevent the seventh visible phase from appearing on the interface.
 */

import { z } from 'zod';

import { RUN_PHASES, RUN_PHASE_TRANSITIONS } from './run-phase.generated.js';

export {
  RUN_PHASES,
  RUN_PHASE_TRANSITIONS,
  SPEECH_FALLBACK,
  SPEECH_TICKET,
} from './run-phase.generated.js';
export {
  SPEECH_FLOW_RECONNECT_AFTER_STOP_BUDGET_MS,
  SPEECH_FLOW_RECONNECT_BACKOFF_MS,
  SPEECH_FLOW_STREAM_RECONNECT_NOTICE_MS,
  SPEECH_RECORDING_MAX_SAMPLES,
  SPEECH_RECORDING_MAX_PCM_BYTES,
  SPEECH_RECORDING_MAX_AUDIO_BYTES,
} from './run-phase.generated.js';

export const RUN_PHASE_SCHEMA = z.enum(RUN_PHASES);
export type RunPhase = z.infer<typeof RUN_PHASE_SCHEMA>;

/**
 * Co-phase re-transmission returns true: The status broadcast is idempotent, and repeating the same phase does not result in migration.
 * True illegal migration refers to the implementation of defects, and the caller should be allowed to respond instead of silently correcting them.
 */
export function isLegalRunPhaseTransition(from: RunPhase, to: RunPhase): boolean {
  if (from === to) return true;
  const allowed: readonly RunPhase[] = RUN_PHASE_TRANSITIONS[from];
  return allowed.includes(to);
}

/** Phase during sound collection; after long-pressing to cancel, only one termination discipline remains: a second press is required to stop. */
export function isRecordingRunPhase(phase: RunPhase): boolean {
  return phase === 'sustained';
}

/** Final State: Automatically returns to `idle` after a brief acknowledgment, allowing the next oral narration to begin without any user action required. */
export function isTerminalRunPhase(phase: RunPhase): boolean {
  return phase === 'succeeded' || phase === 'failed';
}
