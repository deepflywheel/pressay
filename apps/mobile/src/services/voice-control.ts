import type { SpeechFlowClientMessage } from '@pressay/contracts';

/**
 * The stop message is strictly equal to the current version of the wire contract.
 * The old server-side compatibility layers will not be retained before the product is released; the client and server will be updated simultaneously when the contract shape changes.
 */
export function makeStopControlMessage(): SpeechFlowClientMessage {
  return { type: 'stop' };
}
