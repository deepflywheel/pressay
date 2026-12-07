/**
 * What a client does when the provider stream drops in the middle of a run: reconnect first, file as the safety net.
 *
 * The local recording is complete whatever happens to the network, so a dropped stream never has to end the realtime
 * preview. While still listening, every client opens a new stream on a fresh ticket (`SPEECH_FLOW_RECONNECT_*`
 * budgets) and sends the audio buffered during the gap to it, so the live text resumes. Whether the realtime result
 * may still be delivered is decided at stop: audio the old stream accepted but never finalized is lost with it, so
 * when file recovery is allowed a known gap hands the run to the whole-recording file transcription, and the user
 * gets complete text. Without file recovery the realtime result is delivered (truncated at the gap if need be), as
 * before.
 *
 * Native clients port these rules by hand (Android `PressaySpeechContinuityRoute`, HarmonyOS `VoiceRunPolicy`).
 */
export type SpeechStreamLossAction = 'reconnect' | 'recover_file' | 'truncate';

/** The ready provider stream failed. Audio encoding failures are not stream losses and keep their own handling. */
export function speechStreamLossAction(input: {
  /** The user (or the time limit) already stopped: nothing more to preview, the gap cannot be refilled. */
  stopped: boolean;
  canRecoverFile: boolean;
}): SpeechStreamLossAction {
  if (!input.stopped) return 'reconnect';
  return input.canRecoverFile ? 'recover_file' : 'truncate';
}

/**
 * The dropped stream leaves a known gap in the realtime transcript once it accepted any audio beyond the leading
 * silence boundary: the provider may not have finalized it, and it is never replayed to the new stream.
 */
export function speechStreamLossLeavesGap(input: {
  submittedBytes: number;
  leadingBoundaryBytes: number;
}): boolean {
  return input.submittedBytes > input.leadingBoundaryBytes;
}

export type SpeechStopRoute = 'recover_file' | 'finish_realtime';

/** At stop (input sealed): which branch produces the run's text. */
export function speechStopRoute(input: {
  /** Realtime is already known to be over (e.g. the ticket request definitively failed). */
  fileRecoveryRequired: boolean;
  knownAudioGap: boolean;
  canRecoverFile: boolean;
}): SpeechStopRoute {
  if (input.fileRecoveryRequired) return 'recover_file';
  return input.knownAudioGap && input.canRecoverFile ? 'recover_file' : 'finish_realtime';
}
