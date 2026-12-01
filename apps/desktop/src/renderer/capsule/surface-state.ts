import type { CapsulePresentation, VoiceRunPhase } from '../../shared/ipc-contract.js';

/**
 * Pure logic of the capsule.
 *
 * Separate into a file rather than included in the component: These are pure functions that deserve to be tested and covered by tests.
 * And leaving them in `.tsx` means that the testing will also be carried out using React.
 */

/** The formal recording surface can only be revealed by the sampling phase that has been proven to be `T_speak`. */
export function isRecordingSurfaceReady(phase: VoiceRunPhase | undefined): boolean {
  return phase === 'sustained';
}

/**
 * The capsule must cover the entire perceivable lifecycle that can be orally described once.
 *
 * `idle` and `preparing` both have no capsules; `refining` has released the microphone, but the results have not yet been written into the target box.
 * It is still in progress; it cannot be prematurely returned to the idle state, otherwise users will experience a visual gap between the stop and the actual display of the text.
 * Both final states are non-working states: the success is achieved by the rendering layer completing the rendering within the original capsule and then exiting (`complete`).
 * Fail and exit on the spot, with the main text and actions presented in a notification window.
 */
export function capsulePresentation(
  phase: VoiceRunPhase | undefined,
  captureReady: boolean,
): CapsulePresentation {
  if (phase === 'refining') return captureReady ? 'refining' : 'idle';
  if (isRecordingSurfaceReady(phase)) return 'recording';
  return 'idle';
}

/** Recorded duration, the only textual indication on the capsule. */
export function formatElapsed(elapsedMs: number): string {
  const total = Math.max(0, Math.floor(elapsedMs / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = String(total % 60).padStart(2, '0');
  return `${String(minutes)}:${seconds}`;
}
