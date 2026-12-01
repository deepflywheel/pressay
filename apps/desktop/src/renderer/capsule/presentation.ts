import { useEffect, useState } from 'react';
import type { CapsulePresentation, VoiceRunPhase } from '../../shared/ipc-contract.js';
import { PILL_COMPLETE_TOTAL_MS } from '../shared/refining-progress.js';
import { capsulePresentation } from './surface-state.js';

/**
 * The visible form of the capsule at this moment.
 *
 * The phase change is instantaneous, but the completion of the beat is not: after reaching the final state, the progress needs to be fully completed before transparently exiting, and only then can the window be hidden.
 * So the success after `refining` is first stored in `complete`, and then the timer sends it back to `idle`.
 * Cancel directly back to `idle`, no success completion recorded.
 * Failure Not Completed Shooting: Capsule exits on the spot, with the text and actions carried by the notification window.
 */
export function useCapsulePresentation(
  phase: VoiceRunPhase | undefined,
  capturing: boolean,
): CapsulePresentation {
  /*
   * "It has been proven that T_speak" is a latching fact of this run, not whether the microphone is on or off at this moment: the microphone is released immediately after stopping.
   * However, the organized state capsule must remain until the final state. The lock exists until the run ends.
   * Reset at idle/preparing time; the next run will still wait for the first compliant PCM to appear.
   */
  const [spoke, setSpoke] = useState(false);
  const runLeft = phase === undefined || phase === 'idle' || phase === 'preparing';
  const spokeNext = runLeft ? false : capturing || spoke;
  if (spokeNext !== spoke) setSpoke(spokeNext);
  const target = capsulePresentation(phase, spokeNext);
  const [visual, setVisual] = useState<CapsulePresentation>(target);
  const succeeded = phase === 'succeeded';

  if (visual === 'refining' && target === 'idle' && succeeded) {
    setVisual('complete');
  } else if (visual !== target && (visual !== 'complete' || !succeeded)) {
    setVisual(target);
  }

  useEffect(() => {
    if (visual !== 'complete') return undefined;
    const timer = window.setTimeout(() => setVisual('idle'), PILL_COMPLETE_TOTAL_MS);
    return () => window.clearTimeout(timer);
  }, [visual]);

  return visual;
}
