import type { RunPhase } from '@pressay/contracts';

/**
 * Both the keyboard active cancel and the system abort of the host app result in a cancelled error in JS.
 * The former is blocked from being written by the native cancel tombstone; the latter requires writing an empty result to allow the keyboard to consume and delete the run immediately.
 */
export async function settleCancelledKeyboardRequest(input: {
  requestId: string;
  updatePhase(requestId: string, phase: RunPhase): Promise<void>;
  complete(requestId: string, text: string, error: string | null): Promise<void>;
}): Promise<void> {
  await input.updatePhase(input.requestId, 'idle');
  await input.complete(input.requestId, '', null);
}
